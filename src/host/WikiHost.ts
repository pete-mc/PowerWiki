// The single host abstraction PowerWiki's UI runs against.
//
// PowerWiki has two hosts: the Azure DevOps hub (`src/host/azureDevOpsWikiHost.ts`)
// and the VS Code extension (`src/vscode/`). Everything above this interface —
// the browser shell, the editors, rendering, export, draw.io — is written once
// and knows nothing about either. That is deliberate: a second host is only
// affordable if features are built once, so the rule is that **nothing under
// `src/app/`, `src/rendering/`, or `src/export/` may import a host SDK**. If a
// feature needs something host-specific, it gets a member here and each host
// answers for itself.
//
// Capabilities, not feature flags: a host declares what it *can* do, and the UI
// hides what is unavailable rather than showing an action that fails. A local
// clone has no comment service and no identity service, so it says so.

import type {
  MentionIdentity,
  QueryTableResult,
  WorkItemBadgeDetails
} from "../rendering/MarkdownPreview";
import type { PullRequestList, PullRequestsSpec } from "../rendering/pullRequests";
import type { QueryChartData } from "../rendering/queryChart";
import type { QueryCountData } from "../rendering/queryTile";
import type { QueryTreeData } from "../rendering/queryTree";
import type { WorkItemTreeData } from "../rendering/workItemTree";
import type { WikiSummary } from "../wiki/WikiPage";
import type { WikiRepositoryClient } from "../wiki/WikiRepositoryClient";
import type { WikiSearchOutcome } from "../wiki/wikiSearch";
import type { LinkedWorkItemsResult } from "../workItems/LinkedWorkItem";

/** Who and where we are. Both hosts fill in what they can; all of it is optional bar the name. */
export interface WikiHostContext {
  readonly organizationName?: string;
  readonly organizationIsHosted?: boolean;
  /** Base URI of the current collection, including its virtual-directory path. */
  readonly collectionUri?: string;
  readonly projectName?: string;
  /** Project GUID, used for artifact subscriptions (follow). */
  readonly projectId?: string;
  readonly userDisplayName: string;
  /** Current user's identity id, used for artifact subscriptions (follow). */
  readonly userId?: string;
  /** Full contribution id of the current hub, used to build shareable links. */
  readonly contributionId?: string;
  /**
   * Absolute web URL of the current project, ending in "/". Resolves a
   * relative `/_dashboards/dashboard/<id>` link for a dashboard link card;
   * absent where there is no project on the web (VS Code, the sandbox).
   */
  readonly projectUrl?: string;
}

/**
 * What this host supports. The UI reads these instead of sniffing for an SDK,
 * so an unavailable feature is absent rather than broken.
 */
