// @vitest-environment node
//
// End-to-end through a real MCP client over an in-memory transport, against a
// wiki clone in a temp folder: tool listing, toolsets, reading, safe writes,
// moves that rewrite links, and the page order files.

import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeEach, describe, expect, it } from "vitest";

import type { Connection } from "./connections";
import { lineDiff } from "./pageOperations";
import { createPowerWikiServer, type Toolset } from "./server";
import { Workspace } from "./workspace";

let root: string;

async function write(relative: string, content: string): Promise<void> {
  const file = path.join(root, relative);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content, "utf8");
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "pw-mcp-wiki-"));
  await write(".order", "Home\nTeam\n");
  await write("Home.md", "# Home\n\nSee [Onboarding](/Team/Onboarding).\n");
  await write("Team.md", "# Team\n");
  await write("Team/.order", "Onboarding\n");
  await write("Team/Onboarding.md", "# Onboarding\n\nWelcome.\n");
});

async function connect(options: { toolsets?: Toolset[]; readOnly?: boolean } = {}) {
  const connection: Connection = { alias: "local", url: root, kind: "clone", auth: "none" };
  const workspace = new Workspace([connection], { store: { get: async () => undefined, set: async () => {}, delete: async () => false }, env: {}, azCli: async () => "" });
  const server = createPowerWikiServer({ workspace, version: "test", ...options });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(clientTransport);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content as { text: string }[]).map((item) => item.text).join("\n");
    return { text, isError: result.isError === true, structured: result.structuredContent as Record<string, unknown> | undefined };
  };
  return { client, call };
}

describe("PowerWiki MCP server", () => {
  it("offers read and write tools by default, and only read tools when read-only", async () => {
    const names = async (options: Parameters<typeof connect>[0]) =>
      (await (await connect(options)).client.listTools()).tools.map((tool) => tool.name);
    expect(await names({})).toEqual(expect.arrayContaining(["read_page", "update_page", "move_page"]));
    expect(await names({})).not.toContain("delete_page");
    expect(await names({ readOnly: true, toolsets: ["read", "write", "delete"] })).not.toContain("update_page");
    expect(await names({ toolsets: ["read", "write", "delete"] })).toContain("delete_page");
  });

  it("marks read tools read-only", async () => {
    const { client } = await connect();
    const tools = (await client.listTools()).tools;
    expect(tools.find((tool) => tool.name === "read_page")?.annotations?.readOnlyHint).toBe(true);
    expect(tools.find((tool) => tool.name === "update_page")?.annotations?.readOnlyHint).toBe(false);
  });

  it("sends the wiki conventions as server instructions", async () => {
    const { client } = await connect();
    expect(client.getInstructions()).toMatch(/::: mermaid/);
  });

  it("reads, then saves only with the current version", async () => {
    const { call } = await connect();
    const read = await call("read_page", { path: "/Team/Onboarding" });
    expect(read.text).toMatch(/Welcome\./);
    const version = read.structured?.version as string;

    const stale = await call("update_page", { path: "/Team/Onboarding", content: "x", version: "sha256:0" });
    expect(stale.isError).toBe(true);
    expect(stale.text).toMatch(/changed since you read it/);

    const saved = await call("update_page", { path: "/Team/Onboarding", content: "# Onboarding\n\nHello.\n", version });
    expect(saved.isError).toBe(false);
    expect(await fs.readFile(path.join(root, "Team/Onboarding.md"), "utf8")).toBe("# Onboarding\n\nHello.\n");
  });

  it("previews a move, then moves the page, rewrites links and updates page order", async () => {
    const { call } = await connect();
    const preview = await call("move_page", { path: "/Team/Onboarding", new_path: "/Joining" });
    expect(preview.text).toMatch(/Dry run/);
    expect(preview.text).toMatch(/\/Home: 1 link/);
    expect(await fs.readFile(path.join(root, "Team/Onboarding.md"), "utf8")).toMatch(/Welcome/);

    const moved = await call("move_page", { path: "/Team/Onboarding", new_path: "/Joining", apply: true });
    expect(moved.isError).toBe(false);
    expect(await fs.readFile(path.join(root, "Home.md"), "utf8")).toContain("[Onboarding](/Joining)");
    expect((await fs.readFile(path.join(root, ".order"), "utf8")).split(/\r?\n/).filter(Boolean)).toEqual(["Home", "Team", "Joining"]);
  });

  it("creates a page at a position and reports Markdown problems", async () => {
    const { call } = await connect();
    const created = await call("create_page", { path: "/Team/Leave", content: "[x](/Nowhere)\n", position: 0 });
    expect(created.text).toMatch(/Created \/Team\/Leave/);
    expect(created.text).toMatch(/does not exist: \/Nowhere/);
    expect((await fs.readFile(path.join(root, "Team/.order"), "utf8")).split(/\r?\n/).filter(Boolean)).toEqual(["Leave", "Onboarding"]);
  });

  it("writes query tables in the form the built-in wiki reads", async () => {
    const { call } = await connect();
    const created = await call("create_page", { path: "/Team/Board", content: "# Board\n\n::: query-table abc :::\n" });
    expect(created.isError).toBe(false);
    expect(await fs.readFile(path.join(root, "Team/Board.md"), "utf8")).toBe("# Board\n\n:::query-table abc\n:::\n");

    const version = (await call("read_page", { path: "/Team/Onboarding" })).structured?.version as string;
    const content = "# Onboarding\n\n```\n::: query-table abc :::\n```\n\n::: query-table def :::\n";
    expect((await call("update_page", { path: "/Team/Onboarding", content, version })).isError).toBe(false);
    expect(await fs.readFile(path.join(root, "Team/Onboarding.md"), "utf8")).toBe(
      "# Onboarding\n\n```\n::: query-table abc :::\n```\n\n:::query-table def\n:::\n"
    );
  });

  it("lists the tree and searches a clone", async () => {
    const { call } = await connect();
    expect((await call("get_page_tree")).text).toMatch(/- \/Home\n- \/Team\n {2}- \/Team\/Onboarding/);
    expect((await call("search", { query: "welcome" })).text).toMatch(/\/Team\/Onboarding/);
  });

  it("explains a missing page or connection instead of failing the protocol", async () => {
    const { call } = await connect();
    expect((await call("read_page", { path: "/Missing" })).isError).toBe(true);
    const wrong = await call("read_page", { connection: "other", path: "/Home" });
    expect(wrong.text).toMatch(/No connection named "other"/);
  });

  it("refuses a delete whose confirmation does not match", async () => {
    const { call } = await connect({ toolsets: ["read", "write", "delete"] });
    const refused = await call("delete_page", { path: "/Home", confirm_path: "/Team" });
    expect(refused.isError).toBe(true);
    await expect(fs.stat(path.join(root, "Home.md"))).resolves.toBeTruthy();
  });
});

describe("lineDiff", () => {
  it("shows changed lines with context", () => {
    expect(lineDiff("a\nb\nc", "a\nB\nc", 1)).toBe(" a\n-b\n+B\n c");
    expect(lineDiff("same", "same")).toBe("No differences.");
  });
});
