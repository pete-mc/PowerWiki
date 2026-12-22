// Comments as threads, and threads as the comments panel groups them.
//
// Pure: replies are folded under the top-level comment they answer, each
// thread's anchor is read from its text, and the panel's groups - passages on
// the page, detached passages, page comments, resolved - are derived from the
// threads and where their anchors resolved. Pinned by `commentThreads.test.ts`.

import { parseCommentText, type CommentAnchor } from "../../../wiki/commentAnchor";
import { parseSuggestion, stripSuggestionLine, type ParsedSuggestion } from "../../../wiki/suggestedEdit";
import type { WikiComment } from "../../../wiki/WikiComment";
import type { AnchorResolution } from "./reanchor";

export interface CommentThread {
  readonly root: WikiComment;
  /** The root's text without its quote or anchor line. */
  readonly body: string;
  readonly anchor?: CommentAnchor;
  /** Set when the root comment is a suggested edit (AB#1952). */
  readonly suggestion?: ParsedSuggestion;
  readonly replies: readonly { readonly comment: WikiComment; readonly body: string }[];
  /** The service's own state: the root comment is resolved or closed. */
  readonly resolved: boolean;
  /**
   * A suggestion someone has applied or dismissed, from PowerWiki's reply on
   * the thread. Only a comment's creator can resolve it, so a suggestion
   * settled by someone else stays active in the service; it is shown as done
   * all the same.
   */
  readonly settled?: SuggestionOutcome;
}

export type SuggestionOutcome = "applied" | "dismissed";

/** The replies PowerWiki posts when a suggestion is applied or dismissed. */
export const APPLIED_REPLY = "Applied";
export const DISMISSED_REPLY = "Dismissed";

/** Whether a reply is one PowerWiki posted to settle a suggestion, and which. */
export function suggestionOutcome(replyText: string): SuggestionOutcome | undefined {
  const text = replyText.trim();
  if (text === APPLIED_REPLY) {
    return "applied";
  }
  if (text === DISMISSED_REPLY || (text.startsWith(`${DISMISSED_REPLY}: `) && text.length > DISMISSED_REPLY.length + 2)) {
    return "dismissed";
  }
  return undefined;
}

/**
 * Whether the current user may resolve or reopen a thread: Azure DevOps allows
 * it only for the root comment's creator. When the host cannot say who the
 * user is, or who wrote the comment, the service decides.
 */
export function canChangeThreadState(thread: CommentThread, currentUserId: string | undefined): boolean {
  if (!currentUserId || !thread.root.authorId) {
    return true;
  }
  return thread.root.authorId.toLowerCase() === currentUserId.toLowerCase();
}

/** Resolved in the service, or a suggestion settled by a reply: either way, done. */
export function isThreadClosed(thread: CommentThread): boolean {
  return thread.resolved || thread.settled !== undefined;
}

export interface CommentThreadGroups {
  /** Unresolved threads whose passage is on the page, in page order. */
  readonly anchored: readonly CommentThread[];
  /** Unresolved threads whose passage could not be found. */
  readonly detached: readonly CommentThread[];
  /** Ordinary comments on the whole page, as before. */
  readonly page: readonly CommentThread[];
  /** Resolved threads of any kind, and suggestions settled by a reply. */
  readonly resolved: readonly CommentThread[];
}

/** Groups a flat comment list into threads, oldest first. */
export function buildCommentThreads(comments: readonly WikiComment[]): CommentThread[] {
  const byId = new Map(comments.map((comment) => [comment.id, comment]));
  const rootOf = (comment: WikiComment): WikiComment => {
    let current = comment;
    const visited = new Set<number>();
    while (current.parentId && byId.has(current.parentId) && !visited.has(current.id)) {
      visited.add(current.id);
      current = byId.get(current.parentId)!;
    }
    return current;
  };

  const roots: WikiComment[] = [];
  const replies = new Map<number, WikiComment[]>();
  for (const comment of comments) {
    const root = rootOf(comment);
    if (root === comment) {
      roots.push(comment);
    } else {
      replies.set(root.id, [...(replies.get(root.id) ?? []), comment]);
    }
  }

  return roots.map((root) => {
    const parsed = parseCommentText(root.text);
    const suggestion = parseSuggestion(root.text);
    const threadReplies = (replies.get(root.id) ?? []).map((comment) => ({
      comment,
      body: parseCommentText(comment.text).body,
    }));
    // The latest outcome wins: a suggestion dismissed, then applied after all.
    const settled = suggestion
      ? threadReplies.reduce<SuggestionOutcome | undefined>((outcome, reply) => suggestionOutcome(reply.body) ?? outcome, undefined)
      : undefined;
    return {
      root,
      body: stripSuggestionLine(parsed.body),
      anchor: parsed.anchor,
      ...(suggestion ? { suggestion } : {}),
      replies: threadReplies,
      resolved: root.state === "resolved" || root.state === "closed",
      ...(settled ? { settled } : {}),
    };
  });
}

/** Splits threads into the panel's groups, given where each anchor resolved. */
export function groupCommentThreads(
  threads: readonly CommentThread[],
  resolutions: ReadonlyMap<number, AnchorResolution>
): CommentThreadGroups {
  const anchored: { thread: CommentThread; start: number }[] = [];
  const detached: CommentThread[] = [];
  const page: CommentThread[] = [];
  const resolved: CommentThread[] = [];

  for (const thread of threads) {
    if (isThreadClosed(thread)) {
      resolved.push(thread);
    } else if (!thread.anchor) {
      page.push(thread);
    } else {
      const resolution = resolutions.get(thread.root.id);
      if (resolution?.status === "anchored") {
        anchored.push({ thread, start: resolution.start });
      } else {
        detached.push(thread);
      }
    }
  }

  anchored.sort((a, b) => a.start - b.start);
  return { anchored: anchored.map((entry) => entry.thread), detached, page, resolved };
}

/** The quote a thread shows: its anchored text, or what kind of block it is on. */
export function threadQuote(thread: CommentThread): string | undefined {
  if (!thread.anchor) {
    return undefined;
  }
  if (thread.anchor.exact) {
    return thread.anchor.exact;
  }
  return thread.anchor.block !== undefined ? "Diagram" : undefined;
}
