import { describe, expect, it } from "vitest";

import {
  EMPTY_BOOKMARKS,
  isFavourite,
  parseBookmarks,
  pruneBookmarks,
  recordVisit,
  removeBookmarks,
  renameBookmarks,
  RECENT_PAGES_LIMIT,
  toggleFavourite
} from "./pageBookmarks";

describe("recent pages", () => {
  it("puts the page just opened first, once", () => {
    let bookmarks = recordVisit(EMPTY_BOOKMARKS, "/A");
    bookmarks = recordVisit(bookmarks, "/B");
    bookmarks = recordVisit(bookmarks, "/A/");
    expect(bookmarks.recent).toEqual(["/A", "/B"]);
  });

  it("returns the same object when the page is already first, so nothing is written", () => {
    const bookmarks = recordVisit(EMPTY_BOOKMARKS, "/A");
    expect(recordVisit(bookmarks, "A")).toBe(bookmarks);
  });

  it("keeps at most the limit, dropping the oldest", () => {
    let bookmarks = EMPTY_BOOKMARKS;
    for (let index = 0; index < RECENT_PAGES_LIMIT + 5; index += 1) {
      bookmarks = recordVisit(bookmarks, `/Page ${index}`);
    }
    expect(bookmarks.recent).toHaveLength(RECENT_PAGES_LIMIT);
    expect(bookmarks.recent[0]).toBe(`/Page ${RECENT_PAGES_LIMIT + 4}`);
    expect(bookmarks.recent).not.toContain("/Page 0");
  });
});

describe("favourites", () => {
  it("toggles on and off, by any spelling of the path", () => {
    const on = toggleFavourite(EMPTY_BOOKMARKS, "/Guides/Diagrams");
    expect(isFavourite(on, "Guides/Diagrams/")).toBe(true);
    const off = toggleFavourite(on, "Guides/Diagrams");
    expect(isFavourite(off, "/Guides/Diagrams")).toBe(false);
    expect(off.favourites).toEqual([]);
  });
});

describe("rename and delete", () => {
  it("carries a renamed page and its sub-pages to their new paths", () => {
    const bookmarks = {
      favourites: ["/Guides", "/Guides/Diagrams", "/Guidelines"],
      recent: ["/Guides/Diagrams/Flow", "/Home"]
    };
    const renamed = renameBookmarks(bookmarks, "/Guides", "/Handbook");
    expect(renamed.favourites).toEqual(["/Handbook", "/Handbook/Diagrams", "/Guidelines"]);
    expect(renamed.recent).toEqual(["/Handbook/Diagrams/Flow", "/Home"]);
  });

  it("merges a rename onto a path already listed, keeping the earlier place", () => {
    const renamed = renameBookmarks({ favourites: [], recent: ["/New", "/Old"] }, "/Old", "/New");
    expect(renamed.recent).toEqual(["/New"]);
  });

  it("removes a deleted page and everything under it, and nothing else", () => {
    const removed = removeBookmarks(
      { favourites: ["/A", "/A/B", "/AB"], recent: ["/A/B/C", "/Home"] },
      "/A"
    );
    expect(removed).toEqual({ favourites: ["/AB"], recent: ["/Home"] });
  });

  it("prunes pages that no longer exist, and is a no-op when all do", () => {
    const bookmarks = { favourites: ["/A", "/Gone"], recent: ["/A", "/B"] };
    expect(pruneBookmarks(bookmarks, new Set(["/A", "/Gone", "/B"]))).toBe(bookmarks);
    expect(pruneBookmarks(bookmarks, new Set(["/A"]))).toEqual({ favourites: ["/A"], recent: ["/A"] });
  });
});

describe("stored data", () => {
  it.each([undefined, null, 42, "text", [], { recent: "x", favourites: { a: 1 } }])(
    "reads %j as empty rather than throwing",
    (value) => {
      expect(parseBookmarks(value)).toEqual(EMPTY_BOOKMARKS);
    }
  );

  it("keeps the page paths and drops everything else", () => {
    const parsed = parseBookmarks({
      __etag: 3,
      id: "bookmarks",
      recent: ["/A", 7, "", "  ", "/", "A", null, "/B/"],
      favourites: ["/C", { path: "/D" }, "/C"]
    });
    expect(parsed).toEqual({ favourites: ["/C"], recent: ["/A", "/B"] });
  });

  it("caps a stored Recent list that is too long", () => {
    const recent = Array.from({ length: 40 }, (_, index) => `/P${index}`);
    expect(parseBookmarks({ recent }).recent).toHaveLength(RECENT_PAGES_LIMIT);
  });
});
