// "Needs your review" (AB#1981): open suggestions and unanswered comment
// threads on the pages a person has been reading lately.
//
// Bounded on purpose. There is no wiki-wide comments query in Azure DevOps, so
// this asks page by page: only the person's Recent pages and Favourites
// (AB#1979), at most REVIEW_PAGE_LIMIT of them, a few requests at a time.
//
// The rules, pinned by `reviewQueue.test.ts`:
//   - A suggestion needs review while it is open: not resolved, not applied or
//     dismissed by a reply. Whoever wrote it - a single person suggesting and
//     applying is still a review step, and it keeps the check honest for a
//     one-identity canary.
//   - An ordinary thread is unanswered while it is open (active in the
//     service) and its last comment, the root or the latest reply, is not the
//     current user's.
//   - Newest activity first; a tie keeps the order of the pages (Recent, then
//     Favourites) and of the threads on a page.

import type { WikiComment } from "../../../wiki/WikiComment";
import type { WikiRepositoryClient } from "../../../wiki/WikiRepositoryClient";
import { buildCommentThreads, isThreadClosed, type CommentThread } from "../anchoredComments/commentThreads";

/** No more pages than this are asked about, however long Recent and Favourites are. */
export const REVIEW_PAGE_LIMIT = 15;
/** Pages asked about at once. */
export const REVIEW_CONCURRENCY = 4;

export interface ReviewUser {
  readonly id?: string;
  readonly displayName?: string;
}

export type ReviewEntryKind = "suggestion" | "unanswered";

export interface ReviewEntry {
  readonly kind: ReviewEntryKind;
  readonly pagePath: string;
  readonly pageId: number;
  readonly thread: CommentThread;
  /** The thread's latest comment: the root, or its newest reply. */
  readonly lastComment: WikiComment;
}

export interface ReviewQueue {
  readonly entries: readonly ReviewEntry[];
  /** Pages whose comments were read. */
  readonly checkedPages: number;
  /** Pages that are no longer there (deleted or moved): skipped without fuss. */
  readonly missingPages: readonly string[];
  /** Pages that are there but whose comments could not be read. */
  readonly failedPages: readonly string[];
}

/**
 * The pages to look at: Recent first (most recent first), then Favourites not
 * already in it, without duplicates, at most `limit`.
 */
export function reviewCandidatePaths(
  recent: readonly string[],
  favourites: readonly string[],
  limit = REVIEW_PAGE_LIMIT
): string[] {
  const paths: string[] = [];
  const seen = new Set<string>();
  for (const path of [...recent, ...favourites]) {
    const key = path.toLowerCase();
    if (!path || seen.has(key)) {
      continue;
    }
    seen.add(key);
    paths.push(path);
    if (paths.length >= limit) {
      break;
    }
  }
  return paths;
}

/**
 * Whether the current user wrote a comment: by identity id where both are
 * known, else by display name. Unknown is "not theirs", so a thread is listed
 * rather than silently dropped.
 */
export function isByUser(comment: WikiComment, user: ReviewUser): boolean {
  if (user.id && comment.authorId) {
    return user.id.toLowerCase() === comment.authorId.toLowerCase();
  }
  if (user.displayName && comment.authorName) {
    return user.displayName.trim().toLowerCase() === comment.authorName.trim().toLowerCase();
  }
  return false;
}

export function lastCommentOf(thread: CommentThread): WikiComment {
  return thread.replies.length > 0 ? thread.replies[thread.replies.length - 1].comment : thread.root;
}

/** The threads on one page that need the user, in the page's own order. */
export function reviewEntriesForPage(
  pagePath: string,
  pageId: number,
  comments: readonly WikiComment[],
  user: ReviewUser
): ReviewEntry[] {
  const entries: ReviewEntry[] = [];
  for (const thread of buildCommentThreads(comments)) {
    if (isThreadClosed(thread)) {
      continue;
    }
    const lastComment = lastCommentOf(thread);
    if (thread.suggestion) {
      entries.push({ kind: "suggestion", lastComment, pageId, pagePath, thread });
    } else if (!isByUser(lastComment, user)) {
      entries.push({ kind: "unanswered", lastComment, pageId, pagePath, thread });
    }
  }
  return entries;
}

/** Newest activity first; ties keep the order they were given in. */
export function orderReviewEntries(entries: readonly ReviewEntry[]): ReviewEntry[] {
  return entries
    .map((entry, index) => ({ entry, index, time: activityTime(entry.lastComment) }))
    .sort((a, b) => b.time - a.time || a.index - b.index)
    .map(({ entry }) => entry);
}

export interface LoadReviewQueueOptions {
  readonly client: WikiRepositoryClient;
  readonly wikiId: string;
  /** Already bounded by `reviewCandidatePaths`; cut to REVIEW_PAGE_LIMIT again here regardless. */
  readonly paths: readonly string[];
  readonly user: ReviewUser;
  readonly concurrency?: number;
}

/**
 * Reads each page's comments, a few pages at a time, and builds the list. A
 * page that has gone is skipped; one whose comments cannot be read is named in
 * `failedPages` so the list can say it is incomplete. Never rejects.
 */
export async function loadReviewQueue({
  client,
  concurrency = REVIEW_CONCURRENCY,
  paths,
  user,
  wikiId,
}: LoadReviewQueueOptions): Promise<ReviewQueue> {
  const bounded = paths.slice(0, REVIEW_PAGE_LIMIT);
  type PageResult =
    | { readonly status: "ok"; readonly entries: ReviewEntry[] }
    | { readonly status: "missing" | "failed"; readonly path: string };

  const results = await mapWithConcurrency(bounded, concurrency, async (path): Promise<PageResult> => {
    let pageId: number | undefined;
    try {
      pageId = (await client.getPageMeta(wikiId, path)).id;
    } catch {
      pageId = undefined;
    }
    if (!pageId) {
      return { path, status: "missing" };
    }
    try {
      const comments = await client.listComments(wikiId, pageId);
      return { entries: reviewEntriesForPage(path, pageId, comments, user), status: "ok" };
    } catch {
      return { path, status: "failed" };
    }
  });

  const entries: ReviewEntry[] = [];
  const missingPages: string[] = [];
  const failedPages: string[] = [];
  let checkedPages = 0;
  for (const result of results) {
    if (result.status === "ok") {
      checkedPages += 1;
      entries.push(...result.entries);
    } else if (result.status === "missing") {
      missingPages.push(result.path);
    } else {
      failedPages.push(result.path);
    }
  }
  return { checkedPages, entries: orderReviewEntries(entries), failedPages, missingPages };
}

/** Runs `work` over `items`, no more than `limit` at once, keeping the input order in the result. */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  work: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await work(items[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
  return results;
}

function activityTime(comment: WikiComment): number {
  const time = comment.createdDate ? Date.parse(comment.createdDate) : Number.NaN;
  return Number.isNaN(time) ? 0 : time;
}
