// Like and heart on a comment (AB#1981): what a tap changes, worked out before
// the service answers so the count moves at once, and corrected by its answer.
//
// Pure, pinned by `commentReactions.test.ts`.

import type {
  WikiComment,
  WikiCommentReaction,
  WikiCommentReactionType,
} from "../../../wiki/WikiComment";

/** The reaction a comment shows for a kind: none is a count of 0, not mine. */
export function reactionOf(comment: WikiComment, type: WikiCommentReactionType): WikiCommentReaction {
  return comment.reactions?.[type] ?? { count: 0, mine: false };
}

/**
 * What a tap on a reaction asks for: add it when it is not the user's yet,
 * take it away when it is.
 */
export function nextReactionState(comment: WikiComment, type: WikiCommentReactionType): boolean {
  return !reactionOf(comment, type).mine;
}

/**
 * The comment with the user's reaction set to `engaged`. Without the service's
 * answer the count moves by one; with it, the answer's count stands.
 */
export function withReaction(
  comment: WikiComment,
  type: WikiCommentReactionType,
  engaged: boolean,
  answer?: WikiCommentReaction
): WikiComment {
  const current = reactionOf(comment, type);
  const next: WikiCommentReaction = answer
    ? { count: Math.max(0, answer.count), mine: answer.mine }
    : current.mine === engaged
      ? current
      : { count: Math.max(0, current.count + (engaged ? 1 : -1)), mine: engaged };
  return { ...comment, reactions: { ...comment.reactions, [type]: next } };
}
