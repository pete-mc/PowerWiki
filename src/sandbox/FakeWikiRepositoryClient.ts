import type {
  WikiComment,
  WikiCommentReaction,
  WikiCommentReactionType,
  WikiCommentState,
  WikiPageChange,
  WikiPageMeta,
  WikiPageRevision
} from "../wiki/WikiComment";
import type {
  WikiAttachment,
  WikiPage,
  WikiPageSummary,
  WikiSummary
} from "../wiki/WikiPage";
import { PageVersionConflictError } from "../wiki/pageVersionConflict";
import type { WikiRepositoryClient } from "../wiki/WikiRepositoryClient";

/**
 * An in-memory {@link WikiRepositoryClient} for the local sandbox.
 *
 * It exists so the whole PowerWiki UI can be driven on a laptop with no Azure
 * DevOps organization, no extension install, and no sign-in — see
 * `src/sandbox/main.tsx`. Nothing here talks to a network.
 *
 * This is deliberately a *fake* (a working in-memory implementation) rather than
 * a stack of stubs: page create/rename/move/delete and comments all mutate real
 * state, so tree behaviour, ordering, and reparenting can be exercised the way
 * the real client behaves. It is not a substitute for the end-to-end pass — it
 * cannot catch REST-contract drift, permission errors, or CDN issues, which is
 * what `npm run pw:verify` against a canary build is for.
 */
export class FakeWikiRepositoryClient implements WikiRepositoryClient {
  private readonly pages = new Map<string, StoredPage>();
  private readonly comments = new Map<number, WikiComment[]>();
  private readonly wikis: readonly WikiSummary[];
  private nextId = 1;
  private nextCommentId = 1;
  /** Artificial delay per call, so loading states are visible in the sandbox. */
  private readonly latencyMs: number;
  private readonly wikisLatencyMs?: number;
  private readonly userId?: string;

  constructor(seed: readonly SeedPage[], options: FakeWikiOptions = {}) {
    this.latencyMs = options.latencyMs ?? 120;
    this.wikisLatencyMs = options.wikisLatencyMs;
    this.userId = options.userId;
    this.wikis = options.wikis ?? [
      {
        id: "sandbox-wiki",
        name: "Sandbox.wiki",
        repositoryId: "sandbox-repo",
        version: "wikiMaster",
        // What the Wiki API actually returns: the wiki's *web* URL, which git
        // cannot clone. Kept realistic on purpose — a fixture holding a `_git`
        // URL here would let the clone action regress to using this field
        // without any test noticing.
        remoteUrl: "https://dev.azure.com/sandbox/11111111-2222-3333-4444-555555555555/_wiki/wikis/66666666-7777-8888-9999-000000000000"
      }
    ];

    // Seed order defines sibling order, which is what the tree renders and what
    // drag-and-drop reordering mutates.
    const byParent = new Map<string, number>();
    for (const page of seed) {
      const parent = parentPath(page.path);
      const order = byParent.get(parent) ?? 0;
      byParent.set(parent, order + 1);
      this.pages.set(page.path, {
        content: page.content,
        id: this.nextId++,
        order,
        path: page.path,
        revision: 1
      });
    }
  }

  async addComment(_wikiId: string, pageId: number, text: string, parentId?: number): Promise<WikiComment> {
    await this.tick();
    const comment: WikiComment = {
      ...(this.userId ? { authorId: this.userId } : {}),
      authorName: "Sandbox User",
      createdDate: FIXED_DATE,
      id: this.nextCommentId++,
      parentId: parentId || undefined,
      state: "active",
      text
    };
    const existing = this.comments.get(pageId) ?? [];
    this.comments.set(pageId, [...existing, comment]);
    return comment;
  }

  /** Every attachment uploaded so far, newest last: what the e2e suite checks an upload against. */
  public readonly uploadedAttachments: { readonly name: string; readonly bytes: number }[] = [];

