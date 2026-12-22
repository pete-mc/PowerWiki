// WikiRepositoryClient over the Azure DevOps REST API, for the MCP server.
// One instance per collection + project. Tool code runs against the shared
// WikiRepositoryClient interface, so a clone (GitWikiRepositoryClient) and an
// organization behave the same way.

import type { WikiComment, WikiPageChange, WikiPageMeta, WikiPageRevision } from "../wiki/WikiComment";
import type { WikiAttachment, WikiPage, WikiPageSummary, WikiSummary } from "../wiki/WikiPage";
import type { WikiRepositoryClient } from "../wiki/WikiRepositoryClient";
import { joinRepositoryPath } from "../wiki/repositoryItemPath";
import type { AdoHttp } from "./adoHttp";

const API = "api-version=7.1";

interface RawWiki {
  readonly id: string;
  readonly name: string;
  readonly mappedPath?: string;
  readonly repositoryId?: string;
  readonly remoteUrl?: string;
  readonly projectId?: string;
  readonly type?: string;
  readonly versions?: readonly { readonly version?: string }[];
}

interface RawPage {
  readonly id?: number;
  readonly path: string;
  readonly content?: string;
  readonly gitItemPath?: string;
  readonly order?: number;
  readonly isParentPage?: boolean;
  readonly subPages?: readonly RawPage[];
}

/** Extra details the MCP tools need that the shared interface does not carry. */
export interface WikiDetails extends WikiSummary {
  readonly projectId?: string;
  readonly type?: string;
}

export class RestWikiClient implements WikiRepositoryClient {
  private wikiCache: Promise<WikiDetails[]> | undefined;

  public constructor(
    private readonly http: AdoHttp,
    private readonly collectionUrl: string,
    private readonly project: string
  ) {}

  private projectUrl(): string {
    return `${this.collectionUrl}/${encodeURIComponent(this.project)}`;
  }

  private wikiUrl(wikiId: string, suffix: string): string {
    return `${this.projectUrl()}/_apis/wiki/wikis/${encodeURIComponent(wikiId)}/${suffix}`;
  }

  private gitUrl(repositoryId: string, suffix: string): string {
    return `${this.projectUrl()}/_apis/git/repositories/${encodeURIComponent(repositoryId)}/${suffix}`;
  }

  // --- wikis --------------------------------------------------------------

  public getWikis(): Promise<WikiSummary[]> {
    return this.getWikiDetails();
  }

  public getWikiDetails(): Promise<WikiDetails[]> {
    this.wikiCache ??= this.http
      .json<{ value: RawWiki[] }>(`${this.projectUrl()}/_apis/wiki/wikis?${API}`)
      .then((body) =>
        body.value.map((wiki) => ({
          id: wiki.id,
          name: wiki.name,
          mappedPath: wiki.mappedPath,
          repositoryId: wiki.repositoryId,
          remoteUrl: wiki.remoteUrl,
          projectId: wiki.projectId,
          type: wiki.type,
          version: wiki.versions?.[0]?.version
        }))
      )
      .catch((error: unknown) => {
        this.wikiCache = undefined;
        throw error;
      });
    return this.wikiCache;
  }

  /** Finds a wiki by id or name (case-insensitive); the first wiki when none is given. */
  public async findWiki(idOrName?: string): Promise<WikiDetails> {
    const wikis = await this.getWikiDetails();
    if (wikis.length === 0) {
      throw new Error(`Project "${this.project}" has no wiki.`);
    }
    if (!idOrName) {
      return wikis.find((wiki) => wiki.type === "projectWiki") ?? wikis[0];
    }
    const wanted = idOrName.toLowerCase();
    const match = wikis.find((wiki) => wiki.id.toLowerCase() === wanted || wiki.name.toLowerCase() === wanted);
    if (!match) {
      throw new Error(
        `No wiki "${idOrName}" in project "${this.project}". Wikis: ${wikis.map((wiki) => wiki.name).join(", ")}.`
      );
    }
    return match;
  }

  public async getRepositoryCloneUrl(repositoryId: string): Promise<string | undefined> {
    const repo = await this.http.json<{ remoteUrl?: string }>(
      `${this.projectUrl()}/_apis/git/repositories/${encodeURIComponent(repositoryId)}?${API}`
    );
    return repo.remoteUrl;
  }

