import { describe, expect, it, vi } from "vitest";

import type { WikiComment } from "../../../wiki/WikiComment";
import type { WikiRepositoryClient } from "../../../wiki/WikiRepositoryClient";
import {
  REVIEW_PAGE_LIMIT,
  isByUser,
  loadReviewQueue,
  mapWithConcurrency,
  orderReviewEntries,
  reviewCandidatePaths,
  reviewEntriesForPage,
  type ReviewEntry,
} from "./reviewQueue";

const ME = { displayName: "Sandbox User", id: "11111111-1111-1111-1111-111111111111" };
const THEM = "22222222-2222-2222-2222-222222222222";

const SUGGESTION_TEXT = [
  "**Suggested edit:** Tighten the intro",
  "",
  "```diff",
  "@@ -1,1 +1,1 @@",
  "-# Old",
  "+# New",
  "```",
  "",
  '[pw-suggestion]: # "eyJ2IjoxfQ"',
].join("\n");

let nextId = 1;
function comment(text: string, extra: Partial<WikiComment> = {}): WikiComment {
  return {
    authorId: THEM,
    authorName: "Someone Else",
    createdDate: "2026-12-01T10:00:00.000Z",
    id: nextId++,
    state: "active",
    text,
    ...extra,
  };
}

describe("reviewCandidatePaths", () => {
  it("takes Recent first, then Favourites, without duplicates", () => {
    expect(reviewCandidatePaths(["/B", "/A"], ["/A", "/C"])).toEqual(["/B", "/A", "/C"]);
  });

  it("never asks about more than the limit", () => {
    const recent = Array.from({ length: 12 }, (_, index) => `/Recent ${index}`);
    const favourites = Array.from({ length: 40 }, (_, index) => `/Favourite ${index}`);
    const paths = reviewCandidatePaths(recent, favourites);
    expect(paths).toHaveLength(REVIEW_PAGE_LIMIT);
    expect(paths[0]).toBe("/Recent 0");
    expect(paths[14]).toBe("/Favourite 2");
  });
});

describe("isByUser", () => {
  it("compares identity ids where both are known, ignoring case", () => {
    expect(isByUser(comment("x", { authorId: ME.id.toUpperCase() }), ME)).toBe(true);
    expect(isByUser(comment("x"), ME)).toBe(false);
  });

  it("falls back to the display name, and treats unknown as someone else's", () => {
    expect(isByUser(comment("x", { authorId: undefined, authorName: "Sandbox User" }), ME)).toBe(true);
    expect(isByUser(comment("x", { authorId: undefined, authorName: undefined }), ME)).toBe(false);
    expect(isByUser(comment("x"), {})).toBe(false);
  });
});

describe("reviewEntriesForPage (what counts as needing review)", () => {
  it("lists an active thread whose last comment is someone else's", () => {
    const root = comment("Is this still right?");
    const entries = reviewEntriesForPage("/P", 7, [root], ME);
    expect(entries.map((entry) => [entry.kind, entry.thread.root.id, entry.lastComment.id])).toEqual([
      ["unanswered", root.id, root.id],
    ]);
  });

  it("drops a thread the user answered last, but lists it again once someone replies", () => {
    const root = comment("Question");
    const mine = comment("Answer", { authorId: ME.id, parentId: root.id });
    expect(reviewEntriesForPage("/P", 7, [root, mine], ME)).toEqual([]);
    const theirs = comment("Follow-up", { parentId: root.id });
    expect(reviewEntriesForPage("/P", 7, [root, mine, theirs], ME).map((entry) => entry.lastComment.id)).toEqual([theirs.id]);
  });

  it("drops the user's own unanswered comment", () => {
    expect(reviewEntriesForPage("/P", 7, [comment("Note to self", { authorId: ME.id })], ME)).toEqual([]);
  });

  it("drops resolved and closed threads", () => {
    expect(
      reviewEntriesForPage("/P", 7, [comment("Done", { state: "resolved" }), comment("Gone", { state: "closed" })], ME)
    ).toEqual([]);
  });

  it("lists an open suggestion whoever wrote it, and drops one settled by a reply", () => {
    const theirs = comment(SUGGESTION_TEXT);
    const mine = comment(SUGGESTION_TEXT, { authorId: ME.id });
    const settled = comment(SUGGESTION_TEXT);
    const dismissed = comment("Dismissed: not now", { authorId: ME.id, parentId: settled.id });
    const entries = reviewEntriesForPage("/P", 7, [theirs, mine, settled, dismissed], ME);
    expect(entries.map((entry) => [entry.kind, entry.thread.root.id])).toEqual([
      ["suggestion", theirs.id],
      ["suggestion", mine.id],
    ]);
  });
});

