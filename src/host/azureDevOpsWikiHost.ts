// The Azure DevOps hub implementation of WikiHost.
//
// Everything that needs the extension SDK lives here (plus the clients it
// composes), so that no UI module has to import it. See `WikiHost.ts` for why
// that boundary matters.

import * as SDK from "azure-devops-extension-sdk";
import type { IHostNavigationService, IHostPageLayoutService } from "azure-devops-extension-api";
import {
  WorkItemTrackingServiceIds,
  type IWorkItemFormNavigationService
} from "azure-devops-extension-api/WorkItemTracking";

import { resolveWithinTimeout } from "../app/wiki/hostServiceTimeout";
import { azureDevOpsUserData } from "./azureDevOpsUserData";
import { browserDialogs, downloadInBrowser } from "./browserDialogs";
import { buildHubPageUrl, HUB_ROUTE_PARAM } from "../app/wiki/wikiHeadingLink";
import { AzureDevOpsIdentityClient } from "../identity/AzureDevOpsIdentityClient";
import type { QueryTableResult } from "../rendering/MarkdownPreview";
import type { QueryChartData } from "../rendering/queryChart";
import type { QueryTreeData } from "../rendering/queryTree";
import type { QueryCountData } from "../rendering/queryTile";
import { AzureDevOpsPullRequestClient } from "../pullRequests/AzureDevOpsPullRequestClient";
import type { WorkItemTreeData } from "../rendering/workItemTree";
import { AzureDevOpsWorkItemClient } from "../workItems/AzureDevOpsWorkItemClient";
import { fetchAttachmentDataUrl, fetchAttachmentObjectUrl } from "../wiki/attachmentImage";
import { AzureDevOpsWikiRepositoryClient } from "../wiki/AzureDevOpsWikiRepositoryClient";
import { buildGitItemUrl } from "../wiki/gitItemUrl";
import { WikiFollowClient } from "../wiki/followClient";
import { searchServerWiki, searchWiki, type WikiSearchOutcome } from "../wiki/wikiSearch";
import { azureDevOpsServerWikiSearchTransport, azureDevOpsWikiSearchTransport } from "../wiki/wikiSearchTransport";
import type { WikiSummary } from "../wiki/WikiPage";
import type { WikiRepositoryClient } from "../wiki/WikiRepositoryClient";
import type {
  FollowProvider,
  FullScreenProvider,
  IdentityProvider,
  LinkedPagesProvider,
  PullRequestProvider,
  WikiHost,
  WikiHostCapabilities,
  WikiHostContext,
  WikiHostNavigation,
  WorkItemProvider
} from "./WikiHost";
import { WorkItemFormLinkedPages } from "./workItemFormLinkedPages";
import { buildWikiArtifactUrl } from "./workItemWikiLinks";

/**
 * Which Azure DevOps surface this host is serving. The hub is the full wiki
 * experience; the work item form is the same UI narrowed to one item's linked
 * pages.
 */
export type AzureDevOpsSurface = "hub" | "workItem";

const HOST_NAVIGATION_SERVICE_ID = "ms.vss-features.host-navigation-service";
const HOST_PAGE_LAYOUT_SERVICE_ID = "ms.vss-features.host-page-layout-service";

// A real host answers in milliseconds; this only has to be short enough that a
// stalled host degrades to hash-based navigation rather than hanging.
const HOST_NAVIGATION_TIMEOUT_MS = 3000;

// How long the hub waits for the navigation service before loading without it.
// Longer than HOST_NAVIGATION_TIMEOUT_MS because the route is in that service:
// a cold load on a slow connection or a busy machine took more than three
// seconds to deliver it, and giving up then opened the home page instead of the
// page the link was for (the iframe's own hash never holds the route). The app
// shows "Loading wiki" meanwhile, and a healthy host answers long before this.
const HOST_NAVIGATION_WAIT_MS = 20000;

