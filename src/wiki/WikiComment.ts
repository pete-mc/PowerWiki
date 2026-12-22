/** The backing-Git identity of a wiki page, needed for comments and history. */
export interface WikiPageMeta {
  readonly gitItemPath?: string;
  readonly id?: number;
}

/** The most recent change to a wiki page, derived from its Git history. */
export interface WikiPageChange {
  readonly authorName?: string;
  readonly date?: string;
}

/** One revision of a wiki page (a Git commit that touched its file). */
export interface WikiPageRevision {
  readonly commitId: string;
  readonly authorName?: string;
  readonly date?: string;
  readonly comment?: string;
  /** Git item path of the page's file at that revision. */
  readonly gitItemPath: string;
}

/**
 * A comment's state. Azure DevOps comments carry one (Active, Resolved,
 * Closed); PowerWiki resolves anchored threads with it.
 */
export type WikiCommentState = "active" | "resolved" | "closed";

/**
 * The reactions PowerWiki offers on a comment. Azure DevOps has more (dislike,
 * hooray, smile, confused); a like and a heart are what a phone has room for.
 */
export type WikiCommentReactionType = "like" | "heart";

export const WIKI_COMMENT_REACTION_TYPES: readonly WikiCommentReactionType[] = ["like", "heart"];

/** One kind of reaction on a comment: how many, and whether one is the current user's. */
export interface WikiCommentReaction {
  readonly count: number;
  /** The signed-in user has reacted this way. */
  readonly mine: boolean;
}

export type WikiCommentReactions = Partial<Readonly<Record<WikiCommentReactionType, WikiCommentReaction>>>;

/** A single comment on a wiki page. */
export interface WikiComment {
  readonly authorImageUrl?: string;
  /**
   * The creator's identity id, where the host reports one. Azure DevOps lets
   * only a comment's creator change its state (resolve or reopen it).
   */
  readonly authorId?: string;
  readonly authorName?: string;
  readonly createdDate?: string;
  readonly id: number;
  /** Set on a reply: the id of the comment it answers. Absent (or 0) on a top-level comment. */
  readonly parentId?: number;
  /** Absent when the host does not report one; treat as active. */
  readonly state?: WikiCommentState;
  readonly text: string;
  /** Like and heart counts, where the host reports reactions. Absent: none reported. */
  readonly reactions?: WikiCommentReactions;
}
