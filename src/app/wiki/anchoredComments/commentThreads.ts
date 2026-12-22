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
  readonly resolved: boolean;
}

export interface CommentThreadGroups {
  /** Unresolved threads whose passage is on the page, in page order. */
  readonly anchored: readonly CommentThread[];
  /** Unresolved threads whose passage could not be found. */
  readonly detached: readonly CommentThread[];
  /** Ordinary comments on the whole page, as before. */
  readonly page: readonly CommentThread[];
  /** Resolved threads of any kind. */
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
    return {
      root,
      body: stripSuggestionLine(parsed.body),
      anchor: parsed.anchor,
      ...(suggestion ? { suggestion } : {}),
      replies: (replies.get(root.id) ?? []).map((comment) => ({
        comment,
        body: parseCommentText(comment.text).body,
      })),
      resolved: root.state === "resolved" || root.state === "closed",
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
    if (thread.resolved) {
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
