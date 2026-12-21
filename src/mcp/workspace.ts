// Routes a tool call to the right connection, project, wiki and page.
//
// A call names its page either with a pasted link or with explicit parts
// (connection, project, wiki, path). Both end in a ResolvedWiki: a
// WikiRepositoryClient plus the wiki it is pointed at, so tool code is the
// same for an organization and for a clone.

import { createHash } from "node:crypto";

import { GitWikiRepositoryClient } from "../vscode/GitWikiRepositoryClient";
import { discoverWikis } from "../vscode/wikiDiscovery";
import type { WikiPage } from "../wiki/WikiPage";
import type { WikiRepositoryClient } from "../wiki/WikiRepositoryClient";
import { normalizePagePath } from "../wiki/wikiPathEncoding";
import { AdoHttp, AdoHttpError, type FetchLike } from "./adoHttp";
import { type Connection, normalizeCollectionUrl } from "./connections";
import { parsePageLink } from "./pageLink";
import { RestWikiClient, type WikiDetails } from "./restWikiClient";
import { authorizationHeader, type AuthDependencies } from "./secrets";

export interface TargetInput {
  readonly link?: string;
  readonly connection?: string;
  readonly project?: string;
  readonly wiki?: string;
  readonly path?: string;
}

export interface ResolvedWiki {
  readonly connection: Connection;
  readonly project?: string;
  readonly client: WikiRepositoryClient;
  readonly wiki: WikiDetails;
}

export interface ResolvedPage extends ResolvedWiki {
  readonly path: string;
  readonly anchor?: string;
}

/** A page as the tools see it: content plus a version that guards the next write. */
export interface PageSnapshot {
  readonly path: string;
  readonly id?: number;
  readonly content: string;
  readonly version: string;
  readonly gitItemPath?: string;
}

export class TargetError extends Error {}

export class VersionConflictError extends Error {}

export class Workspace {
  private readonly restClients = new Map<string, RestWikiClient>();
  private readonly cloneClients = new Map<string, Promise<{ client: GitWikiRepositoryClient; wikis: WikiDetails[] }>>();

  public constructor(
    private readonly connections: readonly Connection[],
    private readonly auth: AuthDependencies,
    private readonly fetchImpl?: FetchLike
  ) {}

  public listConnections(): readonly Connection[] {
    return this.connections;
  }

  public connection(alias?: string): Connection {
    if (!alias) {
      if (this.connections.length === 1) {
        return this.connections[0];
      }
      if (this.connections.length === 0) {
        throw new TargetError(
          "No connections are set up. Run `powerwiki-mcp auth add https://dev.azure.com/<organization>` in a terminal."
        );
      }
      throw new TargetError(
        `Several connections are set up (${this.connections.map((c) => c.alias).join(", ")}): pass "connection" or a page link.`
      );
    }
    const wanted = alias.trim().toLowerCase();
    const found = this.connections.find((connection) => connection.alias === wanted);
    if (!found) {
      throw new TargetError(
        `No connection named "${alias}". Connections: ${this.connections.map((c) => c.alias).join(", ") || "none"}.`
      );
    }
    return found;
  }

  public connectionForCollection(collectionUrl: string): Connection {
    const wanted = normalizeCollectionUrl(collectionUrl).toLowerCase();
    const found = this.connections.find(
      (connection) => connection.kind !== "clone" && connection.url.toLowerCase() === wanted
    );
    if (!found) {
      throw new TargetError(
        `No connection for ${collectionUrl}. Run \`powerwiki-mcp auth add ${collectionUrl}\` in a terminal, then restart the MCP server.`
      );
    }
    return found;
  }

  public http(connection: Connection): AdoHttp {
    return new AdoHttp({
      alias: connection.alias,
      authorization: () => authorizationHeader(connection, this.auth),
      fetch: this.fetchImpl
    });
  }

  public restClient(connection: Connection, project: string): RestWikiClient {
    const key = `${connection.alias}\n${project.toLowerCase()}`;
    let client = this.restClients.get(key);
    if (!client) {
      client = new RestWikiClient(this.http(connection), connection.url, project);
      this.restClients.set(key, client);
    }
    return client;
  }

  private cloneClient(connection: Connection): Promise<{ client: GitWikiRepositoryClient; wikis: WikiDetails[] }> {
    let entry = this.cloneClients.get(connection.alias);
    if (!entry) {
      entry = (async () => {
        const discovered = await discoverWikis([connection.url]);
        if (discovered.length === 0) {
          throw new TargetError(`No wiki found in ${connection.url}.`);
        }
        const client = new GitWikiRepositoryClient(discovered);
        return { client, wikis: await client.getWikis() };
      })();
      entry.catch(() => this.cloneClients.delete(connection.alias));
      this.cloneClients.set(connection.alias, entry);
    }
    return entry;
  }