export async function createAzureDevOpsWikiHost(surface: AzureDevOpsSurface = "hub"): Promise<WikiHost> {
  await SDK.init({ loaded: false });
  await SDK.ready();

  const webContext = SDK.getWebContext();
  const host = SDK.getHost();
  const user = SDK.getUser();

  let contributionId: string | undefined;
  try {
    contributionId = SDK.getContributionId();
  } catch {
    // Older host or unusual load context — shareable heading links simply fall
    // back to the default in-page anchor.
    contributionId = undefined;
  }

  SDK.notifyLoadSucceeded();

  const wikiHost = new AzureDevOpsWikiHost(
    {
      organizationIsHosted: host.isHosted,
      organizationName: host.name,
      collectionUri: collectionUriFromAssetUrl(window.location.href, host.name, document.referrer),
      projectName: webContext.project?.name,
      projectId: webContext.project?.id,
      userDisplayName: user.displayName,
      userId: user.id,
      contributionId
    },
    surface
  );
  wikiHost.startLoading();
  return wikiHost;
}

/**
 * Extension assets can be served at the site root (`/_apis/public/...`), while
 * the embedding hub page carries the collection path. Prefer that referrer;
 * otherwise use an asset path that already contains `/_apis/`. Keep a virtual
 * directory (for example `/tfs/Collection/`) instead of assuming a root site.
 */
export function collectionUriFromAssetUrl(assetUrl: string, collectionName: string, referrerUrl = ""): string | undefined {
  const url = new URL(assetUrl);
  const apiIndex = url.pathname.toLowerCase().indexOf("/_apis/");
  const assetCollectionPath = apiIndex >= 0 ? url.pathname.slice(0, apiIndex + 1) : "/";
  const referrer = referrerUrl ? new URL(referrerUrl) : undefined;
  const collectionSuffix = `/${collectionName.toLowerCase()}/`;
  const referrerPath = referrer?.pathname ?? "";
  const collectionIndex = referrerPath.toLowerCase().indexOf(collectionSuffix);
  const referrerCollectionPath =
    collectionIndex >= 0 ? referrerPath.slice(0, collectionIndex + collectionSuffix.length) : undefined;
  // A root-served asset does not tell us whether Server is mounted below a
  // virtual directory (for example, /tfs). If the embedding page's path is
  // unavailable too, guessing /{collectionName}/ produces a share link that
  // can be wrong. Omit the absolute link and retain the in-page heading anchor.
  const collectionPath = referrerCollectionPath ?? (assetCollectionPath !== "/" ? assetCollectionPath : undefined);
  if (!collectionPath) {
    return undefined;
  }
  return new URL(collectionPath, url.origin).toString();
}

/**
 * Azure DevOps project URL for an in-host work item or query. Services uses
 * its well-known dev.azure.com base; Server must retain the collection URI,
 * including an optional virtual directory such as /tfs/.
 */
export function buildAzureDevOpsHubUrl(
  context: Pick<WikiHostContext, "organizationIsHosted" | "organizationName" | "collectionUri" | "projectName">,
  suffix: string
): string | undefined {
  const { organizationIsHosted, organizationName, collectionUri, projectName } = context;
  if (!projectName) {
    return undefined;
  }

  const base =
    organizationIsHosted === true && organizationName
      ? `https://dev.azure.com/${encodeURIComponent(organizationName)}`
      : collectionUri?.replace(/\/$/, "");
  if (!base) {
    return undefined;
  }

  return `${base}/${encodeURIComponent(projectName)}/${suffix}`;
}

/** Exported for tests; construct through `createAzureDevOpsWikiHost` in real code. */
export class AzureDevOpsWikiHost implements WikiHost {
  public readonly capabilities: WikiHostCapabilities;
  public readonly context: WikiHostContext;
  public readonly dialogs = browserDialogs;
  public readonly userData = azureDevOpsUserData;
  public readonly follow: FollowProvider;
  public readonly identity: IdentityProvider;
  public readonly wikiClient: WikiRepositoryClient;
  public readonly workItems?: WorkItemProvider;
  public readonly pullRequests?: PullRequestProvider;
  public readonly linkedPages?: LinkedPagesProvider;
  public readonly fullScreen?: FullScreenProvider;
  public readonly searchContent?: (searchText: string) => Promise<WikiSearchOutcome>;
  public readonly contentSearchUnavailableReason?: string;
  public readonly navigationCacheKey?: string;
  private readonly onWorkItem: boolean;
  private readonly repositoryClient: AzureDevOpsWikiRepositoryClient;
  // URLs become eligible for an authenticated fetch only when this host builds
  // them from the active wiki's repository metadata. This is deliberately a
  // capability set rather than a scheme/origin allowlist: author Markdown must
  // never get to select where the reader's bearer token is sent.
  private readonly trustedAttachmentUrls = new Set<string>();
  // Asked for once and kept, so a second getNavigation() after a timeout picks
  // up a service that arrives late rather than starting another request (and
  // another hash poll).
  private navigation?: Promise<WikiHostNavigation>;

