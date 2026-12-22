// powerwiki-mcp command line: `serve` (the default) runs the MCP server over
// stdio; `auth ...` manages connections. In serve mode stdout belongs to the
// MCP protocol, so everything human-readable goes to stderr.

import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { AdoHttp } from "./adoHttp";
import {
  type Connection,
  type ConnectionAuth,
  connectionsFilePath,
  daysUntilExpiry,
  defaultAlias,
  findConnection,
  isCloudUrl,
  loadConnections,
  normalizeCollectionUrl,
  sanitizeAlias,
  saveConnections,
  upsertConnection
} from "./connections";
import { authorizationHeader, keychainStore, patEnvironmentVariable, runAzCli, type AuthDependencies } from "./secrets";
import { createPowerWikiServer, TOOLSETS, type Toolset, type ToolContext } from "./server";
import { defaultSkillsDir, installSkills, loadSkills } from "./skills";
import { Workspace } from "./workspace";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

declare const POWERWIKI_MCP_VERSION: string | undefined;
export const VERSION = typeof POWERWIKI_MCP_VERSION === "string" ? POWERWIKI_MCP_VERSION : "0.0.0-dev";

const HELP = `powerwiki-mcp ${VERSION}: an MCP server for Azure DevOps wikis

Usage:
  powerwiki-mcp [serve] [--toolsets read,write,diagrams,export,delete] [--read-only]
  powerwiki-mcp auth add <collection-url> [--alias <name>] [--project <project>]
                         [--type pat|azcli|env] [--expires YYYY-MM-DD] [--no-check]
  powerwiki-mcp auth add-clone <folder> [--alias <name>]
  powerwiki-mcp auth list
  powerwiki-mcp auth test <alias>
  powerwiki-mcp auth remove <alias>
  powerwiki-mcp install-skills [--for claude|codex|all] [--project <folder> | --dest <folder>]

Sign-in types:
  pat    (default) an organization-scoped PAT, asked for without echo and stored in
         the OS keychain. Scopes: Wiki (Read & write), Code (Read); Work Items (Read)
         optional.
  azcli  an Entra token from \`az account get-access-token\` each session, for
         organizations that block PATs. Run \`az login\` first.
  env    a PAT in the POWERWIKI_PAT_<ALIAS> environment variable (headless and CI).

Connections are kept in ${connectionsFilePath()} (no secrets).
Toolsets: read (always); write, diagrams and export (on by default); delete (off by default).
  diagrams  Mermaid previews and draw.io diagrams. Previews need Chrome, Edge or
            Chromium; creating draw.io diagrams needs the draw.io desktop app
            (the tools say how to install it when it is missing).
  export    Word and PDF export to a local file (needs Chrome, Edge or Chromium).
--read-only keeps reads, previews and exports, and drops everything that changes the wiki.

Skills: install-skills copies PowerWiki's agent skills (wiki conventions, writing
pages, Mermaid, draw.io, reorganising, export) where your assistant reads them:
  --for claude  (default) Claude Code: ~/.claude/skills
  --for codex   OpenAI Codex (CLI, IDE extension and the ChatGPT desktop app):
                ~/.agents/skills
  --for all     both
--project <folder> installs into that repository instead (<folder>/.claude/skills,
<folder>/.agents/skills); --dest <folder> copies to any skills folder.
Clients without skills get the same guidance as MCP prompts.

Environment:
  POWERWIKI_MCP_BROWSER     browser channel (msedge, chrome) or executable path
  POWERWIKI_DRAWIO_PATH     the draw.io desktop executable, if not in the usual place
  POWERWIKI_MCP_EXPORT_DIR  where exports go by default (else Downloads)`;

export interface CliIo {
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
  readonly readSecret: (prompt: string) => Promise<string>;
}

export interface CliDependencies extends AuthDependencies {
  readonly io: CliIo;
  readonly connectionsFile: string;
  /** Diagram and export tools from the render worker, and the skill prompts. */
  readonly extensions?: readonly ((server: McpServer, context: ToolContext) => void)[];
  /** Where the packaged skills are. Default: mcp/skills next to the bundle. */
  readonly skillsDir?: string;
  /** Home folder, for the default skills destination. */
  readonly homeDir?: string;
}

