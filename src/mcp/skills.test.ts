// @vitest-environment node
//
// The packaged skills (mcp/skills) must stay valid Agent Skills, name only
// tools the server has, and reach clients as prompts and through
// install-skills. The Claude Code plugin must point at them.

import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";

import { runCli, type CliDependencies } from "./cli";
import type { Connection } from "./connections";
import { renderToolsExtension } from "./render/renderTools";
import type { RenderWorker } from "./render/renderWorker";
import { createPowerWikiServer } from "./server";
import { loadSkills, parseSkill, skillPromptsExtension } from "./skills";
import { Workspace } from "./workspace";

const repo = path.resolve(__dirname, "../..");
const skillsDir = path.join(repo, "mcp", "skills");
const EXPECTED = ["powerwiki-conventions", "powerwiki-drawio", "powerwiki-export", "powerwiki-mermaid", "powerwiki-reorganise", "powerwiki-write-page"];

async function connect() {
  const connection: Connection = { alias: "local", url: os.tmpdir(), kind: "clone", auth: "none" };
  const workspace = new Workspace([connection], { store: { get: async () => undefined, set: async () => {}, delete: async () => false }, env: {}, azCli: async () => "" });
  const server = createPowerWikiServer({
    workspace,
    version: "test",
    toolsets: ["read", "write", "diagrams", "export", "delete"],
    extensions: [
      renderToolsExtension({ worker: {} as RenderWorker, drawio: { exportPng: async () => Buffer.alloc(0) } }),
      skillPromptsExtension(await loadSkills(skillsDir))
    ]
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(clientTransport);
  return client;
}

describe("PowerWiki skills", () => {
  it("are valid Agent Skills named after their folders", async () => {
    const skills = await loadSkills(skillsDir);
    expect(skills.map((skill) => skill.name)).toEqual(EXPECTED);
    for (const skill of skills) {
      expect(path.basename(skill.directory)).toBe(skill.name);
      expect(skill.name).toMatch(/^[a-z0-9-]{1,64}$/);
      expect(skill.description.length).toBeGreaterThan(40);
      expect(skill.description.length).toBeLessThanOrEqual(1024);
      expect(skill.body).toMatch(/^# /);
    }
  });

  it("name only tools and parameters the server has", async () => {
    const client = await connect();
    const listed = (await client.listTools()).tools;
    const known = new Set([
      ...listed.map((tool) => tool.name),
      ...listed.flatMap((tool) => Object.keys(tool.inputSchema.properties ?? {}))
    ]);
    let checked = 0;
    for (const skill of await loadSkills(skillsDir)) {
      for (const [, name] of skill.body.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)) {
        expect(known, `${skill.name} names ${name}`).toContain(name);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(20);
  });

  it("write Mermaid the way the built-in wiki renders it", async () => {
    for (const skill of await loadSkills(skillsDir)) {
      const fences = skill.body.match(/^```mermaid/gm) ?? [];
      expect(fences, skill.name).toHaveLength(0);
    }
  });

  it("are offered as MCP prompts, with the user's request appended", async () => {
    const client = await connect();
    const prompts = (await client.listPrompts()).prompts.map((prompt) => prompt.name);
    expect(prompts).toEqual(expect.arrayContaining(EXPECTED));
    const prompt = await client.getPrompt({ name: "powerwiki-mermaid", arguments: { request: "Add a flow to /Team" } });
    const text = (prompt.messages[0].content as { text: string }).text;
    expect(text).toMatch(/^# Mermaid diagrams/);
    expect(text).toMatch(/Following the guidance above: Add a flow to \/Team$/);
  });

  it("rejects a SKILL.md without front matter or a description", () => {
    expect(() => parseSkill("# Just a heading", "x")).toThrow(/front matter/);
    expect(() => parseSkill("---\nname: x\n---\nbody", "x")).toThrow(/description/);
  });
});

describe("install-skills", () => {
  async function run(argv: string[], home: string) {
    const out: string[] = [];
    const deps: CliDependencies = {
      io: { stdout: (text) => out.push(text), stderr: (text) => out.push(text), readSecret: async () => "" },
      connectionsFile: path.join(home, "connections.json"),
      store: { get: async () => undefined, set: async () => {}, delete: async () => false },
      env: {},
      azCli: async () => "",
      skillsDir,
      homeDir: home
    };
    return { code: await runCli(argv, deps), out: out.join("\n") };
  }

  it("copies the skills to ~/.claude/skills, a project, or a folder, replacing old copies", async () => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "pw-skills-"));
    const stale = path.join(home, ".claude", "skills", "powerwiki-mermaid", "old.md");
    await fs.mkdir(path.dirname(stale), { recursive: true });
    await fs.writeFile(stale, "old");
    const user = await run(["install-skills"], home);
    expect(user.code).toBe(0);
    expect(user.out).toMatch(/Installed 6 skills/);
    await expect(fs.readFile(path.join(home, ".claude", "skills", "powerwiki-drawio", "SKILL.md"), "utf8")).resolves.toMatch(/name: powerwiki-drawio/);
    await expect(fs.access(stale)).rejects.toThrow();

    expect((await run(["install-skills", "--project", path.join(home, "repo")], home)).code).toBe(0);
    await expect(fs.access(path.join(home, "repo", ".claude", "skills", "powerwiki-export", "SKILL.md"))).resolves.toBeUndefined();
    expect((await run(["install-skills", "--dest", path.join(home, "agents")], home)).code).toBe(0);
    await expect(fs.access(path.join(home, "agents", "powerwiki-conventions", "SKILL.md"))).resolves.toBeUndefined();
  });

  it("installs for Codex in ~/.agents/skills, or a repository's .agents/skills, or for both", async () => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "pw-skills-"));
    const codex = await run(["install-skills", "--for", "codex"], home);
    expect(codex.code).toBe(0);
    await expect(fs.readFile(path.join(home, ".agents", "skills", "powerwiki-drawio", "SKILL.md"), "utf8")).resolves.toMatch(/name: powerwiki-drawio/);
    await expect(fs.access(path.join(home, ".claude"))).rejects.toThrow();

    expect((await run(["install-skills", "--for", "all", "--project", path.join(home, "repo")], home)).code).toBe(0);
    await expect(fs.access(path.join(home, "repo", ".agents", "skills", "powerwiki-export", "SKILL.md"))).resolves.toBeUndefined();
    await expect(fs.access(path.join(home, "repo", ".claude", "skills", "powerwiki-export", "SKILL.md"))).resolves.toBeUndefined();

    const wrong = await run(["install-skills", "--for", "chatgpt-web"], home);
    expect(wrong.code).toBe(2);
    expect(wrong.out).toMatch(/--for must be claude, codex, all/);
  });
});

describe("Claude Code plugin", () => {
  it("bundles the server and the skills from mcp/", async () => {
    const marketplace = JSON.parse(await fs.readFile(path.join(repo, ".claude-plugin", "marketplace.json"), "utf8"));
    expect(marketplace.plugins).toEqual([expect.objectContaining({ name: "powerwiki", source: "./mcp" })]);
    const plugin = JSON.parse(await fs.readFile(path.join(repo, "mcp", ".claude-plugin", "plugin.json"), "utf8"));
    expect(plugin.name).toBe("powerwiki");
    expect(plugin.mcpServers.powerwiki).toEqual({ command: "npx", args: ["-y", "powerwiki-mcp"] });
    const manifest = JSON.parse(await fs.readFile(path.join(repo, "mcp", "package.json"), "utf8"));
    expect(manifest.files).toContain("skills");
  });
});
