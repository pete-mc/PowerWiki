// A local copy of the wiki list and the last page tree, so a return visit can
// start from what it showed last time instead of waiting for the requests that
// fetch them again (stale-while-revalidate: the app always asks the service
// too, and what it answers replaces what was kept).
//
// Kept in localStorage under the host's `navigationCacheKey` (organisation and
// project). It holds names and paths only, never page content. Everything read
// back is validated field by field: storage is shared with other code and
// other versions of this one, and a bad entry must cost a cache miss, never a
// broken page.

import type { WikiPageSummary, WikiSummary } from "../../wiki/WikiPage";

const PREFIX = "powerwiki:navigation:v1:";
/** Older than this, an entry is not worth showing even while checking. */
export const NAVIGATION_CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/** A tree bigger than this is not kept: storage is small and shared. */
export const NAVIGATION_CACHE_MAX_PAGES = 2000;

export interface CachedPageTree {
  readonly pages: readonly WikiPageSummary[];
  /** Parent paths whose children are all in `pages`. */
  readonly loadedPaths: readonly string[];
}

interface Envelope<T> {
  readonly savedAt: number;
  readonly value: T;
}

function wikisKey(scope: string): string {
  return `${PREFIX}${scope}:wikis`;
}

function treeKey(scope: string, wikiId: string): string {
  return `${PREFIX}${scope}:tree:${wikiId}`;
}

function read(key: string, now: number): unknown {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) {
      return undefined;
    }
    const parsed = JSON.parse(raw) as Partial<Envelope<unknown>> | null;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      typeof parsed.savedAt !== "number" ||
      !Number.isFinite(parsed.savedAt) ||
      now - parsed.savedAt > NAVIGATION_CACHE_MAX_AGE_MS ||
      parsed.savedAt > now + 60_000
    ) {
      return undefined;
    }
    return parsed.value;
  } catch {
    return undefined;
  }
}

function write(key: string, value: unknown, now: number): void {
  try {
    window.localStorage.setItem(key, JSON.stringify({ savedAt: now, value } satisfies Envelope<unknown>));
  } catch {
    // Unavailable or full: the cache is an optimisation, so carry on without it.
  }
}

const isString = (value: unknown): value is string => typeof value === "string";
const isOptionalString = (value: unknown): boolean => value === undefined || typeof value === "string";

function toWikiSummary(value: unknown): WikiSummary | undefined {
  if (!value || typeof value !== "object") {
    return undefined;
  }
  const wiki = value as Record<string, unknown>;
  if (
    !isString(wiki.id) ||
    !wiki.id ||
    !isString(wiki.name) ||
    !isOptionalString(wiki.mappedPath) ||
    !isOptionalString(wiki.repositoryId) ||
    !isOptionalString(wiki.repositoryRemoteUrl) ||
    !isOptionalString(wiki.remoteUrl) ||
    !isOptionalString(wiki.version) ||
    (wiki.repositoryRemoteUrlDeferred !== undefined && typeof wiki.repositoryRemoteUrlDeferred !== "boolean")
  ) {
    return undefined;
  }
  // Rebuilt from the checked fields, so nothing else stored alongside them
  // reaches the app.
  return {
    id: wiki.id,
    name: wiki.name,
    ...(wiki.mappedPath !== undefined ? { mappedPath: wiki.mappedPath as string } : {}),
    ...(wiki.repositoryId !== undefined ? { repositoryId: wiki.repositoryId as string } : {}),
    ...(wiki.repositoryRemoteUrl !== undefined ? { repositoryRemoteUrl: wiki.repositoryRemoteUrl as string } : {}),
    ...(wiki.repositoryRemoteUrlDeferred !== undefined
      ? { repositoryRemoteUrlDeferred: wiki.repositoryRemoteUrlDeferred as boolean }
      : {}),
    ...(wiki.remoteUrl !== undefined ? { remoteUrl: wiki.remoteUrl as string } : {}),
    ...(wiki.version !== undefined ? { version: wiki.version as string } : {}),
  };
}

function toPageSummary(value: unknown): WikiPageSummary | undefined {
  if (!value || typeof value !== "object") {
    return undefined;
  }
  const page = value as Record<string, unknown>;
  if (
    typeof page.id !== "number" ||
    !Number.isFinite(page.id) ||
    typeof page.isParentPage !== "boolean" ||
    typeof page.order !== "number" ||
    !Number.isFinite(page.order) ||
    !isString(page.path) ||
    !page.path.startsWith("/")
  ) {
    return undefined;
  }
  return { id: page.id, isParentPage: page.isParentPage, order: page.order, path: page.path };
}

/** The wiki list kept from the last visit, or undefined when there is none worth using. */
export function readCachedWikis(scope: string, now = Date.now()): WikiSummary[] | undefined {
  const value = read(wikisKey(scope), now);
  if (!Array.isArray(value) || value.length === 0) {
    return undefined;
  }
  const wikis = value.map(toWikiSummary);
  // One bad entry means the whole list cannot be trusted to be the list.
  return wikis.every((wiki): wiki is WikiSummary => wiki !== undefined) ? wikis : undefined;
}

export function writeCachedWikis(scope: string, wikis: readonly WikiSummary[], now = Date.now()): void {
  write(wikisKey(scope), wikis, now);
}

/** The page tree kept from the last visit to this wiki, or undefined. */
export function readCachedPageTree(scope: string, wikiId: string, now = Date.now()): CachedPageTree | undefined {
  const value = read(treeKey(scope, wikiId), now) as Partial<CachedPageTree> | undefined;
  if (!value || typeof value !== "object" || !Array.isArray(value.pages) || !Array.isArray(value.loadedPaths)) {
    return undefined;
  }
  if (value.pages.length > NAVIGATION_CACHE_MAX_PAGES) {
    return undefined;
  }
  const pages = value.pages.map(toPageSummary);
  if (!pages.every((page): page is WikiPageSummary => page !== undefined)) {
    return undefined;
  }
  const loadedPaths = value.loadedPaths.filter((path): path is string => isString(path) && path.startsWith("/"));
  if (!loadedPaths.includes("/")) {
    return undefined;
  }
  return { pages, loadedPaths };
}

export function writeCachedPageTree(
  scope: string,
  wikiId: string,
  tree: { readonly pages: readonly WikiPageSummary[]; readonly loadedPaths: Iterable<string> },
  now = Date.now()
): void {
  if (tree.pages.length > NAVIGATION_CACHE_MAX_PAGES) {
    return;
  }
  const pages = tree.pages.map(({ id, isParentPage, order, path }) => ({ id, isParentPage, order, path }));
  write(treeKey(scope, wikiId), { pages, loadedPaths: Array.from(tree.loadedPaths) }, now);
}

/** The top-level pages of a cached tree, which is what the home page is chosen from. */
export function cachedRootPages(tree: CachedPageTree): WikiPageSummary[] {
  return tree.pages.filter((page) => page.path.lastIndexOf("/") === 0);
}

/** Whether two wiki lists say the same thing, so an unchanged answer changes nothing on screen. */
export function sameWikis(a: readonly WikiSummary[], b: readonly WikiSummary[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  return a.every((wiki, index) => JSON.stringify(toWikiSummary(wiki)) === JSON.stringify(toWikiSummary(b[index])));
}
