import { afterEach, describe, expect, it } from "vitest";

import type { WikiSummary } from "../../wiki/WikiPage";
import {
  NAVIGATION_CACHE_MAX_AGE_MS,
  NAVIGATION_CACHE_MAX_PAGES,
  cachedRootPages,
  readCachedPageTree,
  readCachedWikis,
  sameWikis,
  writeCachedPageTree,
  writeCachedWikis,
} from "./navigationCache";

const wiki: WikiSummary = {
  id: "w1",
  name: "Project.wiki",
  repositoryId: "r1",
  repositoryRemoteUrlDeferred: true,
  version: "wikiMaster",
};
const pages = [
  { id: 1, isParentPage: false, order: 0, path: "/Home" },
  { id: 2, isParentPage: true, order: 1, path: "/Guides" },
  { id: 3, isParentPage: false, order: 0, path: "/Guides/Alpha" },
];

afterEach(() => {
  window.localStorage.clear();
});

function storedKeys(): string[] {
  return Object.keys(window.localStorage);
}

describe("the wiki list", () => {
  it("reads back what was written, for the same organisation and project only", () => {
    writeCachedWikis("org/p1", [wiki]);

    expect(readCachedWikis("org/p1")).toEqual([wiki]);
    expect(readCachedWikis("org/p2")).toBeUndefined();
  });

  it("drops fields it does not know", () => {
    writeCachedWikis("org/p1", [{ ...wiki, extra: "<script>" } as WikiSummary]);

    expect(readCachedWikis("org/p1")).toEqual([wiki]);
  });

  it.each([
    ["not JSON", "{oops"],
    ["null", "null"],
    ["no timestamp", JSON.stringify({ value: [wiki] })],
    ["not a list", JSON.stringify({ savedAt: Date.now(), value: { id: "w1" } })],
    ["an empty list", JSON.stringify({ savedAt: Date.now(), value: [] })],
    ["a wiki without a name", JSON.stringify({ savedAt: Date.now(), value: [{ id: "w1" }] })],
    ["a number for an id", JSON.stringify({ savedAt: Date.now(), value: [{ id: 5, name: "x" }] })],
    ["a wrongly typed flag", JSON.stringify({ savedAt: Date.now(), value: [{ ...wiki, repositoryRemoteUrlDeferred: "yes" }] })],
  ])("ignores an entry that is %s", (_label, raw) => {
    writeCachedWikis("org/p1", [wiki]);
    const key = storedKeys()[0];
    window.localStorage.setItem(key, raw);

    expect(readCachedWikis("org/p1")).toBeUndefined();
  });

  it("ignores an entry older than a week, or from the future", () => {
    const now = Date.now();
    writeCachedWikis("org/p1", [wiki], now - NAVIGATION_CACHE_MAX_AGE_MS - 1);
    expect(readCachedWikis("org/p1", now)).toBeUndefined();

    writeCachedWikis("org/p1", [wiki], now + 10 * 60_000);
    expect(readCachedWikis("org/p1", now)).toBeUndefined();
  });

  it("carries on when storage refuses the write", () => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = () => {
      throw new DOMException("full", "QuotaExceededError");
    };
    try {
      expect(() => writeCachedWikis("org/p1", [wiki])).not.toThrow();
    } finally {
      Storage.prototype.setItem = original;
    }
  });

  it("tells an unchanged list from a changed one", () => {
    expect(sameWikis([wiki], [{ ...wiki }])).toBe(true);
    expect(sameWikis([wiki], [{ ...wiki, name: "Renamed.wiki" }])).toBe(false);
    expect(sameWikis([wiki], [])).toBe(false);
  });
});

describe("the page tree", () => {
  it("reads back a wiki's tree, keyed by wiki", () => {
    writeCachedPageTree("org/p1", "w1", { pages, loadedPaths: new Set(["/", "/Guides"]) });

    expect(readCachedPageTree("org/p1", "w1")).toEqual({ pages, loadedPaths: ["/", "/Guides"] });
    expect(readCachedPageTree("org/p1", "w2")).toBeUndefined();
  });

  it("gives the top-level pages for choosing the home page", () => {
    writeCachedPageTree("org/p1", "w1", { pages, loadedPaths: ["/", "/Guides"] });

    expect(cachedRootPages(readCachedPageTree("org/p1", "w1")!).map((page) => page.path)).toEqual(["/Home", "/Guides"]);
  });

  it("ignores a tree with a malformed page or no root", () => {
    writeCachedPageTree("org/p1", "w1", { pages, loadedPaths: ["/"] });
    const key = storedKeys()[0];
    const stored = JSON.parse(window.localStorage.getItem(key)!);

    window.localStorage.setItem(key, JSON.stringify({ ...stored, value: { ...stored.value, pages: [{ path: "/x" }] } }));
    expect(readCachedPageTree("org/p1", "w1")).toBeUndefined();

    window.localStorage.setItem(key, JSON.stringify({ ...stored, value: { ...stored.value, loadedPaths: ["/Guides"] } }));
    expect(readCachedPageTree("org/p1", "w1")).toBeUndefined();

    window.localStorage.setItem(
      key,
      JSON.stringify({ ...stored, value: { ...stored.value, pages: [{ ...pages[0], path: "javascript:alert(1)" }] } })
    );
    expect(readCachedPageTree("org/p1", "w1")).toBeUndefined();
  });

  it("does not keep a tree too big for shared storage", () => {
    const many = Array.from({ length: NAVIGATION_CACHE_MAX_PAGES + 1 }, (_, index) => ({
      id: index,
      isParentPage: false,
      order: index,
      path: `/P${index}`,
    }));
    writeCachedPageTree("org/p1", "w1", { pages: many, loadedPaths: ["/"] });

    expect(readCachedPageTree("org/p1", "w1")).toBeUndefined();
  });

  it("keeps paths and ordering only", () => {
    writeCachedPageTree("org/p1", "w1", {
      pages: [{ ...pages[0], content: "secret" } as (typeof pages)[number]],
      loadedPaths: ["/"],
    });

    expect(window.localStorage.getItem(storedKeys()[0])).not.toContain("secret");
  });
});
