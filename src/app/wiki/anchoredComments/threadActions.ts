// Settling a thread with a reply ("Applied", "Dismissed: …"), shared by the
// comments panel on the page and the "Needs your review" list (AB#1981), which
// settles threads on pages other than the one on screen.

import type { WikiComment } from "../../../wiki/WikiComment";
import type { WikiRepositoryClient } from "../../../wiki/WikiRepositoryClient";
import { canChangeThreadState, type CommentThread } from "./commentThreads";

export interface SettledThread {
  /** The reply that settles it. */
  readonly reply: WikiComment;
  /** The root comment, resolved, where the user wrote it and the service agreed. */
  readonly resolvedRoot?: WikiComment;
}

/**
 * Posts the reply, then resolves the thread when the current user wrote it -
 * Azure DevOps lets no one else. The reply is what settles a suggestion (see
 * `commentThreads.ts`), so where resolving is not allowed or is refused the
 * reply alone stands, quietly. Rejects only if the reply itself failed.
 */
export async function settleThreadWithReply(
  client: WikiRepositoryClient,
  wikiId: string,
  pageId: number,
  thread: CommentThread,
  text: string,
  currentUserId: string | undefined
): Promise<SettledThread> {
  const reply = await client.addComment(wikiId, pageId, text, thread.root.id);
  if (!canChangeThreadState(thread, currentUserId)) {
    return { reply };
  }
  try {
    const updated = await client.setCommentState(wikiId, pageId, thread.root, "resolved");
    if (updated.state !== undefined && updated.state !== "resolved") {
      return { reply };
    }
    return { reply, resolvedRoot: { ...thread.root, ...updated, state: "resolved", text: thread.root.text } };
  } catch {
    // The reply stands; the thread already reads as settled.
    return { reply };
  }
}

/** A page's comment list with a settled thread's reply added and its root updated. */
export function applySettledThread(comments: readonly WikiComment[], settled: SettledThread): WikiComment[] {
  const resolved = settled.resolvedRoot;
  return [
    ...comments.map((comment) => (resolved && comment.id === resolved.id ? resolved : comment)),
    settled.reply,
  ];
}
