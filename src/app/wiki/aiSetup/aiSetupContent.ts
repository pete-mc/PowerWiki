// What the "Use with AI assistants" page says: the commands that install the
// PowerWiki MCP server and skills, filled in with the organization and project
// the reader is looking at, and example requests that point at the open page.
//
// Kept apart from the component so the text a reader copies is tested as text.
// The full reference is mcp/README.md; this page is the short path through it.

import type { WikiHostContext } from "../../../host/WikiHost";

export const MCP_README_URL = "https://github.com/pete-mc/PowerWiki/tree/main/mcp#readme";
export const NODE_DOWNLOAD_URL = "https://nodejs.org/en/download";
export const DRAWIO_DOWNLOAD_URL = "https://github.com/jgraph/drawio-desktop/releases";

/** Shown in place of a value the host could not report. */
export const ORGANIZATION_PLACEHOLDER = "https://dev.azure.com/<organization>";
export const PROJECT_PLACEHOLDER = "<project>";

export interface AiSetupTarget {
  /** The organization (cloud) or collection (Server) URL, without a trailing slash. */
  readonly organizationUrl?: string;
  readonly projectName?: string;
  /** A shareable link to the open page, when this host has one. */
  readonly pageLink?: string;
  /** The open page's title, used when there is no link. */
  readonly pageTitle?: string;
}

/**
 * The URL `powerwiki-mcp auth add` takes. Cloud organizations use their
 * dev.azure.com address (the asset URL the hub reports may be a CDN or legacy
 * visualstudio.com one); Azure DevOps Server keeps the collection URI, virtual
 * directory included.
 */
export function organizationUrl(
  context: Pick<WikiHostContext, "organizationIsHosted" | "organizationName" | "collectionUri">
): string | undefined {
  if (context.organizationIsHosted === true && context.organizationName) {
    return `https://dev.azure.com/${encodeURIComponent(context.organizationName)}`;
  }

  return context.collectionUri?.replace(/\/+$/, "") || undefined;
}

/** Quotes a shell argument only when it needs it (a project name with spaces). */
function shellArgument(value: string): string {
  return /^[\w.:/@<>-]+$/.test(value) ? value : `"${value.replace(/[\\"]/g, (character) => `\\${character}`)}"`;
}

export function authAddCommand(target: AiSetupTarget): string {
  const url = target.organizationUrl ?? ORGANIZATION_PLACEHOLDER;
  const project = target.projectName ?? PROJECT_PLACEHOLDER;
  return `npx -y powerwiki-mcp auth add ${shellArgument(url)} --project ${shellArgument(project)}`;
}

export interface AssistantSetup {
  readonly id: string;
  readonly name: string;
  /** Where the commands are run or the snippet goes. */
  readonly where: string;
  readonly language: "shell" | "json";
  readonly code: string;
  readonly note?: { readonly text: string; readonly command: string };
}

export const ASSISTANT_SETUPS: readonly AssistantSetup[] = [
  {
    id: "claude-code",
    name: "Claude Code",
    where: "In a terminal:",
    language: "shell",
    code: ["claude mcp add powerwiki -- npx -y powerwiki-mcp", "npx -y powerwiki-mcp install-skills"].join("\n"),
    note: {
      text: "On Windows, if Claude Code cannot start npx, use:",
      command: "claude mcp add powerwiki -- cmd /c npx -y powerwiki-mcp",
    },
  },
  {
    id: "codex",
    name: "OpenAI Codex",
    where: "In a terminal (the Codex CLI, IDE extension and desktop app share this setting):",
    language: "shell",
    code: ["codex mcp add powerwiki -- npx -y powerwiki-mcp", "npx -y powerwiki-mcp install-skills --for codex"].join(
      "\n"
    ),
  },
  {
    id: "claude-desktop",
    name: "Claude Desktop, Cursor and others",
    where: "In the app's MCP settings file (claude_desktop_config.json for Claude Desktop):",
    language: "json",
    code: JSON.stringify(
      { mcpServers: { powerwiki: { command: "npx", args: ["-y", "powerwiki-mcp"] } } },
      undefined,
      2
    ),
  },
  {
    id: "vscode",
    name: "GitHub Copilot in VS Code",
    where: "Nothing to add if ADO PowerWiki for VS Code is installed: it offers the server to agent mode. Otherwise, in .vscode/mcp.json:",
    language: "json",
    code: JSON.stringify(
      { servers: { powerwiki: { type: "stdio", command: "npx", args: ["-y", "powerwiki-mcp"] } } },
      undefined,
      2
    ),
  },
];

/** Requests to try once it is set up, pointed at the open page where possible. */
export function examplePrompts(target: AiSetupTarget): readonly string[] {
  const page = target.pageLink ?? (target.pageTitle ? `the "${target.pageTitle}" page` : "the Home page");
  return [
    `Summarise ${page} and list anything that looks out of date.`,
    "Search the wiki for how we release, and tell me who approves a release.",
    `Add a Mermaid diagram of the process described in ${page}. Show me the diagram before you save it.`,
    `Draw the architecture described in ${page} as a draw.io diagram and add it to the page.`,
    `Move ${page} under Archive and fix every link to it. Show me what will change first.`,
    `Export ${page} and its subpages to Word.`,
  ];
}
