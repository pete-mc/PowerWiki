// The requests behind the first page a wiki opens on, in the order that gets
// text on screen soonest (AB#1983).
//
// Each request costs a round trip (about 580 ms cold and 300 ms warm on a
// throttled phone connection, measured in docs/azure-devops-constraints.md),
// and they used to run one after another: the root page list, then the page,
// then one list per ancestor of the page. Only the home page fallback needs the
// root list first, so a page the route names is now asked for alongside it, and
// the ancestor lists - which feed only the tree - are asked for all at once.

import type { WikiPage, WikiPageSummary } from "../../wiki/WikiPage";

export interface PageLoadClient {
  getChildPages(wikiId: string, parentPath: string): Promise<WikiPageSummary[]>;
  getPage(wikiId: string, path: string): Promise<WikiPage>;
}

export interface InitialPageRequest {
  readonly wikiId: string;
  /**
   * The ways of reading the page the route names, most likely first (see
   * `pagePathCandidates`). Empty when the route names no page.
   */
  readonly requestedCandidates: readonly string[];
  /**
   * A page the host would rather open than the route's (the work item form's
   * first linked page). Settles alongside the root list; a page it names wins
   * over the route, with no fallback to the route if that page has gone.
   */
  readonly preferredPath?: Promise<string | undefined>;
  /**
   * Chooses the home page from the root list, or undefined where there is no
   * home page fallback (the work item form).
   */
  readonly chooseHome?: (rootPages: readonly WikiPageSummary[]) => string | undefined;
  /**
   * The root list kept from a previous visit. When nothing names a page, the
   * home page it points at is asked for straight away, and asked for again
   * only if the fresh list disagrees.
   */
  readonly cachedRootPages?: readonly WikiPageSummary[];
}

export interface InitialPageResult {
  readonly rootPages: WikiPageSummary[];
  readonly page?: WikiPage;
  /** The home page chosen from the fresh root list. */
  readonly homePath?: string;
  /** The route named a page and none of its readings exists. */
  readonly requestedPageMissing: boolean;
}

/** Tries each reading of a path in turn and returns the first page that exists. */
export async function loadFirstExistingPage(
  client: PageLoadClient,
  wikiId: string,
  candidates: readonly string[]
): Promise<WikiPage | undefined> {
  for (const candidate of candidates) {
    try {
      return await client.getPage(wikiId, candidate);
    } catch {
      // Try the next reading.
    }
  }
  return undefined;
}

export async function loadInitialPage(client: PageLoadClient, request: InitialPageRequest): Promise<InitialPageResult> {
  const { wikiId, requestedCandidates, chooseHome } = request;
  const rootRequest = client.getChildPages(wikiId, "/");
  // Without this a failure here would be unhandled while a page load is still
  // being awaited; it is rethrown below where the root list is awaited.
  rootRequest.catch(() => undefined);

  const preferredPath = request.preferredPath ? await request.preferredPath.catch(() => undefined) : undefined;
  const namedCandidates = preferredPath ? [preferredPath] : requestedCandidates;

  if (namedCandidates.length > 0) {
    const pageRequest = loadFirstExistingPage(client, wikiId, namedCandidates);
    const rootPages = await rootRequest;
    const page = await pageRequest;
    return {
      rootPages,
      page,
      homePath: chooseHome?.(rootPages),
      // A linked page that has gone is not the route's page being missing.
      requestedPageMissing: !page && !preferredPath,
    };
  }

  if (!chooseHome) {
    return { rootPages: await rootRequest, homePath: undefined, requestedPageMissing: false };
  }

  // Nothing names a page: the home page comes from the root list. A list kept
  // from the last visit says which page that probably is, so ask for it now
  // and check the guess when the fresh list arrives.
  const guessedHome = request.cachedRootPages ? chooseHome(request.cachedRootPages) : undefined;
  const guessedPage = guessedHome ? loadFirstExistingPage(client, wikiId, [guessedHome]) : undefined;
  const rootPages = await rootRequest;
  const homePath = chooseHome(rootPages);
  const page =
    homePath === undefined
      ? undefined
      : guessedPage && guessedHome === homePath
        ? (await guessedPage) ?? undefined
        : await loadFirstExistingPage(client, wikiId, [homePath]);
  return { rootPages, page, homePath, requestedPageMissing: false };
}

/** The ancestor paths of a page, nearest the root first ("/A/B/C" gives "/A", "/A/B"). */
export function ancestorPaths(path: string): string[] {
  const segments = path.split("/").filter(Boolean);
  const ancestors: string[] = [];
  for (let index = 1; index < segments.length; index += 1) {
    ancestors.push("/" + segments.slice(0, index).join("/"));
  }
  return ancestors;
}

/** Merges page lists, later entries replacing earlier ones with the same path. */
export function mergePageLists(...lists: ReadonlyArray<readonly WikiPageSummary[]>): WikiPageSummary[] {
  const byPath = new Map<string, WikiPageSummary>();
  for (const list of lists) {
    for (const page of list) {
      byPath.set(page.path, page);
    }
  }
  return Array.from(byPath.values());
}