  // --- pages --------------------------------------------------------------

  public async getPage(wikiId: string, path: string): Promise<WikiPage & { gitItemPath?: string }> {
    const response = await this.http.request(
      this.wikiUrl(wikiId, `pages?path=${encodeURIComponent(path)}&includeContent=true&${API}`)
    );
    const page = (await response.json()) as RawPage;
    return {
      id: page.id,
      path: page.path,
      content: page.content ?? "",
      version: response.headers.get("ETag") ?? undefined,
      gitItemPath: page.gitItemPath
    };
  }

  public async getPageById(wikiId: string, id: number): Promise<WikiPage & { gitItemPath?: string }> {
    const response = await this.http.request(this.wikiUrl(wikiId, `pages/${id}?includeContent=true&${API}`));
    const page = (await response.json()) as RawPage;
    return {
      id: page.id,
      path: page.path,
      content: page.content ?? "",
      version: response.headers.get("ETag") ?? undefined,
      gitItemPath: page.gitItemPath
    };
  }

  public async getPageMeta(wikiId: string, path: string): Promise<WikiPageMeta> {
    const page = await this.http.json<RawPage>(this.wikiUrl(wikiId, `pages?path=${encodeURIComponent(path)}&${API}`));
    return { id: page.id, gitItemPath: page.gitItemPath };
  }

  public async getAllPages(wikiId: string): Promise<WikiPageSummary[]> {
    const root = await this.http.json<RawPage>(
      this.wikiUrl(wikiId, `pages?path=%2F&recursionLevel=full&${API}`)
    );
    const pages: WikiPageSummary[] = [];
    const visit = (page: RawPage) => {
      if (page.path !== "/") {
        pages.push(toSummary(page));
      }
      for (const child of page.subPages ?? []) {
        visit(child);
      }
    };
    visit(root);
    return pages;
  }

  public async getChildPages(wikiId: string, parentPath: string): Promise<WikiPageSummary[]> {
    const parent = await this.http.json<RawPage>(
      this.wikiUrl(wikiId, `pages?path=${encodeURIComponent(parentPath)}&recursionLevel=oneLevel&${API}`)
    );
    return (parent.subPages ?? []).map(toSummary);
  }

  public async createPage(wikiId: string, path: string, content = "", comment?: string): Promise<WikiPage> {
    const response = await this.http.request(this.wikiUrl(wikiId, `pages?${pageQuery(path, comment)}`), {
      method: "PUT",
      body: { content }
    });
    const page = (await response.json()) as RawPage;
    return { id: page.id, path: page.path, content: page.content ?? content, version: response.headers.get("ETag") ?? undefined };
  }

  public async savePage(wikiId: string, page: WikiPage, comment?: string): Promise<WikiPage> {
    if (!page.version) {
      throw new Error("Saving an existing page needs the version it was read at.");
    }
    const response = await this.http.request(
      this.wikiUrl(wikiId, `pages?${pageQuery(page.path, comment)}`),
      { method: "PUT", body: { content: page.content }, headers: { "If-Match": page.version } }
    );
    const saved = (await response.json()) as RawPage;
    return {
      id: saved.id,
      path: saved.path,
      content: saved.content ?? page.content,
      version: response.headers.get("ETag") ?? undefined
    };
  }

  public async deletePage(wikiId: string, path: string): Promise<void> {
    await this.http.request(this.wikiUrl(wikiId, `pages?path=${encodeURIComponent(path)}&${API}`), {
      method: "DELETE"
    });
  }

  public async movePage(wikiId: string, path: string, newPath: string, newOrder: number): Promise<WikiPage> {
    const body = await this.http.json<{ page?: RawPage }>(this.wikiUrl(wikiId, `pagemoves?${API}`), {
      method: "POST",
      body: { path, newPath, newOrder }
    });
    return { id: body.page?.id, path: body.page?.path ?? newPath, content: body.page?.content ?? "" };
  }

  // --- attachments ----------------------------------------------------------