interface ParsedArgs {
  readonly positional: string[];
  readonly flags: Map<string, string | true>;
}

export function parseArgs(argv: readonly string[]): ParsedArgs {
  const positional: string[] = [];
  const flags = new Map<string, string | true>();
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg.startsWith("--")) {
      const [name, inline] = arg.slice(2).split("=", 2);
      if (inline !== undefined) {
        flags.set(name, inline);
      } else if (index + 1 < argv.length && !argv[index + 1].startsWith("--") && !BOOLEAN_FLAGS.has(name)) {
        flags.set(name, argv[++index]);
      } else {
        flags.set(name, true);
      }
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

const BOOLEAN_FLAGS = new Set(["read-only", "no-check", "help", "version"]);

function flag(args: ParsedArgs, name: string): string | undefined {
  const value = args.flags.get(name);
  return typeof value === "string" ? value : undefined;
}

export async function runCli(argv: readonly string[], deps: CliDependencies): Promise<number> {
  const args = parseArgs(argv);
  const [command = "serve", sub] = args.positional;
  if (args.flags.has("help") || command === "help") {
    deps.io.stdout(HELP);
    return 0;
  }
  if (args.flags.has("version") || command === "version") {
    deps.io.stdout(VERSION);
    return 0;
  }
  try {
    if (command === "serve") {
      await serve(args, deps);
      return 0;
    }
    if (command === "auth") {
      return await auth(sub, args, deps);
    }
    if (command === "install-skills") {
      return await installSkillsCommand(args, deps);
    }
    deps.io.stderr(`Unknown command "${command}".\n\n${HELP}`);
    return 2;
  } catch (error) {
    deps.io.stderr(`powerwiki-mcp: ${(error as Error).message}`);
    return 1;
  }
}

async function installSkillsCommand(args: ParsedArgs, deps: CliDependencies): Promise<number> {
  const skills = await loadSkills(deps.skillsDir ?? defaultSkillsDir());
  if (skills.length === 0) {
    deps.io.stderr("powerwiki-mcp: no skills found in this package.");
    return 1;
  }
  const target = flag(args, "for") ?? "claude";
  const folders = SKILL_FOLDERS[target];
  if (!folders) {
    deps.io.stderr(`powerwiki-mcp: --for must be ${Object.keys(SKILL_FOLDERS).join(", ")}.`);
    return 2;
  }
  const dest = flag(args, "dest");
  const project = flag(args, "project");
  const base = project ? path.resolve(project) : (deps.homeDir ?? os.homedir());
  const destinations = dest ? [path.resolve(dest)] : folders.map((folder) => path.join(base, folder, "skills"));
  for (const destination of destinations) {
    const installed = await installSkills(skills, destination);
    deps.io.stdout(`Installed ${installed.length} skills in ${destination}:`);
    for (const skill of skills) {
      deps.io.stdout(`  ${skill.name}`);
    }
  }
  return 0;
}

/** Where each assistant reads skills, under the home folder or a repository. */
const SKILL_FOLDERS: Readonly<Record<string, readonly string[]>> = {
  claude: [".claude"],
  codex: [".agents"],
  all: [".claude", ".agents"]
};

async function serve(args: ParsedArgs, deps: CliDependencies): Promise<void> {
  const requested = flag(args, "toolsets")
    ?.split(",")
    .map((name) => name.trim())
    .filter(Boolean);
  const known = new Set<string>(TOOLSETS);
  const unknown = requested?.filter((name) => !known.has(name)) ?? [];
  if (unknown.length > 0) {
    throw new Error(`Unknown toolset(s): ${unknown.join(", ")}. Known: ${[...known].join(", ")}.`);
  }
  const connections = await loadConnections(deps.connectionsFile);
  for (const connection of connections) {
    const days = daysUntilExpiry(connection);
    if (days !== undefined && days <= 14) {
      deps.io.stderr(
        days < 0
          ? `powerwiki-mcp: the PAT for "${connection.alias}" has expired.`
          : `powerwiki-mcp: the PAT for "${connection.alias}" expires in ${days} day(s).`
      );
    }
  }
  const workspace = new Workspace(connections, deps);
  const server = createPowerWikiServer({
    workspace,
    version: VERSION,
    toolsets: requested as Toolset[] | undefined,
    readOnly: args.flags.has("read-only"),
    extensions: deps.extensions
  });
  await server.connect(new StdioServerTransport());
  deps.io.stderr(`powerwiki-mcp ${VERSION} ready: ${connections.length} connection(s).`);
}

async function auth(sub: string | undefined, args: ParsedArgs, deps: CliDependencies): Promise<number> {
  const connections = await loadConnections(deps.connectionsFile);
  const target = args.positional[2];
  switch (sub) {
    case "add":
      return authAdd(target, args, connections, deps);
    case "add-clone":
      return authAddClone(target, args, connections, deps);
    case "list":
      return authList(connections, deps);
    case "test": {
      const connection = target ? findConnection(connections, target) : undefined;
      if (!connection) {
        throw new Error(`No connection "${target ?? ""}". See \`powerwiki-mcp auth list\`.`);
      }
      const user = await checkConnection(connection, deps);
      await saveConnections(upsertConnection(connections, { ...connection, lastChecked: new Date().toISOString() }), deps.connectionsFile);
      deps.io.stdout(`${connection.alias}: OK${user ? `, signed in as ${user}` : ""}.`);
      return 0;
    }
    case "remove": {
      const connection = target ? findConnection(connections, target) : undefined;
      if (!connection) {
        throw new Error(`No connection "${target ?? ""}".`);
      }
      if (connection.auth === "pat") {
        await deps.store.delete(connection.alias).catch(() => false);
      }
      await saveConnections(connections.filter((c) => c.alias !== connection.alias), deps.connectionsFile);
      deps.io.stdout(`Removed ${connection.alias}.`);
      return 0;
    }
    default:
      deps.io.stderr(HELP);
      return 2;
  }
}

async function authAdd(target: string | undefined, args: ParsedArgs, connections: Connection[], deps: CliDependencies): Promise<number> {
  if (!target) {
    throw new Error("auth add needs a collection URL, e.g. https://dev.azure.com/contoso.");
  }
  const url = normalizeCollectionUrl(target);
  const kind = isCloudUrl(url) ? "cloud" : "server";
  const alias = sanitizeAlias(flag(args, "alias") ?? defaultAlias(url, kind));
  const type = (flag(args, "type") ?? "pat") as ConnectionAuth;
  if (!["pat", "azcli", "env"].includes(type)) {
    throw new Error(`--type must be pat, azcli or env, not "${type}".`);
  }
  const expires = flag(args, "expires");
  if (expires && !/^\d{4}-\d{2}-\d{2}$/.test(expires)) {
    throw new Error("--expires must be a date like 2027-06-30.");
  }
  const existing = connections.find((connection) => connection.alias === alias);
  const connection: Connection = {
    alias,
    url,
    kind,
    auth: type,
    defaultProject: flag(args, "project") ?? existing?.defaultProject,
    patExpires: type === "pat" ? expires : undefined
  };

  if (type === "pat") {
    const pat = (await deps.io.readSecret(`PAT for ${url} (input hidden): `)).trim();
    if (!pat) {
      throw new Error("No PAT entered; nothing was saved.");
    }
    if (!args.flags.has("no-check")) {
      await checkConnection(connection, { ...deps, env: { [patEnvironmentVariable(alias)]: pat } });
    }
    await deps.store.set(alias, pat);
  } else if (type === "env") {
    deps.io.stdout(`Set ${patEnvironmentVariable(alias)} in the MCP server's environment.`);
  } else if (!args.flags.has("no-check")) {
    await checkConnection(connection, deps);
  }

  const checked = type !== "env" && !args.flags.has("no-check");
  const saved: Connection = { ...connection, lastChecked: checked ? new Date().toISOString() : undefined };
  await saveConnections(upsertConnection(connections, saved), deps.connectionsFile);
  deps.io.stdout(
    `Saved connection "${alias}" (${url}, ${type}).` +
      (saved.defaultProject ? "" : " Tip: add --project <name> to set a default project.") +
      " Restart the MCP server in your assistant to pick it up."
  );
  return 0;
}

async function authAddClone(target: string | undefined, args: ParsedArgs, connections: Connection[], deps: CliDependencies): Promise<number> {
  if (!target) {
    throw new Error("auth add-clone needs the folder of a cloned wiki.");
  }
  const folder = path.resolve(target);
  const stat = await fs.stat(folder).catch(() => undefined);
  if (!stat?.isDirectory()) {
    throw new Error(`${folder} is not a folder.`);
  }
  const alias = sanitizeAlias(flag(args, "alias") ?? defaultAlias(folder, "clone"));
  await saveConnections(upsertConnection(connections, { alias, url: folder, kind: "clone", auth: "none" }), deps.connectionsFile);
  deps.io.stdout(`Saved clone "${alias}" (${folder}).`);
  return 0;
}

function authList(connections: readonly Connection[], deps: CliDependencies): number {
  if (connections.length === 0) {
    deps.io.stdout("No connections. Add one with `powerwiki-mcp auth add https://dev.azure.com/<organization>`.");
    return 0;
  }
  for (const connection of connections) {
    const days = daysUntilExpiry(connection);
    const parts = [
      connection.alias.padEnd(16),
      connection.auth.padEnd(6),
      connection.url,
      connection.defaultProject ? `project: ${connection.defaultProject}` : undefined,
      connection.lastChecked ? `checked ${connection.lastChecked.slice(0, 10)}` : undefined,
      days === undefined ? undefined : days < 0 ? "PAT EXPIRED" : `PAT expires in ${days} day(s)`
    ].filter(Boolean);
    deps.io.stdout(parts.join("  "));
  }
  return 0;
}

/** One cheap authenticated call; returns the signed-in user's name. */
async function checkConnection(connection: Connection, deps: AuthDependencies): Promise<string | undefined> {
  const http = new AdoHttp({ alias: connection.alias, authorization: () => authorizationHeader(connection, deps) });
  const data = await http.json<{ authenticatedUser?: { providerDisplayName?: string } }>(
    `${connection.url}/_apis/connectionData?connectOptions=1&lastChangeId=-1&lastChangeId64=-1`
  );
  return data.authenticatedUser?.providerDisplayName;
}

// --- process wiring -------------------------------------------------------------

/** Reads a line without echoing it when stdin is a terminal. */
export function readHiddenLine(prompt: string): Promise<string> {
  const stdin = process.stdin;
  process.stderr.write(prompt);
  if (!stdin.isTTY) {
    return new Promise((resolve) => {
      let buffer = "";
      stdin.setEncoding("utf8");
      const onData = (chunk: string) => {
        buffer += chunk;
        const newline = buffer.indexOf("\n");
        if (newline >= 0) {
          stdin.off("data", onData);
          stdin.pause();
          resolve(buffer.slice(0, newline).replace(/\r$/, ""));
        }
      };
      stdin.on("data", onData);
      stdin.once("end", () => resolve(buffer));
    });
  }
  return new Promise((resolve, reject) => {
    let value = "";
    stdin.setRawMode(true);
    stdin.setEncoding("utf8");
    stdin.resume();
    const onData = (chunk: string) => {
      for (const character of chunk) {
        if (character === "\r" || character === "\n") {
          finish();
          resolve(value);
          return;
        }
        if (character === "\u0003") {
          finish();
          reject(new Error("Cancelled."));
          return;
        }
        if (character === "\u007f" || character === "\b") {
          value = value.slice(0, -1);
        } else {
          value += character;
        }
      }
    };
    const finish = () => {
      stdin.off("data", onData);
      stdin.setRawMode(false);
      stdin.pause();
      process.stderr.write("\n");
    };
    stdin.on("data", onData);
  });
}

export function processDependencies(): CliDependencies {
  return {
    io: {
      stdout: (text) => process.stdout.write(`${text}\n`),
      stderr: (text) => process.stderr.write(`${text}\n`),
      readSecret: readHiddenLine
    },
    connectionsFile: connectionsFilePath(),
    store: keychainStore(),
    env: process.env,
    azCli: runAzCli
  };
}