describe("orderReviewEntries", () => {
  const entry = (id: number, date?: string): ReviewEntry => {
    const root = comment(`c${id}`, { createdDate: date, id });
    return { kind: "unanswered", lastComment: root, pageId: 1, pagePath: "/P", thread: { body: "", replies: [], resolved: false, root } };
  };

  it("puts the newest activity first and keeps the given order on a tie", () => {
    const ordered = orderReviewEntries([
      entry(1, "2026-12-01T00:00:00Z"),
      entry(2, "2026-12-03T00:00:00Z"),
      entry(3, "2026-12-01T00:00:00Z"),
      entry(4),
    ]);
    expect(ordered.map((item) => item.thread.root.id)).toEqual([2, 1, 3, 4]);
  });
});

describe("loadReviewQueue", () => {
  function fakeClient(pages: Record<string, { id?: number; comments?: WikiComment[]; failComments?: boolean }>) {
    let inFlight = 0;
    let peak = 0;
    const track = async <T,>(value: () => T): Promise<T> => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 1));
      inFlight -= 1;
      return value();
    };
    const client = {
      getPageMeta: vi.fn((_wikiId: string, path: string) =>
        track(() => {
          const page = pages[path];
          if (!page) {
            throw Object.assign(new Error("Page not found"), { status: 404 });
          }
          return { id: page.id };
        })
      ),
      listComments: vi.fn((_wikiId: string, pageId: number) =>
        track(() => {
          const page = Object.values(pages).find((candidate) => candidate.id === pageId)!;
          if (page.failComments) {
            throw new Error("Server error");
          }
          return page.comments ?? [];
        })
      ),
    } as unknown as WikiRepositoryClient & { getPageMeta: ReturnType<typeof vi.fn>; listComments: ReturnType<typeof vi.fn> };
    return { client, peak: () => peak };
  }

  it("skips a deleted page, names a page it could not read, and orders what it found", async () => {
    const older = comment("Older", { createdDate: "2026-11-01T00:00:00Z" });
    const newer = comment(SUGGESTION_TEXT, { createdDate: "2026-12-10T00:00:00Z" });
    const { client } = fakeClient({
      "/A": { comments: [older], id: 1 },
      "/B": { comments: [newer], id: 2 },
      "/Broken": { failComments: true, id: 3 },
    });
    const queue = await loadReviewQueue({ client, paths: ["/A", "/Deleted", "/B", "/Broken"], user: ME, wikiId: "w" });
    expect(queue.entries.map((entry) => [entry.pagePath, entry.kind])).toEqual([
      ["/B", "suggestion"],
      ["/A", "unanswered"],
    ]);
    expect(queue.missingPages).toEqual(["/Deleted"]);
    expect(queue.failedPages).toEqual(["/Broken"]);
    expect(queue.checkedPages).toBe(2);
  });

  it("asks about no more than the limit, a few at a time", async () => {
    const pages = Object.fromEntries(
      Array.from({ length: 30 }, (_, index) => [`/Page ${index}`, { comments: [], id: index + 1 }])
    );
    const { client, peak } = fakeClient(pages);
    const queue = await loadReviewQueue({ client, concurrency: 3, paths: Object.keys(pages), user: ME, wikiId: "w" });
    expect(queue.checkedPages).toBe(REVIEW_PAGE_LIMIT);
    expect((client.getPageMeta as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(REVIEW_PAGE_LIMIT);
    expect(peak()).toBeLessThanOrEqual(3);
    expect(peak()).toBeGreaterThan(1);
  });
});

describe("mapWithConcurrency", () => {
  it("keeps the input order and copes with nothing to do", async () => {
    await expect(mapWithConcurrency([3, 1, 2], 2, async (value) => value * 10)).resolves.toEqual([30, 10, 20]);
    await expect(mapWithConcurrency([], 4, async (value: number) => value)).resolves.toEqual([]);
  });
});