  async createAttachment(
    _wikiId: string,
    name: string,
    base64Content: string
  ): Promise<WikiAttachment> {
    await this.tick();
    const padding = base64Content.endsWith("==") ? 2 : base64Content.endsWith("=") ? 1 : 0;
    this.uploadedAttachments.push({ name, bytes: (base64Content.length * 3) / 4 - padding });
    // The upload is accepted and referenced so the editor's insert-markdown path
    // is exercised, but the bytes are dropped: resolving an attachment back to an
    // image goes through the host, so an uploaded image renders broken here. That
    // is a known sandbox limit, not a bug — verify attachments end to end.
    return { name, path: `/.attachments/${name}` };
  }

  async createPage(_wikiId: string, path: string, content = ""): Promise<WikiPage> {
    await this.tick();
    if (this.pages.has(path)) {
      throw new Error(`A page already exists at ${path}.`);
    }
    const page: StoredPage = {
      content,
      id: this.nextId++,
      order: this.siblingCount(parentPath(path)),
      path,
      revision: 1
    };
    this.pages.set(path, page);
    return toWikiPage(page);
  }

  async deletePage(_wikiId: string, path: string): Promise<void> {
    await this.tick();
    // Deleting a page deletes its subtree, matching the real API.
    for (const key of [...this.pages.keys()]) {
      if (key === path || key.startsWith(`${path}/`)) {
        this.pages.delete(key);
      }
    }
  }

  async getAllPages(_wikiId: string): Promise<WikiPageSummary[]> {
    await this.tick();
    return [...this.pages.values()]
      .sort((a, b) => a.path.localeCompare(b.path))
      .map((page) => ({
        id: page.id,
        isParentPage: this.hasChildren(page.path),
        order: page.order,
        path: page.path
      }));
  }

  async getChildPages(_wikiId: string, parentPath_: string): Promise<WikiPageSummary[]> {
    await this.tick();
    return [...this.pages.values()]
      .filter((page) => parentPath(page.path) === normalizeParent(parentPath_))
      .sort((a, b) => a.order - b.order)
      .map((page) => ({
        id: page.id,
        isParentPage: this.hasChildren(page.path),
        order: page.order,
        path: page.path
      }));
  }

  async getPage(_wikiId: string, path: string): Promise<WikiPage> {
    await this.tick();
    const page = this.pages.get(path);
    if (!page) {
      throw new Error(`Page not found: ${path}`);
    }
    return toWikiPage(page);
  }

  async getPageMeta(_wikiId: string, path: string): Promise<WikiPageMeta> {
    await this.tick();
    const page = this.pages.get(path);
    return { gitItemPath: `${path}.md`, id: page?.id };
  }

  async getPageLastChange(): Promise<WikiPageChange | undefined> {
    await this.tick();
    return { authorName: "Sandbox User", date: FIXED_DATE };
  }

  async getItemBytes(): Promise<ArrayBuffer> {
    await this.tick();
    // Export asks for attachment bytes. The sandbox drops uploaded bytes, so an
    // empty buffer is the honest answer; callers treat it as an unresolvable
    // image and fall back rather than crashing.
    return new ArrayBuffer(0);
  }

  async getPageContentAtCommit(
    _repositoryId: string,
    gitItemPath: string,
    commitId: string
  ): Promise<string> {
    await this.tick();
    const path = gitItemPath.replace(/\.md$/, "");
    const current = this.pages.get(path);
    // Only one synthetic prior revision exists, so "old" content is the current
    // content with a marker line. That is enough to exercise the diff view.
    return commitId === SYNTHETIC_COMMIT_ID
      ? `${current?.content ?? ""}\n\nEdited in the sandbox.\n`
      : (current?.content ?? "");
  }

  async getPageRevisions(): Promise<WikiPageRevision[]> {
    await this.tick();
    return [
      {
        commitId: SYNTHETIC_COMMIT_ID,
        authorName: "Sandbox User",
        date: FIXED_DATE,
        comment: "Seed the sandbox wiki",
        gitItemPath: "/Home.md"
      }
    ];
  }

  async getRepositoryCloneUrl(): Promise<string | undefined> {
    await this.tick();
    return "https://dev.azure.com/sandbox/Sandbox/_git/Sandbox.wiki";
  }