  public constructor(hostContext: WikiHostContext, surface: AzureDevOpsSurface = "hub") {
    // The project's web URL resolves a relative dashboard link (dashboardLink.ts).
    const context: WikiHostContext = {
      ...hostContext,
      projectUrl: hostContext.projectUrl ?? buildAzureDevOpsHubUrl(hostContext, "")
    };
    this.context = context;
    const onWorkItem = surface === "workItem";
    this.onWorkItem = onWorkItem;
    this.capabilities = {
      comments: true,
      follow: true,
      workItems: Boolean(context.projectName),
      // A read of the project's repositories under `vso.code`, which the
      // extension already holds for the wiki repository.
      pullRequests: Boolean(context.projectName),
      mentions: true,
      // On a work item the rail lists that item's linked pages instead of the
      // whole wiki: the tree is the wrong navigation when the wiki is being
      // read in the context of one work item, and there is far less room.
      pageTree: !onWorkItem,
      linkedPages: onWorkItem,
      // The wiki a page belongs to is a property of each link, so there is
      // nothing for a picker to choose between.
      wikiSelector: !onWorkItem,
      // Whether to offer the box, not whether full-text search works — an
      // organisation-less hub still matches page titles locally, and
      // `searchContent` is what reports that. On the work item form there is
      // nowhere to come back from a whole-wiki result, so it is off.
      search: !onWorkItem,
      // The mirror of `linkedPages`, and off for the same reason it is on: on a
      // work item form the work item is already on screen, so listing it as a
      // link back to itself says nothing. Needs the project GUID, which is half
      // of the artifact URI the query matches on.
      linkedWorkItems: !onWorkItem && Boolean(context.projectName && context.projectId),
      permalinks: true,
      printToPdf: true,
      // The extension iframe is an https page on the extension CDN and already
      // hosts a third-party frame (the draw.io editor on embed.diagrams.net),
      // so the embed frames load inside it with a normal Referer. Azure DevOps'
      // own CSP governs only its top page, not frames nested in ours.
      embeds: true,
      // Handing the wiki over to VS Code belongs to the full hub, not to a tab
      // inside a work item.
      vsCodeHandoff: !onWorkItem
    };

    // The hub always has a project; the type says otherwise only because the
    // SDK's web context does. Falling back to an empty name would produce
    // requests that 404, so fail loudly instead.
    if (!context.projectName) {
      throw new Error("PowerWiki needs an Azure DevOps project context.");
    }

    this.repositoryClient = new AzureDevOpsWikiRepositoryClient(context.projectName);
    this.wikiClient = this.repositoryClient;
    // Organisation and project: a project id is unique, but the same id under
    // another organisation is not the same wiki. Storage in the frame is
    // partitioned by the top-level site too, so Services and a Server never
    // share an entry.
    this.navigationCacheKey = `${context.organizationName ?? ""}/${context.projectId ?? context.projectName}`;
    this.follow = new WikiFollowClient();
    this.identity = new AzureDevOpsIdentityClient();
    this.workItems = new AzureDevOpsHostWorkItems(context);
    this.pullRequests = new AzureDevOpsPullRequestClient(context.projectName);

    if (onWorkItem && context.projectId) {
      this.linkedPages = new WorkItemFormLinkedPages(context.projectId);
    }

    // On the work item form the tab sits inside the work item dialog, which
    // full-screen mode would leave in place while hiding the page behind it.
    if (!onWorkItem) {
      this.fullScreen = azureDevOpsFullScreen;
    }

    // Services uses a separate Search host. Server uses its measured,
    // collection-local REST route and browser session.
    const { collectionUri, organizationName, projectId, projectName } = context;
    // Older Azure DevOps Server builds omit `isHosted` altogether. Only an
    // explicit `true` identifies Services; treating an absent value as Services
    // leaks the Server collection name to almsearch.dev.azure.com.
    if (context.organizationIsHosted !== true && collectionUri && projectId) {
      this.searchContent = (searchText: string) =>
        searchServerWiki({ collectionUri, projectId, searchText }, azureDevOpsServerWikiSearchTransport);
    } else if (context.organizationIsHosted !== true) {
      this.contentSearchUnavailableReason =
        "Full-text search needs a collection and project context on this Azure DevOps Server. Page-title search is still available.";
    } else if (organizationName && projectName) {
      this.searchContent = (searchText: string) =>
        searchWiki({ organizationName, projectName, searchText }, azureDevOpsWikiSearchTransport);
    }
  }

