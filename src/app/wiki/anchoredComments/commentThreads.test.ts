import { describe, expect, it } from "vitest";

import { composeAnchoredCommentText } from "../../../wiki/commentAnchor";
import { composeSuggestionText } from "../../../wiki/suggestedEdit";
import type { WikiComment } from "../../../wiki/WikiComment";
import {
  buildCommentThreads,
  canChangeThreadState,
  groupCommentThreads,
  isThreadClosed,
  suggestionOutcome,
  threadQuote,
} from "./commentThreads";
import type { AnchorResolution } from "./reanchor";

const anchored = (id: number, exact: string, extra: Partial<WikiComment> = {}): WikiComment => ({
  id,
  text: composeAnchoredCommentText({ v: 1, exact }, `About ${exact}`),
  ...extra,
});

const COMMENTS: WikiComment[] = [
  { id: 1, text: "Page-level comment" },
  anchored(2, "second passage"),
  anchored(3, "first passage"),
  { id: 4, parentId: 2, text: "A reply" },
  { id: 5, parentId: 4, text: "A reply to the reply" },
  anchored(6, "removed passage"),
  anchored(7, "done passage", { state: "resolved" }),
  { id: 8, text: 'Typed by hand\n\n[pw-anchor]: # "AAAA"' },
];

const RESOLUTIONS = new Map<number, AnchorResolution>([
  [2, { status: "anchored", start: 50, end: 64, method: "unique" }],
  [3, { status: "anchored", start: 10, end: 23, method: "unique" }],
  [6, { status: "detached" }],
]);

describe("buildCommentThreads", () => {
  const threads = buildCommentThreads(COMMENTS);

  it("folds replies, and replies to replies, under the top-level comment", () => {
    expect(threads.map((thread) => thread.root.id)).toEqual([1, 2, 3, 6, 7, 8]);
    const second = threads.find((thread) => thread.root.id === 2)!;
    expect(second.replies.map((reply) => reply.comment.id)).toEqual([4, 5]);
  });

  it("reads the anchor and shows the body without the quote or the anchor line", () => {
    const first = threads.find((thread) => thread.root.id === 3)!;
    expect(first.anchor?.exact).toBe("first passage");
    expect(first.body).toBe("About first passage");
    expect(threadQuote(first)).toBe("first passage");
  });

  it("strips an undecodable anchor line from a page-level comment's body", () => {
    const typed = threads.find((thread) => thread.root.id === 8)!;
    expect(typed.anchor).toBeUndefined();
    expect(typed.body).toBe("Typed by hand");
  });

  it("treats a reply whose parent is missing as its own thread", () => {
    const orphan = buildCommentThreads([{ id: 9, parentId: 99, text: "Orphan" }]);
    expect(orphan.map((thread) => thread.root.id)).toEqual([9]);
  });
});

describe("groupCommentThreads", () => {
  const groups = groupCommentThreads(buildCommentThreads(COMMENTS), RESOLUTIONS);

  it("orders anchored threads by where their passage is on the page", () => {
    expect(groups.anchored.map((thread) => thread.root.id)).toEqual([3, 2]);
  });

  it("keeps page-level comments as they were", () => {
    expect(groups.page.map((thread) => thread.root.id)).toEqual([1, 8]);
  });

  it("lists a thread whose passage is gone as detached", () => {
    expect(groups.detached.map((thread) => thread.root.id)).toEqual([6]);
  });

  it("collects resolved threads apart, whatever their anchor", () => {
    expect(groups.resolved.map((thread) => thread.root.id)).toEqual([7]);
  });

  it("counts an anchored thread with no resolution yet as detached rather than losing it", () => {
    const pending = groupCommentThreads(buildCommentThreads([anchored(1, "x")]), new Map());
    expect(pending.detached).toHaveLength(1);
  });
});

describe("suggestion threads", () => {
  it("carry the parsed suggestion and hide its metadata line from the body", () => {
    const text = composeSuggestionText({
      summary: "Tighten the wording",
      base: "One.\n\nTwo words here.\n",
      proposed: "One.\n\nTwo words.\n",
      anchor: { v: 1, exact: "Two words here." },
    });
    const [thread] = buildCommentThreads([{ id: 9, text }]);
    expect(thread.suggestion?.summary).toBe("Tighten the wording");
    expect(thread.anchor?.exact).toBe("Two words here.");
    expect(thread.body).not.toContain("pw-suggestion");
    expect(thread.body).not.toContain("pw-anchor");
  });

  it("are absent on ordinary comments", () => {
    expect(buildCommentThreads([{ id: 1, text: "Hello" }])[0].suggestion).toBeUndefined();
  });
});

describe("who may resolve, and suggestions settled by a reply", () => {
  const suggestionText = composeSuggestionText({ base: "a\n", proposed: "b\n", summary: "Swap" });

  it("offers Resolve only to the root comment's author, when both are known", () => {
    const [mine, theirs, unknown] = buildCommentThreads([
      { id: 1, text: "Mine", authorId: "AAA-1" },
      { id: 2, text: "Theirs", authorId: "bbb-2" },
      { id: 3, text: "No author reported" },
    ]);

    expect(canChangeThreadState(mine, "aaa-1")).toBe(true);
    expect(canChangeThreadState(theirs, "aaa-1")).toBe(false);
    expect(canChangeThreadState(unknown, "aaa-1")).toBe(true);
    // A host that cannot say who the user is: the service decides, as before.
    expect(canChangeThreadState(theirs, undefined)).toBe(true);
  });

  it("matches only the exact replies PowerWiki posts", () => {
    expect(suggestionOutcome("Applied")).toBe("applied");
    expect(suggestionOutcome(" Applied \n")).toBe("applied");
    expect(suggestionOutcome("Dismissed")).toBe("dismissed");
    expect(suggestionOutcome("Dismissed: Out of scope")).toBe("dismissed");
    expect(suggestionOutcome("Applied, thanks")).toBeUndefined();
    expect(suggestionOutcome("Dismissed:")).toBeUndefined();
    expect(suggestionOutcome("applied")).toBeUndefined();
    expect(suggestionOutcome("Not dismissed")).toBeUndefined();
  });

  it("treats a suggestion answered Applied or Dismissed by anyone as settled, though still active", () => {
    const threads = buildCommentThreads([
      { id: 1, text: suggestionText, authorId: "author", state: "active" },
      { id: 2, parentId: 1, text: "Applied", authorId: "editor" },
      { id: 3, text: suggestionText, authorId: "author", state: "active" },
      { id: 4, parentId: 3, text: "Dismissed: Not now", authorId: "editor" },
      { id: 5, text: suggestionText, authorId: "author", state: "active" },
      { id: 6, parentId: 5, text: "Looks good", authorId: "editor" },
      { id: 7, text: "An ordinary comment" },
      { id: 8, parentId: 7, text: "Applied" },
    ]);
    const byId = new Map(threads.map((thread) => [thread.root.id, thread]));

    expect(byId.get(1)!.settled).toBe("applied");
    expect(byId.get(1)!.resolved).toBe(false);
    expect(byId.get(3)!.settled).toBe("dismissed");
    expect(byId.get(5)!.settled).toBeUndefined();
    // Only suggestions settle: "Applied" on an ordinary comment is just a reply.
    expect(byId.get(7)!.settled).toBeUndefined();

    const groups = groupCommentThreads(threads, new Map());
    expect(groups.resolved.map((thread) => thread.root.id)).toEqual([1, 3]);
    expect(groups.page.map((thread) => thread.root.id)).toEqual([5, 7]);
    expect(isThreadClosed(byId.get(1)!)).toBe(true);
  });
});