  async getWikis(): Promise<WikiSummary[]> {
    await (this.wikisLatencyMs === undefined
      ? this.tick()
      : new Promise((resolve) => setTimeout(resolve, this.wikisLatencyMs)));
    return [...this.wikis];
  }

  async listComments(_wikiId: string, pageId: number): Promise<WikiComment[]> {
    await this.tick();
    return [...(this.comments.get(pageId) ?? [])];
  }

  async setCommentState(
    _wikiId: string,
    pageId: number,
    comment: WikiComment,
    state: WikiCommentState
  ): Promise<WikiComment> {
    await this.tick();
    const existing = this.comments.get(pageId) ?? [];
    const stored = existing.find((candidate) => candidate.id === comment.id);
    if (!stored) {
      throw new Error(`Comment ${comment.id} not found.`);
    }
    // Azure DevOps' rule, word for word: only a comment's creator may update it.
    if (this.userId && stored.authorId && stored.authorId !== this.userId) {
      throw new Error(
        `VS403664: Unable to update the comment ${comment.id}, you must be a creator of the comment to update it.`
      );
    }
    const updated: WikiComment = { ...stored, state };
    this.comments.set(pageId, existing.map((candidate) => (candidate.id === comment.id ? updated : candidate)));
    return updated;
  }

  /** Reactions as Azure DevOps keeps them: a count per kind, and whether one is ours. */
  async setCommentReaction(
    _wikiId: string,
    pageId: number,
    commentId: number,
    type: WikiCommentReactionType,
    engaged: boolean
  ): Promise<WikiCommentReaction> {
    await this.tick();
    const existing = this.comments.get(pageId) ?? [];
    const stored = existing.find((candidate) => candidate.id === commentId);
    if (!stored) {
      throw new Error(`Comment ${commentId} not found.`);
    }
    const current = stored.reactions?.[type] ?? { count: 0, mine: false };
    const next: WikiCommentReaction =
      current.mine === engaged ? current : { count: Math.max(0, current.count + (engaged ? 1 : -1)), mine: engaged };
    const updated: WikiComment = { ...stored, reactions: { ...stored.reactions, [type]: next } };
    this.comments.set(pageId, existing.map((candidate) => (candidate.id === commentId ? updated : candidate)));
    return next;
  }

  async listAttachments(): Promise<WikiAttachment[]> {
    await this.tick();
    return [];
  }

  async movePage(
    _wikiId: string,
    path: string,
    newPath: string,
    newOrder: number
  ): Promise<WikiPage> {
    await this.tick();
    const page = this.pages.get(path);
    if (!page) {
      throw new Error(`Page not found: ${path}`);
    }
    if (newPath !== path && this.pages.has(newPath)) {
      throw new Error(`A page already exists at ${newPath}.`);
    }

    // Move the page and re-key its whole subtree, which is what makes a rename
    // of a parent behave like the real wiki.
    const moved: StoredPage[] = [];
    for (const key of [...this.pages.keys()]) {
      if (key !== path && !key.startsWith(`${path}/`)) {
        continue;
      }
      const existing = this.pages.get(key)!;
      this.pages.delete(key);
      moved.push({ ...existing, path: newPath + key.slice(path.length) });
    }
    for (const entry of moved) {
      this.pages.set(entry.path, entry);
    }

    const target = this.pages.get(newPath)!;
    target.order = newOrder;
    this.resequence(parentPath(newPath), newPath, newOrder);
    return toWikiPage(target);
  }

  /**
   * Saves a page, refusing a stale version the way the hub's If-Match does: a
   * page saved by someone else since `page.version` was read is a
   * `PageVersionConflictError`, which is what drives the editor's merge.
   */
  async savePage(_wikiId: string, page: WikiPage): Promise<WikiPage> {
    await this.tick();
    const existing = this.pages.get(page.path);
    if (!existing) {
      throw new Error(`Page not found: ${page.path}`);
    }
    if (page.version !== undefined && page.version !== versionOf(existing)) {
      throw new PageVersionConflictError(page.path);
    }
    existing.content = page.content;
    existing.revision += 1;
    return toWikiPage(existing);
  }

