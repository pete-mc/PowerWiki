// Connections: the Azure DevOps collections (and local clones) the MCP server
// can reach. Stored as plain JSON with **no secrets** — tokens live in the OS
// keychain or an environment variable (see secrets.ts). A config file is the
// usual place an MCP setup leaks a token; this one cannot.

import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

export type ConnectionAuth = "pat" | "azcli" | "env" | "none";

export interface Connection {
  /** Short name used in tool calls and CLI commands, e.g. "contoso". */
  readonly alias: string;
  /**
   * Collection URL for Azure DevOps (`https://dev.azure.com/contoso`, or a
   * Server collection such as `https://devops.example/tfs/DefaultCollection`),
   * or an absolute folder path for a clone.
   */
  readonly url: string;
  readonly kind: "cloud" | "server" | "clone";
  readonly auth: ConnectionAuth;
  readonly defaultProject?: string;
  /** Optional PAT expiry (YYYY-MM-DD), entered by the user, for an early warning. */
  readonly patExpires?: string;
  /** ISO time of the last successful `auth test`/`auth add` check. */
  readonly lastChecked?: string;
}

export interface ConnectionFile {
  readonly connections: readonly Connection[];
}

export function configDirectory(env: NodeJS.ProcessEnv = process.env): string {
  return env.POWERWIKI_MCP_CONFIG_DIR || path.join(os.homedir(), ".config", "powerwiki-mcp");
}

export function connectionsFilePath(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(configDirectory(env), "connections.json");
}

export async function loadConnections(file = connectionsFilePath()): Promise<Connection[]> {
  let raw: string;
  try {
    raw = await fs.readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return [];
    }
    throw error;
  }
  const parsed = JSON.parse(raw) as Partial<ConnectionFile>;
  return Array.isArray(parsed.connections) ? [...parsed.connections] : [];
}

export async function saveConnections(connections: readonly Connection[], file = connectionsFilePath()): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const body: ConnectionFile = { connections };
  await fs.writeFile(file, `${JSON.stringify(body, null, 2)}\n`, "utf8");
}

/** Normalises a collection URL: no trailing slash, `{org}.visualstudio.com` → `dev.azure.com/{org}`. */
export function normalizeCollectionUrl(input: string): string {
  const url = new URL(input.trim());
  const legacy = /^([^.]+)\.visualstudio\.com$/i.exec(url.hostname);
  if (legacy) {
    return `https://dev.azure.com/${legacy[1].toLowerCase()}`;
  }
  if (url.hostname.toLowerCase() === "dev.azure.com") {
    const org = url.pathname.split("/").filter(Boolean)[0];
    if (!org) {
      throw new Error(`"${input}" has no organization: expected https://dev.azure.com/<organization>.`);
    }
    return `https://dev.azure.com/${org.toLowerCase()}`;
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

export function isCloudUrl(collectionUrl: string): boolean {
  return /^https:\/\/dev\.azure\.com\//i.test(collectionUrl);
}

/** Organization name of a cloud collection URL. */
export function cloudOrganization(collectionUrl: string): string | undefined {
  const match = /^https:\/\/dev\.azure\.com\/([^/]+)/i.exec(collectionUrl);
  return match ? decodeURIComponent(match[1]) : undefined;
}

/** A default alias: the organization for cloud, the last path segment for Server and clones. */
export function defaultAlias(url: string, kind: Connection["kind"]): string {
  if (kind === "clone") {
    return sanitizeAlias(path.basename(path.resolve(url)));
  }
  const org = cloudOrganization(url);
  if (org) {
    return sanitizeAlias(org);
  }
  const last = new URL(url).pathname.split("/").filter(Boolean).at(-1) ?? new URL(url).hostname;
  return sanitizeAlias(last);
}

export function sanitizeAlias(value: string): string {
  const alias = value.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  if (!alias) {
    throw new Error("An alias needs at least one letter or digit.");
  }
  return alias;
}

export function findConnection(connections: readonly Connection[], aliasOrUrl: string): Connection | undefined {
  const wanted = aliasOrUrl.trim().toLowerCase();
  const byAlias = connections.find((connection) => connection.alias === wanted);
  if (byAlias) {
    return byAlias;
  }
  let normalized: string | undefined;
  try {
    normalized = normalizeCollectionUrl(aliasOrUrl).toLowerCase();
  } catch {
    return undefined;
  }
  return connections.find((connection) => connection.url.toLowerCase() === normalized);
}

/** Replaces the connection with the same alias, or appends it. */
export function upsertConnection(connections: readonly Connection[], connection: Connection): Connection[] {
  const others = connections.filter((existing) => existing.alias !== connection.alias);
  return [...others, connection].sort((a, b) => a.alias.localeCompare(b.alias));
}

/** Days until a PAT's recorded expiry, or undefined when none was recorded. */
export function daysUntilExpiry(connection: Connection, now = new Date()): number | undefined {
  if (!connection.patExpires) {
    return undefined;
  }
  const expires = new Date(`${connection.patExpires}T00:00:00Z`);
  if (Number.isNaN(expires.getTime())) {
    return undefined;
  }
  return Math.floor((expires.getTime() - now.getTime()) / 86_400_000);
}