export interface WikiHostCapabilities {
  /** Page comments. Azure DevOps only — comments are service state, not files. */
  readonly comments: boolean;
  /** Follow/notification subscriptions. Azure DevOps only. */
  readonly follow: boolean;
  /** Work-item badge enrichment and Boards query tables. */
  readonly workItems: boolean;
  /**
   * A repository's pull requests, for a dashboard's pull requests widget.
   * Azure DevOps only: a read through the Git REST API under `vso.code`, which
   * the extension already holds for the wiki repository.
   */
  readonly pullRequests: boolean;
  /** `@mention` resolution to a display name. */
  readonly mentions: boolean;
  /** PowerWiki's own page-tree rail. VS Code turns this off: the Explorer is the tree. */
  readonly pageTree: boolean;
  /**
   * The rail lists the wiki pages linked to a work item rather than the page
   * tree. Only the work item form does this: there the wiki is being read in the
   * context of one work item, which makes its links the useful navigation and
   * the whole tree the wrong one. Mutually exclusive with `pageTree`.
   */
  readonly linkedPages: boolean;
  /**
   * The page can show which work items link to it. Read-only, and the mirror
   * image of `linkedPages`: that lists a work item's pages, this lists a page's
   * work items. On in the hub, where the wiki is what you are looking at; off on
   * the work item form, where the work item is already on screen.
   */
  readonly linkedWorkItems: boolean;
  /** The wiki picker. Off where the host already chose the wiki (a VS Code editor tab). */
  readonly wikiSelector: boolean;
  /**
   * Whether a search box belongs on this surface at all. Distinct from
   * `searchContent`, which says whether *full-text* search is reachable: a host
   * that offers the box but no content search still matches page titles from
   * the pages it has in memory. Off on the work item form, which exists to show
   * one item's linked pages rather than to browse the wiki.
   */
  readonly search: boolean;
  /** Shareable absolute deep links to a page/heading. */
  readonly permalinks: boolean;
  /**
   * Offers to hand the wiki over to VS Code — clone the repository, install the
   * VS Code extension. Only meaningful from the Azure DevOps hub; inside VS Code
   * the user is already there.
   */
  readonly vsCodeHandoff: boolean;
  /**
   * PDF export, which works by rendering the pages into the document and
   * calling `window.print()`. A VS Code webview provides no print pipeline, so
   * the option is withheld there rather than offered and doing nothing.
   */
  readonly printToPdf: boolean;
  /**
   * A bare link to YouTube, Loom, Figma or Power BI on a line of its own shows
   * as an embedded frame in the read view (see `src/rendering/linkEmbeds.ts`).
   * Off where third-party frames cannot work: there the link stays a link
   * rather than becoming a frame that shows an error.
   */
  readonly embeds: boolean;
}

/**
 * Route access, owned by the host because neither host lets the app touch the
 * address bar: the hub runs in a cross-origin iframe, and VS Code has no URL at
 * all — there the "hash" is whichever document the editor tab is showing.
 */
export interface WikiHostNavigation {
  getHash(): Promise<string>;
  setHash(hash: string): Promise<void>;
  onHashChanged(callback: (hash: string) => void): void;
  setDocumentTitle(title: string): void;
}

export interface WikiPageFollowTarget {
  readonly projectId: string;
  readonly wikiId: string;
  readonly pageId: number;
  readonly userId: string;
}

export interface FollowProvider {
  getFollowSubscription(target: WikiPageFollowTarget): Promise<string | undefined>;
  follow(target: WikiPageFollowTarget): Promise<string>;
  unfollow(subscriptionId: string): Promise<void>;
}

/** A wiki page linked to a work item. */
export interface LinkedWikiPage {
  readonly projectId: string;
  readonly wikiId: string;
  /** Wiki-relative page path, e.g. "/PowerWiki Showcase/Mermaid Gallery". */
  readonly path: string;
  /** The link's own comment, if the person who made it left one. */
  readonly comment?: string;
}

/**
 * The wiki pages linked to the work item currently on screen.
 *
 * Present only on the work item form surface. Adding and removing go through
 * the host's form service rather than the REST API, so neither needs a write
 * scope: the change is made to the open form and the user saves the work item
 * as usual.
 */
export interface LinkedPagesProvider {
  list(): Promise<readonly LinkedWikiPage[]>;
  /**
   * Links a page to the open work item. Leaves the form dirty rather than
   * saving, so linking is undone by discarding the work item like any other
   * unsaved change.
   */
  add(page: { readonly wikiId: string; readonly path: string }): Promise<void>;
  /**
   * Unlinks a page from the open work item. Same bargain as `add`: the form is
   * left dirty, so the removal is committed by saving and abandoned by
   * discarding. Callers confirm first — this is destructive from the reader's
   * point of view even though the page itself is untouched.
   */
  remove(page: { readonly path: string }): Promise<void>;
}