  /**
   * Starts the two things the first page waits on - the navigation service,
   * which holds the route, and the wiki list - as soon as the SDK is ready,
   * rather than after the app has rendered and asked for them one after the
   * other. Both are kept and handed over when the app asks (getNavigation
   * keeps its request; prefetchWikis hands its list to the next getWikis).
   */
  public startLoading(): void {
    void this.getNavigation().catch(() => undefined);
    this.repositoryClient.prefetchWikis();
    // Every REST call asks the host for an access token once the client knows
    // where to send it, and on a throttled load the first answer took about
    // 450 ms after the location lookup it follows (AB#1983). Asking now lets
    // the host have one ready by then; the token itself is not kept here.
    void SDK.getAccessToken().catch(() => undefined);
  }

  /**
   * `SDK.getService()` only *rejects* on an explicit failure. If the host
   * handshake never completes the promise simply never settles, and this call is
   * on the critical path to loading the wiki — an unbounded await would show a
   * permanent "Loading wiki." with no error and no way out, even though the
   * caller already knows how to fall back to `window.location.hash`. Time out so
   * that fallback is actually reachable.
   */
  public getNavigation(): Promise<WikiHostNavigation | undefined> {
    // The work item form must not own the route, and this is not a preference.
    //
    // The host navigation service writes the *top page's* URL, not the
    // extension iframe's. Azure DevOps keeps the open work item dialog in that
    // same URL - a work item opened from a backlog or board is
    // `...?workitem=601` - so writing a hash there is a route change, and a
    // route change dismisses the dialog. Selecting a linked page therefore shut
    // the work item the user was reading, which looked like a random modal
    // dismissal rather than anything the tab did.
    //
    // Measured, not deduced: opening 601 from the backlog and clicking the tab
    // took the URL from `?workitem=601` to
    // `?workitem=601#/PowerWiki%20Showcase/Mermaid%20Gallery`, and the dialog
    // went with it.
    //
    // There is nothing to lose by declining. A hash here would be a route into
    // one tab of one work item, which is not a place anyone links to; the
    // shareable link to the page itself is `buildPageUrl`, which is unaffected.
    // The app already supports a host with no navigation - the sandbox has none
    // - so this degrades to remembering nothing across a reload.
    if (this.onWorkItem) {
      return Promise.resolve(undefined);
    }

    this.navigation ??= SDK.getService<IHostNavigationService>(HOST_NAVIGATION_SERVICE_ID).then(withQueryRoute);
    return resolveWithinTimeout(this.navigation, HOST_NAVIGATION_WAIT_MS);
  }

  public async loadImageObjectUrl(url: string): Promise<string> {
    this.assertTrustedAttachmentUrl(url);
    return await fetchAttachmentObjectUrl(url);
  }

  public async loadImageDataUrl(url: string): Promise<string> {
    this.assertTrustedAttachmentUrl(url);
    return await fetchAttachmentDataUrl(url);
  }

  public openExternal(url: string): void {
    window.open(url, "_blank", "noopener,noreferrer");
  }

  public saveExportedFile(fileName: string, blob: Blob): Promise<void> {
    return downloadInBrowser(fileName, blob);
  }

  public buildPageUrl(pageHash: string, anchor?: string): string | undefined {
    return buildHubPageUrl(this.context, pageHash, anchor);
  }

  public buildAttachmentUrl(wiki: WikiSummary, wikiPath: string): string | undefined {
    const url = buildGitItemUrl(wiki, wikiPath);
    if (url) {
      this.trustedAttachmentUrls.add(url);
    }
    return url;
  }

