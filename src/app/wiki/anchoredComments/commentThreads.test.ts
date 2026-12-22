import { describe, expect, it } from "vitest";

import { composeAnchoredCommentText } from "../../../wiki/commentAnchor";
import { composeSuggestionText } from "../../../wiki/suggestedEdit";
import type { WikiComment } from "../../../wiki/WikiComment";
import { buildCommentThreads, groupCommentThreads, threadQuote } from "./commentThreads";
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