export interface WorkItemProvider {
  getWorkItemBadgeDetails(id: number): Promise<WorkItemBadgeDetails>;
  getQueryTable(queryId: string): Promise<QueryTableResult>;
  /**
   * One value of `field` per work item a saved query returns, for a query
   * chart. The counting happens in the browser; this only reads work items,
   * so it needs nothing beyond the work item read access query tables use.
   */
  getQueryChartData(queryId: string, field: string): Promise<QueryChartData>;
  /**
   * A work item and its descendants over parent–child links, `depth` levels
   * down, for a work item tree. Read-only, like query tables: it needs nothing
   * beyond the work item read access they use.
   */
  getWorkItemTree(rootId: number, depth: number): Promise<WorkItemTreeData>;
  /**
   * A saved tree query's top-level work items and parent–child links, for a
   * query table drawn as a tree. Runs the query as a query table does, so it
   * needs nothing beyond the same work item read access.
   */
  getQueryTree(queryId: string): Promise<QueryTreeData>;
  /**
   * How many work items a saved query returns, for a query tile. Counts the
   * ids the query run returns and reads no work items, so it is cheaper than
   * a table and needs nothing beyond the same work item read access.
   */
  getQueryCount(queryId: string): Promise<QueryCountData>;
  /**
   * The work items linking to a wiki page.
   *
   * Takes the page rather than an artifact URI: the `vstfs:///Wiki/WikiPage/...`
   * format is Azure DevOps' own, and building it here would put a host's storage
   * format above the interface. The host that understands it composes it.
   *
   * A read, so it costs no scope beyond the work item read access the badges
   * already need. Writing a link is not offered for the opposite reason — the
   * relation lives on the work item, so creating one needs `vso.work_write`.
   */
  getLinkedWorkItems(page: {
    readonly wikiId: string;
    readonly path: string;
  }): Promise<LinkedWorkItemsResult>;

  /** Opens the work item in whatever UI the host has (a form, a browser tab). */
  openWorkItem(id: number): Promise<void>;
}

/**
 * A repository's pull requests, newest first, for a dashboard's pull requests
 * widget. Read-only, through the Git REST API under `vso.code`; it never
 * votes, comments or changes a pull request.
 */
export interface PullRequestProvider {
  listPullRequests(spec: PullRequestsSpec): Promise<PullRequestList>;
}

/**
 * Simple modal prompts, owned by the host because `window.alert`/`confirm`/
 * `prompt` are not universally available: a VS Code webview iframe is sandboxed
 * without `allow-modals`, so `confirm()` silently returns false and `prompt()`
 * returns null there. Using them directly would leave "create page", "rename"
 * and every discard guard quietly broken rather than visibly unsupported.
 *
 * All three are async so a host can answer with a real UI of its own.
 */
export interface WikiHostDialogs {
  alert(message: string): Promise<void>;
  confirm(message: string): Promise<boolean>;
  prompt(message: string, defaultValue?: string): Promise<string | undefined>;
}

/**
 * The host's own page chrome: in Azure DevOps, the header and navigation around
 * the extension's iframe. That chrome is outside the iframe, so nothing the app
 * does to its own layout reaches it, and the hub iframe may not use browser
 * fullscreen (`document.fullscreenEnabled` is false there), so asking the host
 * is the only way to give a task that needs room the whole window.
 */
export interface FullScreenProvider {
  isFullScreen(): Promise<boolean>;
  setFullScreen(fullScreen: boolean): Promise<void>;
}

export interface IdentityProvider {
  getMentionIdentity(id: string): Promise<MentionIdentity>;
  /**
   * People and teams matching a partial name, for the editors' `@` picker.
   *
   * The same host identity service that resolves a mention already searches by
   * name, so this costs no scope beyond what rendering a mention costs: the
   * lookup runs in the parent frame under the signed-in user's session rather
   * than through the extension's own token. Asking for `vso.identity` or
   * `vso.graph` instead would park the extension in "Pending review" until every
   * installed organisation's administrator re-approved it.
   *
   * Returns an empty list rather than throwing when there are no matches, so a
   * picker can distinguish "nobody by that name" from "the search broke".
   */
  searchIdentities(query: string): Promise<readonly MentionIdentity[]>;
}