  private assertTrustedAttachmentUrl(url: string): void {
    // This check intentionally precedes fetchAttachment*, which is where the
    // extension SDK obtains its bearer token. Do not replace it with an HTTPS
    // check: a secure attacker-controlled endpoint is still untrusted.
    if (!this.trustedAttachmentUrls.has(url)) {
      throw new Error("PowerWiki will only authenticate attachment URLs generated by this host.");
    }
  }
}

/** Azure DevOps' full-screen mode, which hides its header and navigation. */
const azureDevOpsFullScreen: FullScreenProvider = {
  async isFullScreen() {
    const layout = await pageLayoutService();
    return layout ? layout.getFullScreenMode() : false;
  },
  async setFullScreen(fullScreen) {
    const layout = await pageLayoutService();
    layout?.setFullScreenMode(fullScreen);
  }
};

function pageLayoutService(): Promise<IHostPageLayoutService | undefined> {
  return resolveWithinTimeout(
    SDK.getService<IHostPageLayoutService>(HOST_PAGE_LAYOUT_SERVICE_ID),
    HOST_NAVIGATION_TIMEOUT_MS
  );
}

/**
 * The host route, kept in the query (`HUB_ROUTE_PARAM`) as well as the hash.
 *
 * Signing in to Azure DevOps drops the hash and keeps the query, so a link
 * opened in a browser with no session only reaches the right page through the
 * query. Copy link has always written both; writing both on every navigation as
 * well means the URL in the address bar - what people actually copy - survives
 * sign-in too. Before, that URL held the route only in the hash and opened the
 * wiki's home page the first time in a session.
 *
 * Reading prefers a route in the hash, because that is the page on screen: the
 * query can only lag it (someone editing the hash by hand), never lead it. The
 * query route is used when the hash holds none - after sign-in it holds
 * `ctx=...` or nothing.
 *
 * The cost, measured on Services: when Back or Forward changes the query as well
 * as the hash, Azure DevOps no longer calls `onHashChanged`. The address changes
 * and the page does not. So while the page is visible the hash is also polled
 * (`HASH_POLL_MS`), and a change nobody reported is delivered as if it had been.
 * Each change is delivered once, whichever source sees it first, and a poll
 * that was in flight across one of our own `setHash` calls is discarded, so it
 * cannot pull the user back to the page they just left.
 *
 * Exported for tests.
 */
export function withQueryRoute(service: IHostNavigationService): WikiHostNavigation {
  // The hash as last set, read or delivered; compared without the `#`.
  let knownHash: string | undefined;
  // Bumped on every setHash, so a poll can tell it raced one.
  let generation = 0;

  return {
    async getHash() {
      const hash = await service.getHash();
      knownHash = hash;
      if (isRouteHash(hash)) {
        return hash;
      }
      const params = await Promise.resolve(service.getQueryParams?.()).catch(() => undefined);
      return params?.[HUB_ROUTE_PARAM] || hash;
    },
    async setHash(hash) {
      generation += 1;
      knownHash = hash;
      service.setHash(hash);
      writeQueryRoute(service, hash);
    },
    onHashChanged(callback) {
      const deliver = (hash: string) => {
        if (sameHash(hash, knownHash)) {
          return;
        }
        knownHash = hash;
        // A hash changed outside PowerWiki (edited by hand, say) leaves the
        // query on the previous page, and a URL copied then would open that
        // page after sign-in. Bring the query into line; it replaces the
        // current history entry's query and adds no entry.
        if (isRouteHash(hash)) {
          writeQueryRoute(service, hash);
        }
        callback(hash);
      };
      service.onHashChanged(deliver);

      let polling = false;
      setInterval(() => {
        if (polling || document.visibilityState === "hidden") {
          return;
        }
        polling = true;
        const started = generation;
        Promise.resolve(service.getHash())
          .then((hash) => {
            if (generation === started) {
              deliver(hash);
            }
          })
          .catch(() => {
            // The next tick tries again.
          })
          .finally(() => {
            polling = false;
          });
      }, HASH_POLL_MS);
    },
    setDocumentTitle: (title) => service.setDocumentTitle(title)
  };
}

/**
 * How often the hub re-reads the host hash while visible (see `withQueryRoute`).
 * Short enough that Back feels immediate; one cheap message to the host each.
 */