  /** Resolves the wiki a call refers to. */
  public async resolveWiki(input: TargetInput): Promise<ResolvedWiki & { linkPath?: string; linkPageId?: number; anchor?: string }> {
    if (input.link) {
      const target = parsePageLink(input.link);
      if (!target) {
        throw new TargetError(`"${input.link}" is not an Azure DevOps wiki or PowerWiki link.`);
      }
      const connection = this.connectionForCollection(target.collectionUrl);
      const client = this.restClient(connection, target.project);
      const wiki = await client.findWiki(target.wiki ?? input.wiki);
      return {
        connection,
        project: target.project,
        client,
        wiki,
        linkPath: target.path,
        linkPageId: target.pageId,
        anchor: target.anchor
      };
    }

    const connection = this.connection(input.connection);
    if (connection.kind === "clone") {
      const { client, wikis } = await this.cloneClient(connection);
      const wanted = input.wiki?.toLowerCase();
      const wiki = wanted ? wikis.find((w) => w.name.toLowerCase() === wanted || w.id.toLowerCase() === wanted) : wikis[0];
      if (!wiki) {
        throw new TargetError(`No wiki "${input.wiki}" in ${connection.url}. Wikis: ${wikis.map((w) => w.name).join(", ")}.`);
      }
      return { connection, client, wiki };
    }

    const project = input.project ?? connection.defaultProject;
    if (!project) {
      throw new TargetError(
        `Connection "${connection.alias}" has no default project: pass "project", or a page link.`
      );
    }
    const client = this.restClient(connection, project);
    return { connection, project, client, wiki: await client.findWiki(input.wiki) };
  }

  /** Resolves a page; the path comes from `path`, the link, or the link's page id. */
  public async resolvePage(input: TargetInput): Promise<ResolvedPage> {
    const resolved = await this.resolveWiki(input);
    if (input.path) {
      return { ...resolved, path: normalizePagePath(input.path) };
    }
    if (resolved.linkPath) {
      return { ...resolved, path: resolved.linkPath };
    }
    if (resolved.linkPageId !== undefined && resolved.client instanceof RestWikiClient) {
      const page = await resolved.client.getPageById(resolved.wiki.id, resolved.linkPageId);
      return { ...resolved, path: page.path };
    }
    throw new TargetError('Name the page: pass "path" or a page link.');
  }

  public async readPage(page: ResolvedPage): Promise<PageSnapshot> {
    const raw = (await page.client.getPage(page.wiki.id, page.path)) as WikiPage & { gitItemPath?: string };
    const gitItemPath =
      raw.gitItemPath ?? (await page.client.getPageMeta(page.wiki.id, page.path).catch(() => undefined))?.gitItemPath;
    return {
      path: raw.path,
      id: raw.id,
      content: raw.content,
      version: raw.version ?? contentVersion(raw.content),
      gitItemPath
    };
  }

  /**
   * Saves a page only if it is still at `expectedVersion`. Azure DevOps checks
   * the ETag itself; a clone has no ETag, so the content hash stands in.
   */
  public async savePage(page: ResolvedPage, content: string, expectedVersion: string, comment?: string): Promise<PageSnapshot> {
    if (page.connection.kind === "clone") {
      const current = await page.client.getPage(page.wiki.id, page.path);
      if (contentVersion(current.content) !== expectedVersion) {
        throw new VersionConflictError(conflictMessage(page.path));
      }
      const saved = await page.client.savePage(page.wiki.id, { path: page.path, content, version: expectedVersion });
      return { path: saved.path, id: saved.id, content, version: contentVersion(content) };
    }
    try {
      const saved =
        page.client instanceof RestWikiClient
          ? await page.client.savePage(page.wiki.id, { path: page.path, content, version: expectedVersion }, comment)
          : await page.client.savePage(page.wiki.id, { path: page.path, content, version: expectedVersion });
      return { path: saved.path, id: saved.id, content, version: saved.version ?? "" };
    } catch (error) {
      // A stale ETag is 412; one Azure DevOps does not recognise at all is 400 naming IfMatch.
      if (
        error instanceof AdoHttpError &&
        (error.status === 412 || error.status === 409 || (error.status === 400 && /ifmatch/i.test(error.message)))
      ) {
        throw new VersionConflictError(conflictMessage(page.path));
      }
      throw error;
    }
  }
}

function conflictMessage(path: string): string {
  return `${path} changed since you read it. Read it again, reapply your edit, and save with the new version.`;
}

/** The version of a clone page: a hash of its content. */
export function contentVersion(content: string): string {
  return `sha256:${createHash("sha256").update(content, "utf8").digest("hex").slice(0, 16)}`;
}
