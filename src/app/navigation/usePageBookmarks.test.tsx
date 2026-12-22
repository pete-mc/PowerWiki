import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { UserDataStore } from "../../host/WikiHost";
import { BOOKMARKS_WRITE_DELAY_MS, bookmarksKey, usePageBookmarks, type PageBookmarksApi } from "./usePageBookmarks";

let container: HTMLDivElement | undefined;
let root: Root | undefined;
let api: PageBookmarksApi | undefined;

afterEach(() => {
  act(() => root?.unmount());
  vi.useRealTimers();
  container?.remove();
  root = undefined;
  container = undefined;
  api = undefined;
});

function Harness({ store, wikiId }: { readonly store?: UserDataStore; readonly wikiId?: string }) {
  api = usePageBookmarks(store, wikiId);
  return null;
}

function render(store: UserDataStore | undefined, wikiId: string | undefined) {
  if (!root) {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  }
  act(() => root?.render(<Harness store={store} wikiId={wikiId} />));
}

function deferredStore(initial: unknown) {
  let resolveRead: (value: unknown) => void = () => {};
  const store = {
    read: vi.fn(() => new Promise<unknown>((resolve) => (resolveRead = resolve))),
    write: vi.fn(() => Promise.resolve())
  };
  return { release: () => resolveRead(initial), store };
}

describe("usePageBookmarks", () => {
  it("keeps a visit made before the stored lists arrive, and saves the merge", async () => {
    vi.useFakeTimers();
    const { release, store } = deferredStore({ favourites: ["/Fav"], recent: ["/Old"] });
    render(store, "wiki-1");
    act(() => api?.recordVisit("/New"));
    expect(api?.bookmarks.recent).toEqual(["/New"]);
    expect(store.write).not.toHaveBeenCalled();

    await act(async () => {
      release();
      await Promise.resolve();
    });
    expect(api?.bookmarks).toEqual({ favourites: ["/Fav"], recent: ["/New", "/Old"] });
    expect(store.write).not.toHaveBeenCalled();
    await act(async () => {
      vi.advanceTimersByTime(BOOKMARKS_WRITE_DELAY_MS);
      await Promise.resolve();
    });
    expect(store.write).toHaveBeenCalledWith(bookmarksKey("wiki-1"), {
      favourites: ["/Fav"],
      recent: ["/New", "/Old"],
      version: 1
    });
  });

  it("writes a burst of changes once, after a pause, and nothing for a no-op", async () => {
    vi.useFakeTimers();
    const store = { read: vi.fn(() => Promise.resolve(undefined)), write: vi.fn(() => Promise.resolve()) };
    render(store, "wiki-1");
    await act(() => Promise.resolve());
    act(() => api?.toggleFavourite("/A"));
    act(() => api?.recordVisit("/A"));
    act(() => api?.recordVisit("/B"));
    act(() => api?.rename("/Nope", "/Other"));
    expect(api?.isFavourite("/A")).toBe(true);
    expect(store.write).not.toHaveBeenCalled();
    await act(async () => {
      vi.advanceTimersByTime(BOOKMARKS_WRITE_DELAY_MS);
      await Promise.resolve();
    });
    expect(store.write).toHaveBeenCalledTimes(1);
    expect(store.write).toHaveBeenCalledWith(bookmarksKey("wiki-1"), { favourites: ["/A"], recent: ["/B", "/A"], version: 1 });
  });

  it("writes what is waiting at once when the page is hidden", async () => {
    vi.useFakeTimers();
    const store = { read: vi.fn(() => Promise.resolve(undefined)), write: vi.fn(() => Promise.resolve()) };
    render(store, "wiki-1");
    await act(() => Promise.resolve());
    act(() => api?.recordVisit("/A"));
    await act(async () => {
      window.dispatchEvent(new Event("pagehide"));
      await Promise.resolve();
    });
    expect(store.write).toHaveBeenCalledTimes(1);
  });

  it("carries on with the lists, but never writes, when the store cannot be read", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const store = { read: vi.fn(() => Promise.reject(new Error("offline"))), write: vi.fn(() => Promise.resolve()) };
    render(store, "wiki-1");
    await act(() => Promise.resolve());
    act(() => api?.recordVisit("/A"));
    expect(api?.bookmarks.recent).toEqual(["/A"]);
    await act(async () => {
      vi.advanceTimersByTime(BOOKMARKS_WRITE_DELAY_MS * 2);
      await Promise.resolve();
    });
    expect(store.write).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("is unavailable without a store, and changes are ignored", () => {
    render(undefined, "wiki-1");
    act(() => api?.recordVisit("/A"));
    expect(api?.available).toBe(false);
    expect(api?.bookmarks.recent).toEqual([]);
  });

  it("keeps one document per wiki, hashing a folder path into a short key", () => {
    expect(bookmarksKey("0f1e2d3c-aaaa-bbbb-cccc-1234567890ab")).toBe("bookmarks-0f1e2d3c-aaaa-bbbb-cccc-1234567890ab");
    expect(bookmarksKey("C:\\wikis\\Product wiki")).toMatch(/^bookmarks-[0-9a-f]{8}$/);
    expect(bookmarksKey("/a b")).not.toBe(bookmarksKey("/a-b"));
  });
});