  public async createAttachment(wikiId: string, name: string, base64Content: string): Promise<WikiAttachment> {
    const body = await this.http.json<{ name: string; path: string }>(
      this.wikiUrl(wikiId, `attachments?name=${encodeURIComponent(name)}&${API}`),
      { method: "PUT", rawBody: base64Content }
    );
    return { name: body.name, path: body.path };
  }

  public async listAttachments(repositoryId: string, mappedPath: string | undefined): Promise<WikiAttachment[]> {
    const scope = joinRepositoryPath(mappedPath, "/.attachments");
    try {
      const body = await this.http.json<{ value: { path: string; isFolder?: boolean }[] }>(
        this.gitUrl(repositoryId, `items?scopePath=${encodeURIComponent(scope)}&recursionLevel=OneLevel&${API}`)
      );
      return body.value
        .filter((item) => !item.isFolder)
        .map((item) => {
          const name = item.path.split("/").at(-1) ?? item.path;
          return { name, path: `/.attachments/${name}` };
        });
    } catch {
      // A wiki with no attachments yet has no folder.
      return [];
    }
  }

  public async getItemBytes(repositoryId: string, repoPath: string): Promise<ArrayBuffer> {
    const response = await this.http.request(
      this.gitUrl(repositoryId, `items?path=${encodeURIComponent(repoPath)}&$format=octetStream&${API}`),
      { headers: { Accept: "application/octet-stream" } }
    );
    return response.arrayBuffer();
  }

  // --- history --------------------------------------------------------------

  public async getPageLastChange(repositoryId: string, gitItemPath: string, branch?: string): Promise<WikiPageChange | undefined> {
    const [latest] = await this.getPageRevisions(repositoryId, gitItemPath, branch, 1);
    return latest ? { authorName: latest.authorName, date: latest.date } : undefined;
  }

  public async getPageRevisions(repositoryId: string, gitItemPath: string, branch?: string, top = 20): Promise<WikiPageRevision[]> {
    const query = new URLSearchParams({
      "searchCriteria.itemPath": gitItemPath,
      "searchCriteria.$top": String(top),
      "api-version": "7.1"
    });
    if (branch) {
      query.set("searchCriteria.itemVersion.version", branch);
      query.set("searchCriteria.itemVersion.versionType", "branch");
    }
    const body = await this.http.json<{
      value: { commitId: string; comment?: string; author?: { name?: string; date?: string } }[];
    }>(this.gitUrl(repositoryId, `commits?${query.toString()}`));
    return body.value.map((commit) => ({
      commitId: commit.commitId,
      authorName: commit.author?.name,
      date: commit.author?.date,
      comment: commit.comment,
      gitItemPath
    }));
  }

  public async getPageContentAtCommit(repositoryId: string, gitItemPath: string, commitId: string): Promise<string> {
    const query = new URLSearchParams({
      path: gitItemPath,
      "versionDescriptor.version": commitId,
      "versionDescriptor.versionType": "commit",
      includeContent: "true",
      "api-version": "7.1"
    });
    const body = await this.http.json<{ content?: string }>(this.gitUrl(repositoryId, `items?${query.toString()}`));
    return body.content ?? "";
  }

  // --- not offered by the MCP server ------------------------------------------

  public addComment(): Promise<WikiComment> {
    return Promise.reject(new Error("Comments are not available through the PowerWiki MCP server."));
  }

  public listComments(): Promise<WikiComment[]> {
    return Promise.reject(new Error("Comments are not available through the PowerWiki MCP server."));
  }

  public setCommentState(): Promise<WikiComment> {
    return Promise.reject(new Error("Comments are not available through the PowerWiki MCP server."));
  }
}

/** `path=…` plus the commit comment Azure DevOps records for the change. */
function pageQuery(path: string, comment?: string): string {
  const query = new URLSearchParams({ path });
  if (comment) {
    query.set("comment", comment);
  }
  query.set("api-version", "7.1");
  return query.toString();
}

function toSummary(page: RawPage): WikiPageSummary {
  return {
    id: page.id ?? 0,
    path: page.path,
    order: page.order ?? 0,
    isParentPage: page.isParentPage ?? (page.subPages?.length ?? 0) > 0
  };
}