export const HASH_POLL_MS = 500;

function writeQueryRoute(service: IHostNavigationService, hash: string): void {
  const route = hash.replace(/^#/, "");
  try {
    service.setQueryParams({ [HUB_ROUTE_PARAM]: route.startsWith("/") ? route : `/${route}` });
  } catch {
    // The hash is set, so the page and in-session links are right; only a
    // copied URL opened before signing in would miss the page.
  }
}

/**
 * Whether two hashes name the same route, however each is escaped.
 *
 * The host does not hand a hash back exactly as it was set: it may decode it,
 * and it reads a raw `+` as a space. Compared as strings, the poll took the
 * host's spelling of the page on screen for a navigation, went to the path it
 * spelled (for "C++ tips", a page that does not exist) and rewrote `?route=` to
 * match. So both sides are decoded, and `+` is treated as the space the host
 * makes of it, before comparing.
 */
function sameHash(a: string | undefined, b: string | undefined): boolean {
  return routeKey(a) === routeKey(b);
}

function routeKey(value: string | undefined): string {
  const raw = (value ?? "").replace(/^#/, "").replace(/\+/g, " ");
  try {
    return decodeURIComponent(raw).replace(/\+/g, " ");
  } catch {
    return raw;
  }
}

/** A PowerWiki route (`/Page`, `/wikis/...`), not empty or sign-in's `ctx=...`. */
function isRouteHash(hash: string | undefined): hash is string {
  return typeof hash === "string" && hash.replace(/^#/, "").startsWith("/");
}

class AzureDevOpsHostWorkItems implements WorkItemProvider {
  private readonly client: AzureDevOpsWorkItemClient;

  public constructor(private readonly context: WikiHostContext) {
    this.client = new AzureDevOpsWorkItemClient(context.projectName ?? "");
  }

  public getWorkItemBadgeDetails(id: number) {
    return this.client.getWorkItemBadgeDetails(id);
  }

  public async getQueryTable(queryId: string): Promise<QueryTableResult> {
    const result = await this.client.getQueryTable(queryId);
    return { ...result, nativeUrl: this.hubUrl(`_queries/query/${encodeURIComponent(queryId)}/`) };
  }

  public async getQueryChartData(queryId: string, field: string): Promise<QueryChartData> {
    const result = await this.client.getQueryFieldValues(queryId, field);
    return { ...result, nativeUrl: this.hubUrl(`_queries/query/${encodeURIComponent(queryId)}/`) };
  }

  public getWorkItemTree(rootId: number, depth: number): Promise<WorkItemTreeData> {
    return this.client.getWorkItemTree(rootId, depth);
  }

  public async getQueryTree(queryId: string): Promise<QueryTreeData> {
    const result = await this.client.getQueryTree(queryId);
    return { ...result, nativeUrl: this.hubUrl(`_queries/query/${encodeURIComponent(queryId)}/`) };
  }

  public async getQueryCount(queryId: string): Promise<QueryCountData> {
    const result = await this.client.getQueryCount(queryId);
    return { ...result, nativeUrl: this.hubUrl(`_queries/query/${encodeURIComponent(queryId)}/`) };
  }

  public getLinkedWorkItems(page: { readonly wikiId: string; readonly path: string }) {
    // The artifact URI is composed here rather than above the host interface:
    // its shape is Azure DevOps' own, and it is the same builder the work item
    // form writes links with, so the two cannot drift into disagreeing about
    // what a link to a page looks like.
    return this.client.getLinkedWorkItems(
      buildWikiArtifactUrl({ projectId: this.context.projectId ?? "", wikiId: page.wikiId, path: page.path })
    );
  }

  public async openWorkItem(id: number): Promise<void> {
    try {
      const navigationService = await SDK.getService<IWorkItemFormNavigationService>(
        WorkItemTrackingServiceIds.WorkItemFormNavigationService
      );
      await navigationService.openWorkItem(id);
    } catch {
      const workItemUrl = this.hubUrl(`_workitems/edit/${id}/`);
      if (workItemUrl) {
        window.open(workItemUrl, "_blank", "noopener,noreferrer");
      }
    }
  }

  private hubUrl(suffix: string): string | undefined {
    return buildAzureDevOpsHubUrl(this.context, suffix);
  }
}