/**
 * Small JSON documents kept for the signed-in person alone - their Recent pages
 * and Favourites (AB#1979). Not wiki content, so never in the repository.
 *
 * Each host keeps them where it keeps a person's settings: the hub in the
 * Azure DevOps extension data service, user-scoped (no extra scope); VS Code in
 * the workspace's own state; the sandbox in localStorage.
 *
 * `key` is short and made of letters, digits and hyphens. `read` resolves
 * undefined for a document never written; a failure rejects, and callers carry
 * on without the data rather than blocking the page.
 */
export interface UserDataStore {
  read(key: string): Promise<unknown>;
  write(key: string, value: unknown): Promise<void>;
}

export interface WikiHost {
  readonly context: WikiHostContext;
  readonly capabilities: WikiHostCapabilities;
  readonly wikiClient: WikiRepositoryClient;
  readonly dialogs: WikiHostDialogs;

  /**
   * Full-text search, or undefined when this host cannot search (no organization
   * context in the hub). The UI still matches page titles locally in that case,
   * so returning undefined degrades rather than failing.
   */
  readonly searchContent?: (searchText: string) => Promise<WikiSearchOutcome>;

  /**
   * Why full-text search is unavailable while the regular search box remains
   * useful for title matches. This is host-owned: a Server host must not make a
   * request to the Services-only search endpoint merely to discover that it
   * cannot use it.
   */
  readonly contentSearchUnavailableReason?: string;

  /** Absent where the capability is false. Callers must handle undefined. */
  readonly workItems?: WorkItemProvider;
  readonly pullRequests?: PullRequestProvider;
  readonly identity?: IdentityProvider;
  readonly follow?: FollowProvider;
  readonly linkedPages?: LinkedPagesProvider;
  /** Absent where the host has no chrome of its own to hide. */
  readonly fullScreen?: FullScreenProvider;
  /** Per-person documents (Recent, Favourites). Absent: the lists are simply not offered. */
  readonly userData?: UserDataStore;

  /**
   * Names this organisation and project for the app's local cache of the wiki
   * list and the last page tree (`src/app/wiki/navigationCache.ts`), so a
   * return visit can start from what it showed last time while it checks for
   * changes. Absent where nothing should be kept between visits, or where the
   * wiki is on disk and reading it again costs nothing (VS Code).
   */
  readonly navigationCacheKey?: string;

  /** Resolves once the host's route service is ready, or undefined if it has none. */
  getNavigation(): Promise<WikiHostNavigation | undefined>;

  /**
   * Turns a resolved attachment URL into something an `<img>` can display.
   * In the hub that means fetching the bytes with an access token (a bare
   * cross-origin `<img src>` is sent unauthenticated and redirected to sign-in);
   * in VS Code it means a webview URI for a file on disk.
   */
  loadImageObjectUrl(url: string): Promise<string>;

  /**
   * The same bytes as a base64 data URL. The draw.io editor needs this rather
   * than an object URL, because its iframe is a different origin and cannot
   * resolve a `blob:` URL minted here.
   */
  loadImageDataUrl(url: string): Promise<string>;

  /**
   * Delivers an exported file to the user.
   *
   * A browser does this with an `<a download>` click; a VS Code webview blocks
   * downloads entirely, so there it is a save dialog and a file write in the
   * extension host. Same reason as `dialogs`: it looks like something the page
   * can just do, and in one of the two hosts it silently is not.
   */
  saveExportedFile(fileName: string, blob: Blob): Promise<void>;

  /** Opens a URL outside the app: a new browser tab, or the OS handler. */
  openExternal(url: string): void;

  /** Absolute shareable URL for a route hash, or undefined when unsupported. */
  buildPageUrl(pageHash: string, anchor?: string): string | undefined;

  /**
   * A URL this host can serve a file in the wiki's repository from, given the
   * wiki-relative path exactly as the Markdown wrote it. The hub returns an
   * authenticated Items API URL; VS Code returns a webview URI for the file on
   * disk. `loadImageObjectUrl` is what finally turns it into something an
   * `<img>` can show.
   */
  buildAttachmentUrl(wiki: WikiSummary, wikiPath: string): string | undefined;
}