  /**
   * Test hook: someone else saves the page, as an edit in the built-in wiki
   * would. Bumps the version so a save from an editor opened before it is
   * refused as a conflict. The sandbox page exposes it (see `main.tsx`) so the
   * end-to-end suite can make a save collide.
   */
  async saveAsSomeoneElse(path: string, content: string): Promise<void> {
    const existing = this.pages.get(path);
    if (!existing) {
      throw new Error(`Page not found: ${path}`);
    }
    existing.content = content;
    existing.revision += 1;
  }

  /**
   * Test hook: someone else comments on a page (or replies to a comment), so
   * the creator-only rule for resolving can be exercised. Exposed by the
   * sandbox page like `saveAsSomeoneElse`.
   */
  async commentAsSomeoneElse(path: string, text: string, parentId?: number): Promise<WikiComment> {
    const page = this.pages.get(path);
    if (!page) {
      throw new Error(`Page not found: ${path}`);
    }
    const comment: WikiComment = {
      authorId: "22222222-2222-2222-2222-222222222222",
      authorName: "Someone Else",
      createdDate: FIXED_DATE,
      id: this.nextCommentId++,
      parentId: parentId || undefined,
      state: "active",
      text,
    };
    this.comments.set(page.id, [...(this.comments.get(page.id) ?? []), comment]);
    return comment;
  }

  private hasChildren(path: string): boolean {
    for (const key of this.pages.keys()) {
      if (parentPath(key) === path) {
        return true;
      }
    }
    return false;
  }

  private siblingCount(parent: string): number {
    let count = 0;
    for (const key of this.pages.keys()) {
      if (parentPath(key) === parent) {
        count += 1;
      }
    }
    return count;
  }

  /**
   * Renumbers a parent's children so `movedPath` sits at `newOrder` and the rest
   * keep their relative order without duplicate slots.
   */
  private resequence(parent: string, movedPath: string, newOrder: number): void {
    const siblings = [...this.pages.values()]
      .filter((page) => parentPath(page.path) === parent && page.path !== movedPath)
      .sort((a, b) => a.order - b.order);

    const moved = this.pages.get(movedPath)!;
    const clamped = Math.max(0, Math.min(newOrder, siblings.length));
    siblings.splice(clamped, 0, moved);
    siblings.forEach((page, index) => {
      page.order = index;
    });
  }

  private tick(): Promise<void> {
    return this.latencyMs > 0
      ? new Promise((resolve) => setTimeout(resolve, this.latencyMs))
      : Promise.resolve();
  }
}

export interface FakeWikiOptions {
  readonly latencyMs?: number;
  /**
   * The wiki list's own delay, when it should differ from `latencyMs`: a slow
   * list is how the hub opens a wiki from the list kept from the last visit
   * before the fresh one answers.
   */
  readonly wikisLatencyMs?: number;
  /**
   * The signed-in user's identity id. When set, comments record their author
   * and only the author may change a comment's state, as in Azure DevOps.
   */
  readonly userId?: string;
  readonly wikis?: readonly WikiSummary[];
}

export interface SeedPage {
  readonly content: string;
  readonly path: string;
}

interface StoredPage {
  content: string;
  /** Bumped on every save; the page's version is derived from it. */
  revision: number;
  readonly id: number;
  order: number;
  readonly path: string;
}

// A fixed date keeps sandbox screenshots and any snapshot stable.
const FIXED_DATE = "2026-01-15T09:30:00Z";

// The single prior revision the sandbox pretends to have.
const SYNTHETIC_COMMIT_ID = "0".repeat(40);

/** Stands in for the hub's ETag: changes on every save. */
function versionOf(page: StoredPage): string {
  return `sandbox-${page.revision}`;
}

function toWikiPage(page: StoredPage): WikiPage {
  return { content: page.content, id: page.id, path: page.path, version: versionOf(page) };
}

function normalizeParent(path: string): string {
  return path === "" ? "/" : path;
}

function parentPath(path: string): string {
  const segments = path.split("/").filter(Boolean);
  return segments.length <= 1 ? "/" : `/${segments.slice(0, -1).join("/")}`;
}
