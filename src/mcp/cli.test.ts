// @vitest-environment node
import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { describe, expect, it } from "vitest";

import { parseArgs, runCli, type CliDependencies } from "./cli";
import { loadConnections } from "./connections";

async function harness(secret = "pat-value") {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pw-mcp-cli-"));
  const out: string[] = [];
  const err: string[] = [];
  const stored = new Map<string, string>();
  const deps: CliDependencies = {
    io: { stdout: (text) => out.push(text), stderr: (text) => err.push(text), readSecret: async () => secret },
    connectionsFile: path.join(dir, "connections.json"),
    store: {
      get: async (account) => stored.get(account),
      set: async (account, value) => void stored.set(account, value),
      delete: async (account) => stored.delete(account)
    },
    env: {},
    azCli: async () => "token"
  };
  return { deps, out, err, stored };
}

describe("powerwiki-mcp CLI", () => {
  it("parses flags with and without values", () => {
    const args = parseArgs(["auth", "add", "https://x", "--alias", "a", "--no-check", "--project=Docs"]);
    expect(args.positional).toEqual(["auth", "add", "https://x"]);
    expect(args.flags.get("alias")).toBe("a");
    expect(args.flags.get("no-check")).toBe(true);
    expect(args.flags.get("project")).toBe("Docs");
  });

  it("stores the PAT in the keychain and only metadata in the file", async () => {
    const { deps, stored } = await harness();
    const code = await runCli(["auth", "add", "https://Contoso.visualstudio.com", "--project", "Docs", "--no-check"], deps);
    expect(code).toBe(0);
    expect(stored.get("contoso")).toBe("pat-value");
    const [connection] = await loadConnections(deps.connectionsFile);
    expect(connection).toEqual({ alias: "contoso", url: "https://dev.azure.com/contoso", kind: "cloud", auth: "pat", defaultProject: "Docs" });
    expect(await fs.readFile(deps.connectionsFile, "utf8")).not.toContain("pat-value");
  });

  it("refuses an empty PAT and a bad expiry date", async () => {
    const empty = await harness("  ");
    expect(await runCli(["auth", "add", "https://dev.azure.com/x", "--no-check"], empty.deps)).toBe(1);
    expect(empty.err.join()).toMatch(/No PAT entered/);
    const bad = await harness();
    expect(await runCli(["auth", "add", "https://dev.azure.com/x", "--expires", "soon"], bad.deps)).toBe(1);
  });

  it("removes a connection and its stored PAT", async () => {
    const { deps, stored, out } = await harness();
    await runCli(["auth", "add", "https://dev.azure.com/x", "--no-check"], deps);
    expect(await runCli(["auth", "remove", "x"], deps)).toBe(0);
    expect(stored.has("x")).toBe(false);
    expect(await loadConnections(deps.connectionsFile)).toEqual([]);
    expect(out.at(-1)).toBe("Removed x.");
  });

  it("rejects unknown commands with help", async () => {
    const { deps, err } = await harness();
    expect(await runCli(["frobnicate"], deps)).toBe(2);
    expect(err.join()).toMatch(/Usage:/);
  });
});
