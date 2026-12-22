// @vitest-environment node
import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { describe, expect, it, vi } from "vitest";

import {
  daysUntilExpiry,
  defaultAlias,
  findConnection,
  loadConnections,
  normalizeCollectionUrl,
  saveConnections,
  upsertConnection,
  type Connection
} from "./connections";
import { AuthError, authorizationHeader, patEnvironmentVariable, type SecretStore } from "./secrets";

const cloud: Connection = { alias: "contoso", url: "https://dev.azure.com/contoso", kind: "cloud", auth: "pat" };

function memoryStore(initial: Record<string, string> = {}): SecretStore & { values: Map<string, string> } {
  const values = new Map(Object.entries(initial));
  return {
    values,
    get: async (account) => values.get(account),
    set: async (account, secret) => void values.set(account, secret),
    delete: async (account) => values.delete(account)
  };
}

describe("connections", () => {
  it("normalises collection URLs", () => {
    expect(normalizeCollectionUrl("https://dev.azure.com/Contoso/Project/_wiki")).toBe("https://dev.azure.com/contoso");
    expect(normalizeCollectionUrl("https://Contoso.visualstudio.com/")).toBe("https://dev.azure.com/contoso");
    expect(normalizeCollectionUrl("https://devops.example/tfs/DefaultCollection/")).toBe("https://devops.example/tfs/DefaultCollection");
    expect(() => normalizeCollectionUrl("https://dev.azure.com/")).toThrow(/no organization/);
  });

  it("derives aliases and finds connections by alias or URL", () => {
    expect(defaultAlias("https://dev.azure.com/Contoso", "cloud")).toBe("contoso");
    expect(defaultAlias("https://devops.example/tfs/DefaultCollection", "server")).toBe("defaultcollection");
    expect(findConnection([cloud], "CONTOSO")).toBe(cloud);
    expect(findConnection([cloud], "https://contoso.visualstudio.com")).toBe(cloud);
    expect(findConnection([cloud], "fabrikam")).toBeUndefined();
  });

  it("round-trips the file without secrets and replaces by alias", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pw-mcp-"));
    const file = path.join(dir, "nested", "connections.json");
    expect(await loadConnections(file)).toEqual([]);
    const updated = upsertConnection([cloud], { ...cloud, defaultProject: "Docs" });
    await saveConnections(updated, file);
    expect(await loadConnections(file)).toEqual([{ ...cloud, defaultProject: "Docs" }]);
    const stored = JSON.parse(await fs.readFile(file, "utf8")) as { connections: Record<string, unknown>[] };
    const allowed = ["alias", "url", "kind", "auth", "defaultProject", "patExpires", "lastChecked"];
    expect(Object.keys(stored.connections[0]).every((key) => allowed.includes(key))).toBe(true);
  });

  it("counts days to a recorded PAT expiry", () => {
    expect(daysUntilExpiry({ ...cloud, patExpires: "2027-01-10" }, new Date("2027-01-01T00:00:00Z"))).toBe(9);
    expect(daysUntilExpiry(cloud)).toBeUndefined();
  });
});

describe("authorizationHeader", () => {
  const azCli = vi.fn(async () => "entra-token");

  it("uses the keychain PAT as Basic auth", async () => {
    const header = await authorizationHeader(cloud, { store: memoryStore({ contoso: "secret" }), env: {}, azCli });
    expect(header).toBe(`Basic ${Buffer.from(":secret").toString("base64")}`);
  });

  it("prefers the environment variable, and requires it for env connections", async () => {
    const env = { [patEnvironmentVariable("contoso")]: "from-env" };
    expect(await authorizationHeader(cloud, { store: memoryStore({ contoso: "keychain" }), env, azCli })).toBe(
      `Basic ${Buffer.from(":from-env").toString("base64")}`
    );
    await expect(authorizationHeader({ ...cloud, auth: "env" }, { store: memoryStore({ contoso: "x" }), env: {}, azCli })).rejects.toThrow(
      /POWERWIKI_PAT_CONTOSO/
    );
  });

  it("explains a missing PAT and a failing Azure CLI", async () => {
    await expect(authorizationHeader(cloud, { store: memoryStore(), env: {}, azCli })).rejects.toBeInstanceOf(AuthError);
    const failing = vi.fn(async () => {
      throw new Error("Please run 'az login'");
    });
    await expect(authorizationHeader({ ...cloud, auth: "azcli" }, { store: memoryStore(), env: {}, azCli: failing })).rejects.toThrow(
      /az login/
    );
    expect(await authorizationHeader({ ...cloud, auth: "azcli" }, { store: memoryStore(), env: {}, azCli })).toBe("Bearer entra-token");
  });

  it("names the variable after the alias", () => {
    expect(patEnvironmentVariable("my-org.2")).toBe("POWERWIKI_PAT_MY_ORG_2");
  });
});
