import { useCallback, useEffect, useRef, useState } from "react";

import type { UserDataStore } from "../../host/WikiHost";
import {
  EMPTY_BOOKMARKS,
  isFavourite as bookmarksInclude,
  parseBookmarks,
  pruneBookmarks,
  recordVisit as addVisit,
  removeBookmarks,
  renameBookmarks,
  sameBookmarks,
  toggleFavourite as flipFavourite,
  type PageBookmarks
} from "./pageBookmarks";

export interface PageBookmarksApi {
  /** False where the host keeps no per-person data: the lists are not offered. */
  readonly available: boolean;
  readonly bookmarks: PageBookmarks;
  isFavourite(pagePath: string): boolean;
  recordVisit(pagePath: string): void;
  toggleFavourite(pagePath: string): void;
  rename(fromPath: string, toPath: string): void;
  remove(pagePath: string): void;
  prune(existingPaths: ReadonlySet<string>): void;
}

/**
 * How long a change waits before it is written. Opening a page records a visit,
 * and the write should not compete with loading that page; a burst of changes
 * (a few pages in quick succession) becomes one write.
 */
export const BOOKMARKS_WRITE_DELAY_MS = 1500;

type Change = (bookmarks: PageBookmarks) => PageBookmarks;

interface Writer {
  timer?: ReturnType<typeof setTimeout>;
  /** The latest lists not yet handed to the store. */
  waiting?: { readonly store: UserDataStore; readonly key: string; readonly bookmarks: PageBookmarks };
  /** Writes in flight, one at a time, so two cannot land in the wrong order. */
  chain: Promise<void>;
}

/**
 * Recent pages and Favourites for one wiki, read from and written to the
 * host's per-person store (`WikiHost.userData`).
 *
 * Changes made before the stored copy has arrived (the first page view, for
 * one) are queued and applied on top of it, so loading never wipes a visit. A
 * store that cannot be read is never written either - writing then would
 * replace what is there with this session's lists - but the lists still work
 * until the page is closed.
 */
export function usePageBookmarks(store: UserDataStore | undefined, wikiId: string | undefined): PageBookmarksApi {
  const [state, setState] = useState<{ readonly key?: string; readonly bookmarks: PageBookmarks }>({
    bookmarks: EMPTY_BOOKMARKS
  });
  const key = wikiId ? bookmarksKey(wikiId) : undefined;
  // Set once the stored lists for this key have arrived (or failed to).
  const loadedKey = useRef<string | undefined>(undefined);
  const writable = useRef(false);
  const pending = useRef<Change[]>([]);
  // The lists as of the last change, so a change is worked out and saved once,
  // outside React's state updaters (which may run twice).
  const latest = useRef<PageBookmarks>(EMPTY_BOOKMARKS);
  const writer = useRef<Writer>({ chain: Promise.resolve() });

  useEffect(() => {
    loadedKey.current = undefined;
    writable.current = false;
    pending.current = [];
    latest.current = EMPTY_BOOKMARKS;
    setState({ bookmarks: EMPTY_BOOKMARKS, key });
    if (!store || !key) {
      return;
    }
    let cancelled = false;
    const finish = (stored: PageBookmarks, canWrite: boolean) => {
      if (cancelled) {
        return;
      }
      const queued = pending.current;
      pending.current = [];
      loadedKey.current = key;
      writable.current = canWrite;
      const bookmarks = queued.reduce((value, change) => change(value), stored);
      latest.current = bookmarks;
      setState({ bookmarks, key });
      if (canWrite && !sameBookmarks(bookmarks, stored)) {
        scheduleWrite(writer.current, store, key, bookmarks);
      }
    };
    store.read(key).then(
      (value) => finish(parseBookmarks(value), true),
      (error: unknown) => {
        console.warn("PowerWiki: could not read Recent and Favourites; changes will not be saved.", error);
        finish(EMPTY_BOOKMARKS, false);
      }
    );
    return () => {
      cancelled = true;
      // Leaving this wiki (or the page): what is waiting is written now.
      flushWrite(writer.current);
    };
  }, [key, store]);

  // A phone puts a backgrounded tab to sleep, or closes it, without warning:
  // write what is waiting as soon as the page is hidden.
  useEffect(() => {
    const flush = () => flushWrite(writer.current);
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        flush();
      }
    };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, []);

  const apply = useCallback(
    (change: Change) => {
      if (!store || !key) {
        return;
      }
      const loaded = loadedKey.current === key;
      // Before the stored lists arrive every change is kept, a no-op included:
      // pruning nothing from the empty lists is pruning something from the
      // stored ones.
      if (!loaded) {
        pending.current.push(change);
      }
      const next = change(latest.current);
      if (sameBookmarks(next, latest.current)) {
        return;
      }
      latest.current = next;
      setState({ bookmarks: next, key });
      if (loaded && writable.current) {
        scheduleWrite(writer.current, store, key, next);
      }
    },
    [key, store]
  );

  const bookmarks = state.key === key ? state.bookmarks : EMPTY_BOOKMARKS;
  return {
    available: Boolean(store && key),
    bookmarks,
    isFavourite: (pagePath) => bookmarksInclude(bookmarks, pagePath),
    prune: useCallback((existing: ReadonlySet<string>) => apply((value) => pruneBookmarks(value, existing)), [apply]),
    recordVisit: useCallback((pagePath: string) => apply((value) => addVisit(value, pagePath)), [apply]),
    remove: useCallback((pagePath: string) => apply((value) => removeBookmarks(value, pagePath)), [apply]),
    rename: useCallback(
      (fromPath: string, toPath: string) => apply((value) => renameBookmarks(value, fromPath, toPath)),
      [apply]
    ),
    toggleFavourite: useCallback((pagePath: string) => apply((value) => flipFavourite(value, pagePath)), [apply])
  };
}

/**
 * One document per wiki. A hub wiki id is a GUID and is used as it is; a VS
 * Code wiki id is a folder path, so it is hashed into the same short shape.
 */
export function bookmarksKey(wikiId: string): string {
  return `bookmarks-${/^[A-Za-z0-9-]{1,64}$/.test(wikiId) ? wikiId : fnv1a(wikiId)}`;
}

function fnv1a(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

function scheduleWrite(writer: Writer, store: UserDataStore, key: string, bookmarks: PageBookmarks): void {
  if (writer.waiting && writer.waiting.key !== key) {
    flushWrite(writer);
  }
  writer.waiting = { bookmarks, key, store };
  if (writer.timer !== undefined) {
    clearTimeout(writer.timer);
  }
  writer.timer = setTimeout(() => flushWrite(writer), BOOKMARKS_WRITE_DELAY_MS);
}

function flushWrite(writer: Writer): void {
  if (writer.timer !== undefined) {
    clearTimeout(writer.timer);
    writer.timer = undefined;
  }
  const waiting = writer.waiting;
  writer.waiting = undefined;
  if (!waiting) {
    return;
  }
  const value = { favourites: waiting.bookmarks.favourites, recent: waiting.bookmarks.recent, version: 1 };
  writer.chain = writer.chain
    .then(() => waiting.store.write(waiting.key, value))
    .catch((error: unknown) => {
      console.warn("PowerWiki: could not save Recent and Favourites.", error);
    });
}
