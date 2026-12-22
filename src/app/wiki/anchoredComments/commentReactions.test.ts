import { describe, expect, it } from "vitest";

import type { WikiComment } from "../../../wiki/WikiComment";
import { nextReactionState, reactionOf, withReaction } from "./commentReactions";

const comment = (reactions?: WikiComment["reactions"]): WikiComment => ({ id: 1, text: "Hello", ...(reactions ? { reactions } : {}) });

describe("comment reactions", () => {
  it("reads a missing reaction as none", () => {
    expect(reactionOf(comment(), "like")).toEqual({ count: 0, mine: false });
  });

  it("adds the user's reaction when it is not theirs yet, and takes it away when it is", () => {
    expect(nextReactionState(comment(), "heart")).toBe(true);
    expect(nextReactionState(comment({ heart: { count: 3, mine: true } }), "heart")).toBe(false);
  });

  it("moves the count by one before the service answers, never below zero", () => {
    expect(withReaction(comment({ like: { count: 2, mine: false } }), "like", true).reactions).toEqual({
      like: { count: 3, mine: true },
    });
    expect(withReaction(comment({ like: { count: 0, mine: true } }), "like", false).reactions?.like).toEqual({
      count: 0,
      mine: false,
    });
    // Asking for what is already so changes nothing.
    expect(withReaction(comment({ like: { count: 2, mine: true } }), "like", true).reactions?.like).toEqual({
      count: 2,
      mine: true,
    });
  });

  it("takes the service's count when it answers, and leaves the other kind alone", () => {
    const updated = withReaction(comment({ heart: { count: 1, mine: false }, like: { count: 1, mine: false } }), "like", true, {
      count: 5,
      mine: true,
    });
    expect(updated.reactions).toEqual({ heart: { count: 1, mine: false }, like: { count: 5, mine: true } });
    expect(updated.text).toBe("Hello");
  });
});
