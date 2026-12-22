import type {
  WikiComment,
  WikiCommentReaction,
  WikiCommentReactionType,
  WikiCommentState,
  WikiPageChange,
  WikiPageMeta,
  WikiPageRevision
} from "./WikiComment";
import type { WikiAttachment, WikiPage, WikiPageSummary, WikiSummary } from "./WikiPage";

export interface WikiRepositoryClient {
  /**
   * Adds a comment to a page and returns it: top-level, or a reply to
   * `parentId`.
   */
  addComment(wikiId: string, pageId: number, text: string, parentId?: number): Promise<WikiComment>;
  /**
   * Uploads a file to the wiki's `.attachments` folder and returns its name and
   * wiki-relative path. `base64Content` is the file's bytes, base64-encoded.
   */
  createAttachment(wikiId: string, name: string, base64Content: string): Promise<WikiAttachment>;
  /** Creates a new (empty by default) page at the given path. */
  createPage(wikiId: string, path: string, content?: string): Promise<WikiPage>;
  /** Deletes the page at the given path and any of its sub-pages. */
  deletePage(wikiId: string, path: string): Promise<void>;
  /**
   * Every page in the wiki, flattened, in a single request.
   *
   * The tree loads a level at a time, which is right for browsing but means a
   * name filter can only see what happens to be expanded. This is the whole
   * structure at once so the filter can match a page the user has never opened.
   * Paths and ordering only — no content, so the cost is proportional to the
   * page count rather than the wiki's size on disk.
   */
  getAllPages(wikiId: string): Promise<WikiPageSummary[]>;
  /** Returns the direct children of parentPath (one level deep). */
  getChildPages(wikiId: string, parentPath: string): Promise<WikiPageSummary[]>;
  /** Raw bytes of a file in the wiki's Git repository, used by export. */
  getItemBytes(repositoryId: string, repoPath: string): Promise<ArrayBuffer>;
  /**
   * The Git clone URL of the wiki's backing repository, or undefined when the
   * host cannot determine one.
   *
   * Deliberately not `WikiSummary.remoteUrl`: that field is the wiki's *web*
   * URL from the Wiki API (`.../_wiki/wikis/<wikiId>`), which git cannot clone
   * — it follows the redirect to a sign-in page and fails with "unable to
   * update url base from redirection". The clone URL is a property of the
   * repository, and has to be asked for as one.
   */
  getRepositoryCloneUrl(repositoryId: string): Promise<string | undefined>;
  getPage(wikiId: string, path: string): Promise<WikiPage>;
  /** The page's Markdown as it was at a specific commit, for history compare. */
  getPageContentAtCommit(
    repositoryId: string,
    gitItemPath: string,
    commitId: string
  ): Promise<string>;
  /** Returns the id and backing Git path for a page (for comments and history). */
  getPageMeta(wikiId: string, path: string): Promise<WikiPageMeta>;
  /** Returns the author and date of the most recent change to a page's file. */
  getPageLastChange(repositoryId: string, gitItemPath: string, branch?: string): Promise<WikiPageChange | undefined>;
  /** Commits that touched the page's file, newest first. */
  getPageRevisions(
    repositoryId: string,
    gitItemPath: string,
    branch?: string,
    top?: number
  ): Promise<WikiPageRevision[]>;
  getWikis(): Promise<WikiSummary[]>;
  /** Files under the wiki's `.attachments` folder. */
  listAttachments(
    repositoryId: string,
    mappedPath: string | undefined
  ): Promise<WikiAttachment[]>;
  /** Returns a page's comments and their replies, flattened, oldest first. */
  listComments(wikiId: string, pageId: number): Promise<WikiComment[]>;
  /**
   * Sets a comment's state (resolving or reopening a thread) and returns the
   * updated comment. The comment's text is sent back unchanged.
   */
  setCommentState(
    wikiId: string,
    pageId: number,
    comment: WikiComment,
    state: WikiCommentState
  ): Promise<WikiComment>;
  /**
   * Adds (`engaged` true) or removes the current user's reaction to a comment
   * and returns the reaction's new count. Absent where the host has no comment
   * reactions; the UI then offers none. Azure DevOps answers it under the
   * `vso.wiki_write` scope the extension already holds.
   */
  setCommentReaction?(
    wikiId: string,
    pageId: number,
    commentId: number,
    type: WikiCommentReactionType,
    engaged: boolean
  ): Promise<WikiCommentReaction>;
  /**
   * Moves the page at path to newPath and/or repositions it within its parent.
   * Used by both the "Move page" action and drag-and-drop reordering.
   */
  movePage(wikiId: string, path: string, newPath: string, newOrder: number): Promise<WikiPage>;
  /**
   * Saves a page's content. `page.version` is the version the edit started
   * from (as `getPage` returned it); when the stored page has moved on since,
   * the save is refused with a `PageVersionConflictError` rather than
   * overwriting someone else's change. A page without a version is written
   * unconditionally.
   */
  savePage(wikiId: string, page: WikiPage): Promise<WikiPage>;
}
