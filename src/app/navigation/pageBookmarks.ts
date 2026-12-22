import { normalizePagePath } from "../../wiki/wikiPathEncoding";

/**
 * A person's Recent pages and Favourites in one wiki (AB#1979).
 *
 * Stored per user by the host (`WikiHost.userData`), one document per wiki, as
 * page paths only: a title is the path's last segment, and anything more would
 * go stale the moment someone renamed the page in the built-in wiki.
 *
 * Everything here is pure, so the rules - newest first, no duplicates, a cap,
 * a rename carrying its sub-pages along - are tested without a host.
 */
export interface PageBookmarks {
  /** Most recent first; never more than `RECENT_PAGES_LIMIT`. */
  readonly recent: readonly string[];
  /** In the order they were added. */
  readonly favourites: readonly string[];
}

export const RECENT_PAGES_LIMIT = 12;
/** A favourites list longer than this is someone's data gone wrong, not a choice. */
export const FAVOURITES_LIMIT = 100;

export const EMPTY_BOOKMARKS: PageBookmarks = { favourites: [], recent: [] };

/**
 * Reads a stored document defensively. It was written by an older or newer
 * build, or by hand, or not at all: anything that is not a list of page paths
 * is dropped rather than trusted, and never throws.
 */
export function parseBookmarks(value: unknown): PageBookmarks {
  if (!value || typeof value !== "object") {
    return EMPTY_BOOKMARKS;
  }
  const record = value as { readonly favourites?: unknown; readonly recent?: unknown };
  return {
    favourites: cleanPaths(record.favourites, FAVOURITES_LIMIT),
    recent: cleanPaths(record.recent, RECENT_PAGES_LIMIT)
  };
}

/** The page just opened goes to the front of Recent, once. */
export function recordVisit(bookmarks: PageBookmarks, pagePath: string): PageBookmarks {
  const path = normalizePagePath(pagePath);
  if (bookmarks.recent[0] === path) {
    return bookmarks;
  }
  return {
    ...bookmarks,
    recent: [path, ...bookmarks.recent.filter((entry) => entry !== path)].slice(0, RECENT_PAGES_LIMIT)
  };
}

export function isFavourite(bookmarks: PageBookmarks, pagePath: string): boolean {
  return bookmarks.favourites.includes(normalizePagePath(pagePath));
}

export function toggleFavourite(bookmarks: PageBookmarks, pagePath: string): PageBookmarks {
  const path = normalizePagePath(pagePath);
  if (bookmarks.favourites.includes(path)) {
    return { ...bookmarks, favourites: bookmarks.favourites.filter((entry) => entry !== path) };
  }
  return { ...bookmarks, favourites: [...bookmarks.favourites, path].slice(-FAVOURITES_LIMIT) };
}

/**
 * A page renamed or moved in PowerWiki: it and every page below it keep their
 * places under their new paths. A rename onto a path already listed merges the
 * two, keeping the earlier place.
 */
export function renameBookmarks(bookmarks: PageBookmarks, fromPath: string, toPath: string): PageBookmarks {
  const from = normalizePagePath(fromPath);
  const to = normalizePagePath(toPath);
  if (from === to) {
    return bookmarks;
  }
  const rename = (entry: string) =>
    entry === from ? to : entry.startsWith(`${from}/`) ? `${to}${entry.slice(from.length)}` : entry;
  return {
    favourites: dedupe(bookmarks.favourites.map(rename)),
    recent: dedupe(bookmarks.recent.map(rename))
  };
}

/** A page deleted in PowerWiki takes its sub-pages with it. */
export function removeBookmarks(bookmarks: PageBookmarks, pagePath: string): PageBookmarks {
  const path = normalizePagePath(pagePath);
  const keep = (entry: string) => entry !== path && !entry.startsWith(`${path}/`);
  return { favourites: bookmarks.favourites.filter(keep), recent: bookmarks.recent.filter(keep) };
}

/**
 * Drops pages that no longer exist - deleted or renamed elsewhere, in the
 * built-in wiki or another clone. Lazy on purpose: it runs once the whole page
 * list is in memory anyway, rather than checking each entry with a request.
 */
export function pruneBookmarks(bookmarks: PageBookmarks, existingPaths: ReadonlySet<string>): PageBookmarks {
  const keep = (entry: string) => existingPaths.has(entry);
  if (bookmarks.favourites.every(keep) && bookmarks.recent.every(keep)) {
    return bookmarks;
  }
  return { favourites: bookmarks.favourites.filter(keep), recent: bookmarks.recent.filter(keep) };
}

export function sameBookmarks(a: PageBookmarks, b: PageBookmarks): boolean {
  return sameList(a.recent, b.recent) && sameList(a.favourites, b.favourites);
}

function cleanPaths(value: unknown, limit: number): readonly string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const paths = value
    .filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0 && entry.length <= 1024)
    .map(normalizePagePath)
    .filter((entry) => entry !== "/");
  return dedupe(paths).slice(0, limit);
}

function dedupe(paths: readonly string[]): readonly string[] {
  return [...new Set(paths)];
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((entry, index) => entry === b[index]);
}
