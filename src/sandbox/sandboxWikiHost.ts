// The sandbox's WikiHost: an in-memory wiki, no Azure DevOps, no sign-in.
//
// This is the third implementation of the same interface the hub and VS Code
// use (see `src/host/WikiHost.ts`), which is what lets `npm run dev:sandbox`
// exercise the real UI rather than a mock of it.

import type { IHostNavigationService } from "azure-devops-extension-api";

import { HUB_ROUTE_PARAM, withHashAnchor } from "../app/wiki/wikiHeadingLink";
import { browserDialogs, downloadInBrowser } from "../host/browserDialogs";
import { withQueryRoute } from "../host/queryRoute";
import type {
  PullRequestProvider,
  WikiHost,
  WikiHostCapabilities,
  WikiHostContext,
  WikiHostNavigation,
  WorkItemProvider
} from "../host/WikiHost";
import type { WikiSummary } from "../wiki/WikiPage";
import type { WikiRepositoryClient } from "../wiki/WikiRepositoryClient";
import { searchWiki, type SearchTransport, type WikiSearchOutcome } from "../wiki/wikiSearch";
import { FakePullRequests, FakeWorkItems } from "./fakeBoards";
import { sandboxUserData } from "./sandboxUserData";

export interface SandboxHostOptions {
  /** `?fakeBoards=1`: answer query tables, tiles and pull requests from fixed fake data (fakeBoards.ts). */
  readonly fakeBoards?: boolean;
  readonly latencyMs?: number;
  /**
   * `?cache=1`: keep the wiki list and page tree between visits, as the hub
   * does (navigationCache.ts). Off by default, because the sandbox's wiki lives
   * in memory and starts again on every reload.
   */
  readonly navigationCache?: boolean;
  /**
   * `?hubNav=<ms>`: a host navigation service that answers this late and
   * reads the route the hub's way (`withQueryRoute`): from the hash, else from
   * `?route=`. The hub's service is the only place its route is, and on a slow
   * cold load it answered after seconds; without it the sandbox follows its own
   * hash at once and cannot show what that timing does.
   */
  readonly hubNavigationDelayMs?: number;
}

export class SandboxWikiHost implements WikiHost {
  public readonly dialogs = browserDialogs;
  public readonly userData = sandboxUserData;

  public readonly capabilities: WikiHostCapabilities;
  public readonly workItems?: WorkItemProvider;
  public readonly pullRequests?: PullRequestProvider;

  private static readonly baseCapabilities: WikiHostCapabilities = {
    comments: true,
    follow: false,
    // No work item or Git service unless `?fakeBoards=1` supplies fakes.
    workItems: false,
    pullRequests: false,
    mentions: false,
    pageTree: true,
    // Only the work item form lists linked pages instead of the tree.
    linkedPages: false,
    // Nothing to query links against: the sandbox has no work item store.
    linkedWorkItems: false,
    wikiSelector: true,
    search: true,
    // Links back into the sandbox itself, in the hub's form: the route in
    // `?route=` as well as the hash (see buildPageUrl below).
    permalinks: true,
    printToPdf: true,
    embeds: true,
    vsCodeHandoff: true
  };

  public readonly searchContent?: (searchText: string) => Promise<WikiSearchOutcome>;
  public readonly navigationCacheKey?: string;
  private navigation?: Promise<WikiHostNavigation>;

  public constructor(
    public readonly context: WikiHostContext,
    public readonly wikiClient: WikiRepositoryClient,
    searchTransport: SearchTransport,
    private readonly options: SandboxHostOptions = {}
  ) {
    const fakeBoards = options.fakeBoards === true;
    this.capabilities = { ...SandboxWikiHost.baseCapabilities, workItems: fakeBoards, pullRequests: fakeBoards };
    if (fakeBoards) {
      this.workItems = new FakeWorkItems(options.latencyMs ?? 120);
      this.pullRequests = new FakePullRequests(options.latencyMs ?? 120);
    }
    const { organizationName = "sandbox", projectName = "Sandbox" } = context;
    if (options.navigationCache) {
      this.navigationCacheKey = `${organizationName}/${projectName}`;
    }
    this.searchContent = (searchText: string) =>
      searchWiki({ organizationName, projectName, searchText }, searchTransport);
  }

  /** No host route service outside a hub (the app follows the URL hash), unless `?hubNav=` imitates one. */
  public getNavigation(): Promise<WikiHostNavigation | undefined> {
    const delay = this.options.hubNavigationDelayMs;
    if (delay === undefined) {
      return Promise.resolve(undefined);
    }
    this.navigation ??= new Promise((resolve) => setTimeout(resolve, delay)).then(() =>
      withQueryRoute(sandboxNavigationService())
    );
    return this.navigation;
  }

  /** Fixture images are ordinary same-origin URLs, so no fetch is needed. */
  public loadImageObjectUrl(url: string): Promise<string> {
    return Promise.resolve(url);
  }

  public loadImageDataUrl(url: string): Promise<string> {
    return Promise.resolve(url);
  }

  public openExternal(url: string): void {
    window.open(url, "_blank", "noopener,noreferrer");
  }

  public saveExportedFile(fileName: string, blob: Blob): Promise<void> {
    return downloadInBrowser(fileName, blob);
  }

  /**
   * A link to the page in this sandbox, shaped as the hub builds one: the
   * route in `?route=` (which survives sign-in there) and in the hash, which is
   * what the sandbox reads. Share and Copy link use it (AB#1981).
   */
  public buildPageUrl(pageHash: string, anchor?: string): string | undefined {
    const hash = anchor ? withHashAnchor(pageHash, anchor) : pageHash;
    const normalized = hash.startsWith("/") ? hash : `/${hash}`;
    const query = encodeURIComponent(normalized).replace(/%2F/g, "/");
    return `${window.location.origin}${window.location.pathname}?${HUB_ROUTE_PARAM}=${query}#${normalized}`;
  }

  public buildAttachmentUrl(_wiki: WikiSummary, wikiPath: string): string | undefined {
    return wikiPath;
  }
}

/**
 * The sandbox page's own address in the shape of Azure DevOps' host navigation
 * service, which reads and writes the top page's hash and query. Only what
 * `withQueryRoute` uses is real; the rest is not part of the imitation.
 */
function sandboxNavigationService(): IHostNavigationService {
  const service = {
    getHash: () => Promise.resolve(window.location.hash.replace(/^#/, "")),
    getQueryParams: () => Promise.resolve(Object.fromEntries(new URLSearchParams(window.location.search))),
    setHash: (hash: string) => {
      window.location.hash = hash;
    },
    setQueryParams: (parameters: Record<string, string>) => {
      const url = new URL(window.location.href);
      for (const [name, value] of Object.entries(parameters)) {
        url.searchParams.set(name, value);
      }
      window.history.replaceState(window.history.state, "", url);
    },
    onHashChanged: (callback: (hash: string) => void) => {
      window.addEventListener("hashchange", () => callback(window.location.hash.replace(/^#/, "")));
    },
    setDocumentTitle: (title: string) => {
      document.title = title;
    }
  };
  return service as unknown as IHostNavigationService;
}
