import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";

import type { HeaderMenuAction } from "../HeaderMenuAction";
import { ErrorBoundary } from "../ErrorBoundary";
import { useThemeMode } from "../themeMode";
import { useCloseOnPageChange } from "../layout/useCloseOnPageChange";
import { useDrawerFocus } from "../layout/useDrawerFocus";
import { useLayoutMode } from "../layout/layoutMode";
import { PageBookmarkLists, PageLinkList } from "../navigation/PageBookmarkLists";
import { usePageBookmarks } from "../navigation/usePageBookmarks";
import { MarkdownPreview, type WikiSubPage } from "../../rendering/MarkdownPreview";
import { setTaskListItemChecked } from "../../rendering/taskListPlugin";
import type { PullRequestsSpec } from "../../rendering/pullRequests";
import { buildAttachmentName, fileToBase64, isImageFile, type AttachmentUploadResult } from "../../wiki/attachmentUpload";
import type { DrawioEditorTarget } from "../../drawio/DrawioEditorDialog";
import {
  countDiagramReferences,
  dataUrlToBase64,
  newDiagramName,
  nextDiagramName,
} from "../../drawio/drawioDiagram";
import type { LinkedWikiPage, WikiHost, WikiHostNavigation } from "../../host/WikiHost";
import type { WikiPage, WikiPageSummary, WikiSummary } from "../../wiki/WikiPage";
import { buildWikiPageTree } from "../../wiki/WikiPageTree";
import type { WikiComment, WikiPageChange, WikiPageMeta, WikiPageRevision } from "../../wiki/WikiComment";
import type { LinkedWorkItemsResult } from "../../workItems/LinkedWorkItem";
import { clearDraft, loadDraft, saveDraft, type DraftBase, type StoredDraft } from "./draftStore";
import { OURS_MARKER, THEIRS_MARKER, unresolvedConflicts } from "../../wiki/conflictMarkers";
import { isPageVersionConflict } from "../../wiki/pageVersionConflict";
import { threeWayMerge } from "../../wiki/threeWayMerge";
import type { CommentAnchor } from "../../wiki/commentAnchor";
import {
  SuggestionError,
  composeSuggestionText,
  createSuggestionDiff,
  firstChangedPassage,
  parseSuggestionDiff,
} from "../../wiki/suggestedEdit";
import { planSuggestionApply, type LoadPageAtVersion } from "../../wiki/suggestionApply";
import type { CommentThread } from "./anchoredComments/commentThreads";
import { loadAllWikiPages, type IndexedWikiPage } from "./wikiContentIndex";
import { rewriteWikiLinks } from "../../wiki/wikiLinkRewrite";
import { normalizeQueryTables } from "../../wiki/queryTableSyntax";
import { PROJECT_TEMPLATE_WIKI_PATH } from "../../export/wordTemplatePath";
import { joinRepositoryPath } from "../../wiki/repositoryItemPath";
import { wikiAttachmentPath } from "../../wiki/attachmentPath";
import { normalizePagePath as normalizeStoredPagePath, relativePathToPagePath } from "../../wiki/wikiPathEncoding";
import { WikiAttachmentsDialog } from "./WikiAttachmentsDialog";
import { WikiLinkedPagesRail } from "./WikiLinkedPagesRail";
import { WikiLinkUpdateDialog, type InboundLinkUpdate } from "./WikiLinkUpdateDialog";
import { toExportImage } from "../../export/imageMeta";
import type { ExportImage } from "../../export/types";
import { splitHashAnchor, withHashAnchor } from "./wikiHeadingLink";
import { decodeRoutePath, encodeRoutePath } from "./routePath";
import { resolveWithinTimeout } from "./hostServiceTimeout";
import { ancestorPaths, loadInitialPage, mergePageLists } from "./initialPageLoad";
import {
  cachedRootPages,
  readCachedPageTree,
  readCachedWikis,
  sameWikis,
  writeCachedPageTree,
  writeCachedWikis
} from "./navigationCache";
import { StatusMessage } from "./StatusMessage";
import { WikiLinkedPagesPlaceholder } from "./WikiLinkedPagesPlaceholder";
import { WikiPageNotFound } from "./WikiPageNotFound";
import { WikiCommentsPanel } from "./WikiCommentsPanel";
import { AnchoredCommentsLayer } from "./anchoredComments/AnchoredCommentsLayer";
import { useAnchoredComments } from "./anchoredComments/useAnchoredComments";
import { WikiLinkedWorkItemsPanel } from "./WikiLinkedWorkItemsPanel";
import { WikiMovePageDialog } from "./WikiMovePageDialog";
import type { WikiPageBylineProps } from "./WikiPageByline";
import type { WikiPageLink } from "./WikiPageEditor";
import {
  DrawioEditorDialog,
  preloadEditors,
  WikiAiSetupPage,
  WikiExportDialog,
  WikiHistoryDialog,
  WikiMergeReviewDialog,
  WikiPageEditor,
  WikiRichTextEditor
} from "./onDemandPanels";
import { useSplitScrollSync } from "./useSplitScrollSync";
import { WikiPageTree, type WikiPageTreeActions } from "./WikiPageTree";
import { WikiSearchResults } from "./WikiSearchResults";
import { applySettledThread, settleThreadWithReply } from "./anchoredComments/threadActions";
import { ReviewQueuePanel } from "./review/ReviewQueuePanel";
import { reviewCandidatePaths, type ReviewEntry } from "./review/reviewQueue";
import { useReviewQueue } from "./review/useReviewQueue";
import { browserShareEnvironment, chooseShareMethod, shareMenuLabel, sharePageLink } from "./sharePage";
import { organizationUrl } from "./aiSetup/aiSetupContent";
import { filterWikiPageTree } from "./wikiTreeFilter";
import { CloseIcon, CollapsePanelIcon, CommentIcon, ExpandPanelIcon, PlusIcon, SearchIcon } from "./WikiPageIcons";
import { WikiSelector } from "./WikiSelector";
import { SectionEditor } from "./sectionEditing/SectionEditor";
import { findPageSections, findSectionAtLine, matchLineEndings, sectionText, spliceSection } from "./sectionEditing/pageSections";
import { sectionEditingAvailable, useCoarsePointer } from "./sectionEditing/sectionEditAvailability";

/** Stable empty result, so clearing between pages is not a new object each time. */
const NO_LINKED_WORK_ITEMS: LinkedWorkItemsResult = { items: [] };

/* Long enough to stay clear of the initial load, short enough that the
   upgrade lands before most people reach for the filter. */
const PREFETCH_DELAY_MS = 1500;
const EDITOR_PRELOAD_DELAY_MS = 4000;

// The companion extension, which runs this same UI against a cloned wiki.
// An https URL rather than `vscode:extension/…` on purpose: the hub renders in a
// sandboxed cross-origin iframe, where a custom-protocol navigation is silently
// dropped by some browsers, and a button that does nothing is worse than one
// that opens a page with an Install button on it.
const VS_CODE_EXTENSION_URL =
  "https://marketplace.visualstudio.com/items?itemName=dataversepowertools.powerwiki-vscode";

interface WikiBrowserProps {
  /**
   * Everything host-specific, behind one interface (see `src/host/WikiHost.ts`).
   * The Azure DevOps hub and the VS Code extension each supply one; nothing in
   * this component knows which it is looking at.
   */
  readonly host: WikiHost;
  readonly onHeaderMenuActionsChange?: (actions: readonly HeaderMenuAction[]) => void;
  /**
   * Set in a narrow window, where the page tree is a slide-in drawer opened from
   * a button in the header rather than a rail beside the page.
   */
  readonly navDrawer?: NavDrawerState;
  readonly onPageBylineChange?: (byline: WikiPageBylineProps | undefined) => void;
  readonly onPageTitleChange?: (title: string | undefined) => void;
  /**
   * The full-text query, owned by the search bar in the header (see App). Its
   * results render into the content area, so the query has to cross from the
   * header down to here; the tree's name filter is separate and stays local.
   */
  readonly searchQuery?: string;
  readonly onSearchQueryChange?: (query: string) => void;
  /**
   * Opens the full-text search with a query, from the Pages sheet's "Search all
   * pages for …". Absent where the host offers no search box.
   */
  readonly onOpenSearch?: (query: string) => void;
  /** The page on screen and how to open another, for the breadcrumb above the title. */
  readonly onPageLocationChange?: (location: PageLocation | undefined) => void;
}

export interface PageLocation {
  readonly path: string;
  readonly open: (pagePath: string) => void;
}

/** How many title matches the Pages sheet lists where there is no tree to filter. */
const SHEET_MATCH_LIMIT = 30;

export interface NavDrawerState {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** The header button that opens it: focus returns there on close. */
  readonly triggerRef: RefObject<HTMLButtonElement | null>;
}

// The page-tree rail is user-resizable so long page names stay readable. The
// chosen width persists locally (it is a per-person display preference, not
// wiki content, so it does not belong in the repository).
const NAV_WIDTH_KEY = "powerwiki:navWidth";
const NAV_WIDTH_DEFAULT = 240;
const NAV_WIDTH_MIN = 180;
const NAV_WIDTH_MAX = 640;

function clampNavWidth(width: number): number {
  return Math.round(Math.max(NAV_WIDTH_MIN, Math.min(NAV_WIDTH_MAX, width)));
}

// Whether the rail is collapsed is the same kind of preference as its width.
const NAV_COLLAPSED_KEY = "powerwiki:navCollapsed";

function readStoredNavCollapsed(): boolean {
  try {
    return window.localStorage.getItem(NAV_COLLAPSED_KEY) === "true";
  } catch {
    return false;
  }
}

function readStoredNavWidth(): number {
  try {
    const stored = Number(window.localStorage.getItem(NAV_WIDTH_KEY));
    return Number.isFinite(stored) && stored > 0 ? clampNavWidth(stored) : NAV_WIDTH_DEFAULT;
  } catch {
    return NAV_WIDTH_DEFAULT;
  }
}

type LoadState = "failed" | "loading" | "ready";
type SaveState = "failed" | "idle" | "saving";
type EditMode = "code" | "richText" | "splitCode";

interface NavigationTarget {
  readonly pagePath: string;
  readonly wikiId?: string;
  readonly wikiName?: string;
  /** Heading slug to scroll to after the page loads, from an &anchor= marker. */
  readonly anchor?: string;
}

const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:/i;
// Matches the Azure DevOps table-of-subpages placeholder in page content so we
// only fetch child pages for pages that actually use it.
const TOSP_PLACEHOLDER = /\[\[_?TOSP_?\]\]/i;

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function normalizeHash(hash: string): string {
  return hash.startsWith("#") ? hash.slice(1) : hash;
}

function normalizePagePath(path: string): string {
  const decoded = safeDecode(path);
  if (!decoded || decoded === "/") {
    return "/";
  }

  return decoded.startsWith("/") ? decoded : `/${decoded}`;
}

/** Display title for a wiki page: its last path segment (root page -> "Home"). */
function pageTitleFromPath(path: string): string {
  const segments = path.split("/").filter(Boolean);
  return segments.length > 0 ? segments[segments.length - 1] : "Home";
}

/** Human-friendly relative time for an autosaved draft ("3 minutes ago"). */
function formatDraftTime(savedAt: number): string {
  const seconds = Math.max(0, Math.round((Date.now() - savedAt) / 1000));
  if (seconds < 45) {
    return "just now";
  }
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) {
    return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  }
  const hours = Math.round(minutes / 60);
  if (hours < 24) {
    return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  }
  try {
    return new Date(savedAt).toLocaleString();
  } catch {
    return "earlier";
  }
}

/** A page path from a route hash (see `decodeRoutePath`), with its leading slash. */
function routePagePath(raw: string): string {
  const decoded = decodeRoutePath(raw);
  if (!decoded || decoded === "/") {
    return "/";
  }

  return decoded.startsWith("/") ? decoded : `/${decoded}`;
}

function parseNavigationHash(hash: string): NavigationTarget | undefined {
  const { pageHash, anchor } = splitHashAnchor(normalizeHash(hash));
  const normalized = pageHash.trim();
  if (!normalized) {
    return undefined;
  }

  const wikiRoutePrefix = "/wikis/";
  if (normalized.startsWith(wikiRoutePrefix)) {
    const remainder = normalized.slice(wikiRoutePrefix.length);
    const slashIndex = remainder.indexOf("/");
    if (slashIndex <= 0) {
      return undefined;
    }

    return {
      anchor,
      pagePath: routePagePath(remainder.slice(slashIndex)),
      wikiName: safeDecode(remainder.slice(0, slashIndex))
    };
  }

  const colonIndex = normalized.indexOf(":");
  if (colonIndex > 0 && !normalized.startsWith("/")) {
    const wikiId = normalized.slice(0, colonIndex);
    const rawPath = normalized.slice(colonIndex + 1);
    return { anchor, wikiId, pagePath: routePagePath(rawPath) };
  }

  return { anchor, pagePath: routePagePath(normalized) };
}

function buildNavigationHash(wiki: WikiSummary | undefined, pagePath: string, wikis: readonly WikiSummary[]): string {
  const encodedPath = encodeRoutePath(normalizePagePath(pagePath));
  if (!wiki || wikis.length <= 1 || wikis[0]?.id === wiki.id) {
    return encodedPath;
  }

  return `/wikis/${encodeURIComponent(wiki.name)}${encodedPath}`;
}

/**
 * How long to wait for the host to say what its current hash is. A rejected or
 * unanswered read used to leave "Loading wiki" on screen for good; now the wiki
 * loads without a route instead.
 */
const HOST_HASH_READ_TIMEOUT_MS = 10000;

async function readHostHash(navService: WikiHostNavigation): Promise<string> {
  try {
    return (await resolveWithinTimeout(navService.getHash(), HOST_HASH_READ_TIMEOUT_MS)) ?? "";
  } catch {
    return "";
  }
}

function setNavigationHash(navService: WikiHostNavigation | undefined, hash: string): void {
  if (navService) {
    void navService.setHash(hash);
    return;
  }

  window.location.hash = hash;
}

function findNavigationWikiId(target: NavigationTarget | null, wikis: readonly WikiSummary[]): string | undefined {
  if (!target) {
    return undefined;
  }

  if (target.wikiId && wikis.some((wiki) => wiki.id === target.wikiId)) {
    return target.wikiId;
  }

  if (target.wikiName) {
    return wikis.find((wiki) => wiki.name === target.wikiName)?.id;
  }

  return undefined;
}

function navigationTargetsWiki(target: NavigationTarget | null, wikiId: string, wikis: readonly WikiSummary[]): boolean {
  const targetWikiId = findNavigationWikiId(target, wikis);
  return !targetWikiId || targetWikiId === wikiId;
}

function resolveWikiImagePath(src: string, currentPath: string): string | undefined {
  if (!src || src.startsWith("#") || src.startsWith("//") || HAS_SCHEME.test(src)) {
    return undefined;
  }

  try {
    const base = "http://wiki" + encodeURI(currentPath.startsWith("/") ? currentPath : `/${currentPath}`);
    const resolved = new URL(src, base);
    return safeDecode(resolved.pathname);
  } catch {
    return undefined;
  }
}

// Azure DevOps serves some wiki attachments (images pasted into the editor) as
// CDN URLs. These hosts do not identify a collection/project, unlike direct
// Azure DevOps URLs, which are checked against the active wiki below.
//   {org}.gallerycdn.vsassets.io  – older CDN pattern seen in the wild
//   {org}.vsassets.io             – alternate CDN pattern
const AZURE_DEVOPS_CDN_HOSTNAMES = /(?:^|\.)(vsassets\.io|gallerycdn\.vsassets\.io)$/i;

function isAzureDevOpsUrl(url: URL, wikiRemoteUrl?: string): boolean {
  if (AZURE_DEVOPS_CDN_HOSTNAMES.test(url.hostname)) {
    return true;
  }
  if (!wikiRemoteUrl) {
    return false;
  }

  try {
    const remoteUrl = new URL(wikiRemoteUrl);
    const gitIndex = remoteUrl.pathname.toLowerCase().indexOf("/_git/");
    if (url.origin !== remoteUrl.origin || gitIndex === -1) {
      return false;
    }

    const wikiBasePath = remoteUrl.pathname.slice(0, gitIndex);
    return url.pathname.startsWith(`${wikiBasePath}/.attachments/`);
  } catch {
    return false;
  }
}

export function resolveAzureDevOpsImagePath(src: string, wikiRemoteUrl?: string): string | undefined {
  try {
    const url = new URL(src);
    if (!isAzureDevOpsUrl(url, wikiRemoteUrl)) {
      return undefined;
    }

    return wikiAttachmentPath(safeDecode(url.pathname));
  } catch {
    return undefined;
  }
}

/**
 * Returns the candidate page paths to try, in priority order.
 *
 * Azure DevOps wiki links written in markdown use hyphens where the actual
 * page title has spaces (the backing file is e.g. "Current-State.md" for the
 * page "/Ecosystem/Current State"). We therefore try the path as-authored
 * first, then a hyphen-to-space variant so both link styles resolve.
 */
/**
 * The paths to try for a link, best guess first.
 *
 * A wiki link can be written three ways, and only the author knows which they
 * meant: as the page title (`/Getting Started`), URL-encoded (`/Getting%20Started`),
 * or as the file name Azure DevOps stores it under (`/Getting-Started`). So each
 * is offered in turn until one loads.
 *
 * The third form is where this used to go wrong (GitHub #29). In a file name a
 * space is a hyphen, so a title that genuinely *contains* a hyphen has it
 * escaped as `%2D` — "List - Firewall rules" is stored as
 * `List-%2D-Firewall-rules`. Running `decodeURIComponent` over that first turns
 * the escape into a plain hyphen, and the space substitution then cannot tell it
 * apart from the two real ones: the page becomes "List   Firewall rules" and
 * every such link 404s. The two substitutions have to happen in one pass, which
 * is what `fileSegmentToPageSegment` does.
 */
export function pagePathCandidates(rawPath: string): string[] {
  const decoded = safeDecode(rawPath);
  const candidates = [decoded];

  // The file-name reading, decoded correctly. Second rather than first so a
  // link that already names the page literally still wins — a page really
  // called "Well-known" should not be beaten to it by "Well known".
  const asFileName = relativePathToPagePath(rawPath.replace(/^\/+/, ""));
  if (!candidates.includes(asFileName)) {
    candidates.push(asFileName);
  }

  // Last resort: every hyphen was a space. Kept because it is what older links
  // written by hand rely on.
  const spaced = decoded.replace(/-/g, " ");
  if (!candidates.includes(spaced)) {
    candidates.push(spaced);
  }

  return candidates;
}

/** How long an Apply from Needs your review waits for its page to open. */
const REVIEW_APPLY_WAIT_MS = 60_000;

export function WikiBrowser({
  host,
  navDrawer,
  onHeaderMenuActionsChange,
  onOpenSearch,
  onPageBylineChange,
  onPageLocationChange,
  onPageTitleChange,
  onSearchQueryChange,
  searchQuery = ""
}: WikiBrowserProps) {
  const { capabilities } = host;
  const { projectId, userId } = host.context;
  const [activePage, setActivePage] = useState<WikiPage>();
  // Heading slug to scroll to once the active page renders (from an &anchor=
  // deep link or a heading permalink click). Cleared on ordinary navigation.
  const [activeAnchor, setActiveAnchor] = useState<string | undefined>(undefined);
  // A page a link asked for that does not exist; the content area says so (see
  // WikiPageNotFound) instead of quietly showing some other page.
  const [missingPagePath, setMissingPagePath] = useState<string | undefined>(undefined);
  // The wiki's landing page, for "Go to the home page" on that view.
  const [homePagePath, setHomePagePath] = useState<string | undefined>(undefined);
  // Any page opening, by whatever route, ends the not-found state.
  useEffect(() => {
    if (activePage) {
      setMissingPagePath(undefined);
    }
  }, [activePage]);
  // An autosaved draft found for the active page that differs from its saved
  // content, offered for recovery after an accidental reload.
  const [recoverableDraft, setRecoverableDraft] = useState<StoredDraft | undefined>(undefined);
  const [exportOpen, setExportOpen] = useState(false);
  // The "Use with AI assistants" page takes over the content area until the
  // reader goes back or opens another page.
  const [aiSetupOpen, setAiSetupOpen] = useState(false);
  // "Needs your review" (AB#1981) takes over the content area the same way.
  const [reviewOpen, setReviewOpen] = useState(false);
  // A suggestion applied from that list: its page opens, and once its comments
  // have loaded the page's own Apply runs on it.
  const [pendingReviewApply, setPendingReviewApply] = useState<{
    readonly pageId: number;
    readonly threadId: number;
    readonly requestedAt: number;
  }>();
  // A short note after Share or Copy link.
  const [shareNotice, setShareNotice] = useState<string>();
  const [historyOpen, setHistoryOpen] = useState(false);
  const [attachmentsOpen, setAttachmentsOpen] = useState(false);
  // Follow state for the active page: undefined = unknown/loading, null = not
  // following, string = the follow subscription's id.
  const [followSubscriptionId, setFollowSubscriptionId] = useState<string | null | undefined>(undefined);
  const [followBusy, setFollowBusy] = useState(false);
  // Pending inbound-link rewrites after a rename/move, awaiting user confirm.
  const [linkUpdatePlan, setLinkUpdatePlan] = useState<
    { oldPath: string; newPath: string; updates: readonly InboundLinkUpdate[] } | undefined
  >(undefined);
  const [linkUpdateBusy, setLinkUpdateBusy] = useState(false);
  // The draw.io editor dialog: the diagram being edited (or {} for a new one),
  // plus its save/error state. Absent when the editor is closed.
  const [diagramTarget, setDiagramTarget] = useState<DrawioEditorTarget | undefined>(undefined);
  const [diagramBusy, setDiagramBusy] = useState(false);
  const [diagramError, setDiagramError] = useState<string | undefined>(undefined);
  const [diagramStatus, setDiagramStatus] = useState<string | undefined>(undefined);
  // Set while the editor toolbar is waiting for a new diagram: resolved with the
  // uploaded attachment so the Markdown editor can insert it at the cursor.
  const pendingDiagramRef = useRef<((result: AttachmentUploadResult | undefined) => void) | undefined>(undefined);
  // Session cache of every page's content, for the rename inbound-link scan
  // (rebuilt when stale).
  const contentIndexRef = useRef<{ wikiId: string; pages: readonly IndexedWikiPage[]; builtAt: number } | undefined>(
    undefined
  );
  const themeMode = useThemeMode();
  const [activeWikiId, setActiveWikiId] = useState<string>();
  const [draftContent, setDraftContent] = useState("");
  // The saved page the edit started from: the version a save is conditional
  // on, and the base of the three-way merge when that save loses a race.
  // Undefined means "the active page as loaded".
  const [editBase, setEditBase] = useState<DraftBase | undefined>(undefined);
  // A clean merge awaiting review: what is stored now, and what would be saved.
  const [mergeReview, setMergeReview] = useState<{ latest: string; merged: string } | undefined>(undefined);
  // Set when a merge (or a restored draft) left conflict blocks in the editor.
  // Only then do markers block saving: a page that merely documents them in a
  // code block, edited normally, must stay savable.
  const [mergeConflictsPending, setMergeConflictsPending] = useState(false);
  // Suggestion mode (AB#1952): the editor proposes a change as a comment
  // instead of saving the page. Holds the anchor of the selection it started
  // from, if any.
  const [suggesting, setSuggesting] = useState<{ readonly anchor?: CommentAnchor } | undefined>(undefined);
  const [suggestionSummary, setSuggestionSummary] = useState("");
  // The suggestion being applied: once the page saves, its thread is answered
  // "Applied" and resolved. The page's id is kept with it, because Apply
  // refreshes the page, which reloads the page's details (id and comments):
  // a Save before that reload finishes must still reach the thread.
  const [applyingSuggestion, setApplyingSuggestion] = useState<
    { readonly thread: CommentThread; readonly pageId: number } | undefined
  >(undefined);
  // Editing one section in a plain textarea (AB#1982). The draft is still the
  // whole page - the section spliced into the text the edit started from - so
  // saving, suggesting, drafts and merging all work as for any edit. Offsets
  // are into editBase's content; `text` is the textarea's value as typed.
  const [sectionEdit, setSectionEdit] = useState<
    { readonly start: number; readonly end: number; readonly heading: string; readonly text: string } | undefined
  >(undefined);
  const [error, setError] = useState<string>();
  const [editMode, setEditMode] = useState<EditMode>("code");
  const [isEditing, setIsEditing] = useState(false);
  const [navCollapsed, setNavCollapsed] = useState(readStoredNavCollapsed);
  const [navWidth, setNavWidth] = useState(readStoredNavWidth);
  const [moveDialogPath, setMoveDialogPath] = useState<string | undefined>(undefined);
  const [loadState, setLoadState] = useState<LoadState>("loading");
  const [loadedPaths, setLoadedPaths] = useState<ReadonlySet<string>>(new Set());
  const [navigationReady, setNavigationReady] = useState(false);
  const [pageList, setPageList] = useState<WikiPageSummary[]>([]);
  const [saveError, setSaveError] = useState<string>();
  // Why a tick in the page view was not saved, shown above the page.
  const [taskListNotice, setTaskListNotice] = useState<string>();
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [subPages, setSubPages] = useState<readonly WikiSubPage[]>([]);
  const [wikis, setWikis] = useState<WikiSummary[]>([]);
  const [pageMeta, setPageMeta] = useState<WikiPageMeta>();
  const [pageChange, setPageChange] = useState<WikiPageChange>();
  const [pageChangeLoading, setPageChangeLoading] = useState(false);
  const [comments, setComments] = useState<readonly WikiComment[]>([]);
  const [commentsLoading, setCommentsLoading] = useState(false);
  const [commentsError, setCommentsError] = useState<string>();
  const [commentSubmitting, setCommentSubmitting] = useState(false);
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [linkedWorkItems, setLinkedWorkItems] = useState<LinkedWorkItemsResult>(NO_LINKED_WORK_ITEMS);
  const [linkedWorkItemsLoading, setLinkedWorkItemsLoading] = useState(false);
  const [linkedWorkItemsError, setLinkedWorkItemsError] = useState<string>();
  const [linkedWorkItemsOpen, setLinkedWorkItemsOpen] = useState(false);
  const [splitRatio, setSplitRatio] = useState(56);
  // Ties the split view's panes together. Inert outside split mode.
  const splitScroll = useSplitScrollSync(editMode === "splitCode");
  // Non-empty means the nav rail is showing search results instead of the tree.
  const [treeFilter, setTreeFilter] = useState("");
  // The wiki repository's Git clone URL, resolved from the repository rather
  // than taken from the wiki's web URL (see getRepositoryCloneUrl). Undefined
  // until it resolves, or when this host cannot determine one.
  const [cloneUrl, setCloneUrl] = useState<string>();
  // The wiki list's own progress, separate from the page's: it is asked for as
  // soon as there is a client, while the route is still being read.
  // "stale" is a list kept from the last visit, shown while the fresh one loads.
  const [wikiListState, setWikiListState] = useState<"loading" | "stale" | "ready">("loading");
  const [wikiListError, setWikiListError] = useState<string>();
  // The active wiki's repository URL when the wiki list left it out (see
  // `repositoryRemoteUrlDeferred`); attachment image URLs are built from it.
  const [deferredRemoteUrl, setDeferredRemoteUrl] = useState<{ readonly wikiId: string; readonly url?: string }>();
  // Child lists the first page load is already fetching for the tree, so the
  // tree expanding to the page does not ask for them a second time.
  const pendingTreeLoadsRef = useRef<ReadonlySet<string> | undefined>(undefined);

  const hasUnsavedChangesRef = useRef(false);
  const savedNavigation = useRef<NavigationTarget | null>(null);
  const navigationServiceRef = useRef<WikiHostNavigation | undefined>(undefined);
  const contentRef = useRef<HTMLElement>(null);
  const navRef = useRef<HTMLElement>(null);
  const splitShellRef = useRef<HTMLDivElement>(null);
  // When set, the page with this path should switch into edit mode as soon as it
  // finishes loading. Used by the tree's "Edit" action and new-page creation so
  // the editor opens without a second click.
  const pendingEditPathRef = useRef<string | undefined>(undefined);
  // Always points at the current handleRenamePage so the header menu (built
  // earlier in this component) can dispatch a rename without a forward reference.
  const renamePageRef = useRef<(path: string) => void>(() => {});
  // The last page path we navigated to. Used to ignore onHashChanged events that
  // are echoes of our own setHash() calls, preventing navigation loops.
  const lastNavigatedPathRef = useRef<string | undefined>(undefined);
  // Bumped whenever the user goes to another page or wiki, so a navigation
  // service that turns up late can tell whether its route would undo that.
  const navigationCountRef = useRef(0);
  // A navigation service that arrived after the wiki loaded without one, with
  // the hash it held then; applied once the wiki is ready (see below).
  const [lateNavigation, setLateNavigation] = useState<{ readonly hash: string; readonly navigationCount: number }>();

  const wikiClient = host.wikiClient;
  const dialogs = host.dialogs;
  // Recent pages and Favourites (AB#1979), kept per person by the host.
  const bookmarks = usePageBookmarks(host.userData, activeWikiId);
  const { prune: pruneBookmarks, recordVisit, remove: removeBookmark, rename: renameBookmark } = bookmarks;
  const followClient = host.follow;
  // Gated on the capability rather than on the provider alone, so a host that
  // declares it cannot enrich work items gets no badges, query tables or linked
  // work items even if it happens to expose a provider.
  const workItemClient = capabilities.workItems ? host.workItems : undefined;
  // Gated on the capability, not just on the provider being present. Both the
  // `@` picker and mention rendering hang off this one binding, so a host that
  // says it cannot do mentions gets neither - and the flag stops being a piece
  // of documentation nothing reads.
  const identityClient = capabilities.mentions ? host.identity : undefined;
  // Undefined when the host cannot search at all (no organization context in the
  // hub). The search box still matches page titles locally then, rather than
  // failing outright.
  const searchContent = host.searchContent;
  const contentSearchUnavailableReason = host.contentSearchUnavailableReason;
  // Attachment images are fetched through the host: the hub needs an access
  // token for them, VS Code needs a webview URI for a file on disk.
  const loadImageObjectUrl = useCallback((url: string) => host.loadImageObjectUrl(url), [host]);
  const navigationCacheKey = host.navigationCacheKey;
  const activeWiki = useMemo(
    () => wikis.find((wiki) => wiki.id === activeWikiId),
    [activeWikiId, wikis]
  );
  const pageTree = useMemo(
    () => buildWikiPageTree(pageList, loadedPaths),
    [loadedPaths, pageList]
  );
  // The whole page list for the active wiki, fetched once in the background.
  //
  // The tree deliberately still loads a level at a time for the first render and
  // the first navigations: that is what keeps the hub responsive on a large wiki.
  // Once the initial load has settled, one request fetches every page path, and
  // the tree switches to that copy — after which expanding a node costs nothing,
  // and the name filter can match a page nobody has opened. Paths only, no
  // content, so the cost scales with page count rather than wiki size.
  const [allPages, setAllPages] = useState<{ pages: readonly WikiPageSummary[]; wikiId: string }>();
  // The work item form's rail: this item's linked pages rather than the tree.
  const [linkedPages, setLinkedPages] = useState<readonly LinkedWikiPage[]>([]);
  const [linkedPagesLoading, setLinkedPagesLoading] = useState(false);
  const [linkedPagesError, setLinkedPagesError] = useState<string>();
  // Whether the whole-wiki list is on its way, and why it failed if it did.
  // Only the work item rail's picker shows either: there the list *is* the
  // navigation, so "still loading" and "could not load" are different from
  // "this wiki has no other pages". The tree ignores both and stays lazy.
  const [allPagesLoading, setAllPagesLoading] = useState(false);
  const [allPagesError, setAllPagesError] = useState<string>();
  // The request in flight (or already finished) for a given wiki. A ref rather
  // than state on purpose: an in-flight flag kept in state would be a dependency
  // of the effect that sets it, so the effect would re-run, its cleanup would
  // fire, and the request it had just started would be discarded on arrival.
  const allPagesRequestRef = useRef<{ wikiId: string; promise: Promise<void> } | undefined>(undefined);

  // Switching wikis invalidates the copy; so does any edit that adds, removes or
  // moves a page, so the tree cannot keep offering a page that no longer exists.
  // Falling back to the lazy list is safe — the fetch simply runs again.
  //
  // Declared *before* the two loaders below, because effects run in declaration
  // order: an invalidation running afterwards would clear the request they had
  // just registered, and the same list would then be fetched twice.
  useEffect(() => {
    allPagesRequestRef.current = undefined;
    setAllPages(undefined);
    setAllPagesError(undefined);
  }, [activeWikiId]);

  // One fetch of the whole page list per wiki, shared by the background prefetch
  // below and by the work item rail's picker, which asks for it the moment it
  // opens rather than waiting the prefetch out.
  const loadAllPages = useCallback(async () => {
    const client = wikiClient;
    const wikiId = activeWikiId;
    if (!client || !wikiId) {
      return;
    }
    if (allPagesRequestRef.current?.wikiId === wikiId) {
      return allPagesRequestRef.current.promise;
    }

    setAllPagesLoading(true);
    setAllPagesError(undefined);
    // Tagged with the wiki it came from, so a response that arrives after the
    // user switched wikis is ignored by every consumer rather than shown.
    const promise = client
      .getAllPages(wikiId)
      .then((pages) => {
        setAllPages({ pages, wikiId });
      })
      .catch((error: unknown) => {
        // Logged rather than swallowed, because silent failure here looks like
        // a filter bug. The tree simply stays lazy, which is how it behaved
        // before the prefetch existed; only the picker says anything.
        console.warn("PowerWiki: could not load the full page list.", error);
        setAllPagesError(formatError(error));
        // Let a later attempt retry rather than pinning the failure forever.
        allPagesRequestRef.current = undefined;
      })
      .finally(() => {
        setAllPagesLoading(false);
      });

    allPagesRequestRef.current = { wikiId, promise };
    return promise;
  }, [activeWikiId, wikiClient]);

  useEffect(() => {
    if (!wikiClient || !activeWikiId || loadState !== "ready") {
      return;
    }
    if (allPagesRequestRef.current?.wikiId === activeWikiId) {
      return;
    }

    // Deferred so it competes with neither the first paint nor the first page
    // fetch; this is a background upgrade, not part of getting on screen.
    const handle = window.setTimeout(() => {
      void loadAllPages();
    }, PREFETCH_DELAY_MS);

    return () => {
      window.clearTimeout(handle);
    };
  }, [activeWikiId, loadAllPages, loadState, wikiClient]);

  // On the work item form the same list is not an upgrade, it is the feature:
  // the rail's picker is the only way to find a page there, and Add is usually
  // the first thing anyone touches. Waiting out the prefetch delay meant the
  // picker opened offering the root pages alone, with nothing to say it was
  // still filling in. Ask for it as soon as the wiki is known instead.
  useEffect(() => {
    if (capabilities.linkedPages && activeWikiId) {
      void loadAllPages();
    }
  }, [activeWikiId, capabilities.linkedPages, loadAllPages]);


  // One tree, used for browsing and filtering alike: the prefetched copy once it
  // is in memory, the lazily loaded pages until then.
  const navigationTree = useMemo(() => {
    if (!allPages || allPages.wikiId !== activeWikiId) {
      return pageTree;
    }
    const paths = new Set(allPages.pages.map((page) => page.path));
    return buildWikiPageTree(allPages.pages, paths);
  }, [activeWikiId, allPages, pageTree]);
  const filteredPageTree = useMemo(
    () => filterWikiPageTree(navigationTree, treeFilter),
    [navigationTree, treeFilter]
  );

  // Every page opened, by any route, goes to the top of Recent.
  useEffect(() => {
    if (activePage?.path) {
      recordVisit(activePage.path);
    }
  }, [activePage?.path, recordVisit]);

  // Pages deleted or renamed elsewhere drop out of Recent and Favourites once
  // the whole page list is in memory anyway: no request per entry.
  useEffect(() => {
    if (allPages && allPages.wikiId === activeWikiId && allPages.pages.length > 0) {
      pruneBookmarks(new Set(allPages.pages.map((page) => normalizeStoredPagePath(page.path))));
    }
  }, [activeWikiId, allPages, pruneBookmarks]);

  // A favourite whose page has gone shows "Page not found"; it goes from the lists.
  useEffect(() => {
    if (missingPagePath) {
      removeBookmark(missingPagePath);
    }
  }, [missingPagePath, removeBookmark]);
  const pageLinks = useMemo<readonly WikiPageLink[]>(
    () =>
      // Prefer the whole-wiki list once the background prefetch has landed.
      // `pageList` only holds what the tree has expanded, which is enough for
      // inserting a link near where you are working but not for the work item
      // rail's Add: there you are picking any page in the wiki, and most of them
      // have never been expanded.
      (allPages && allPages.wikiId === activeWikiId ? allPages.pages : pageList)
        .map((page) => ({ path: page.path, title: pageTitleFromPath(page.path) }))
        .sort((a, b) => a.path.localeCompare(b.path)),
    [activeWikiId, allPages, pageList]
  );
  const hasUnsavedChanges = Boolean(activePage && isEditing && draftContent !== activePage.content);
  // Conflict blocks left by a merge (or restored with a draft): saving is
  // blocked, and rich text is off, until the user has resolved them.
  const draftConflictCount = useMemo(
    () =>
      isEditing && activePage && mergeConflictsPending ? unresolvedConflicts(draftContent, activePage.content) : 0,
    [activePage, draftContent, isEditing, mergeConflictsPending]
  );
  useEffect(() => {
    // The rich-text editor round-trips Markdown through its own model, which
    // would mangle the marker lines; conflicts are resolved in the Markdown editor.
    if (draftConflictCount > 0 && editMode === "richText") {
      setEditMode("code");
    }
  }, [draftConflictCount, editMode]);
  // A task-list notice is about the page it was raised on.
  useEffect(() => {
    setTaskListNotice(undefined);
  }, [activePage?.path, activeWikiId]);
  // Async because the confirmation belongs to the host: a VS Code webview
  // cannot open a browser modal, so it asks VS Code to show one instead.
  const confirmDiscardEdits = useCallback(async () => {
    return !hasUnsavedChangesRef.current || (await dialogs.confirm("Discard unsaved page edits?"));
  }, [dialogs]);
  const startEditing = useCallback(() => {
    if (!activePage) {
      return;
    }

    setDraftContent(activePage.content);
    setEditBase({ content: activePage.content, version: activePage.version });
    setMergeConflictsPending(false);
    setEditMode("code");
    setSaveError(undefined);
    setSaveState("idle");
    setIsEditing(true);
  }, [activePage]);
  // Opens the editor in suggestion mode: the same editor, but submitting posts
  // the change as a suggestion comment and never saves the page.
  const startSuggesting = useCallback(
    (anchor?: CommentAnchor) => {
      if (!activePage) {
        return;
      }

      setDraftContent(activePage.content);
      setEditBase({ content: activePage.content, version: activePage.version });
      setMergeConflictsPending(false);
      setEditMode("code");
      setSaveError(undefined);
      setSaveState("idle");
      setSuggesting({ anchor });
      setSuggestionSummary("");
      setIsEditing(true);
    },
    [activePage]
  );
  // Opens one section, by its heading's source line, in the section editor.
  const startSectionEditing = useCallback(
    (line: number) => {
      if (!activePage) {
        return;
      }
      const section = findSectionAtLine(activePage.content, line);
      if (!section) {
        return;
      }

      setDraftContent(activePage.content);
      setEditBase({ content: activePage.content, version: activePage.version });
      setMergeConflictsPending(false);
      setEditMode("code");
      setSaveError(undefined);
      setSaveState("idle");
      setSuggesting(undefined);
      setSuggestionSummary("");
      setSectionEdit({
        start: section.start,
        end: section.end,
        heading: section.title,
        // As a textarea reports it, so offsets into the value match the
        // selection; the section's own line breaks go back on when it is spliced.
        text: sectionText(activePage.content, section).replace(/\r\n?/g, "\n"),
      });
      setIsEditing(true);
    },
    [activePage]
  );
  const changeSectionText = useCallback(
    (text: string) => {
      if (!sectionEdit || !editBase) {
        return;
      }
      setSectionEdit({ ...sectionEdit, text });
      const original = editBase.content.slice(sectionEdit.start, sectionEdit.end);
      setDraftContent(spliceSection(editBase.content, sectionEdit, matchLineEndings(text, original)));
    },
    [editBase, sectionEdit]
  );
  // Leaving the editor, however it happens, ends suggestion mode and any apply.
  useEffect(() => {
    if (!isEditing) {
      setSuggesting(undefined);
      setSuggestionSummary("");
      setApplyingSuggestion(undefined);
      setSectionEdit(undefined);
    }
  }, [isEditing]);
  const cancelEditing = useCallback(async () => {
    if (!(await confirmDiscardEdits())) {
      return;
    }

    // Discarding the edit also discards its autosaved draft.
    if (activeWikiId && activePage) {
      clearDraft(activeWikiId, activePage.path);
    }
    setRecoverableDraft(undefined);
    setDraftContent(activePage?.content ?? "");
    setEditBase(undefined);
    setMergeConflictsPending(false);
    setMergeReview(undefined);
    setSaveError(undefined);
    setSaveState("idle");
    setIsEditing(false);
  }, [activePage, activeWikiId, confirmDiscardEdits]);

  useEffect(() => {
    hasUnsavedChangesRef.current = hasUnsavedChanges;
  }, [hasUnsavedChanges]);

  // Native guard for browser refresh/close/navigation (the in-app confirm only
  // covers navigation inside PowerWiki). The prompt text is browser-controlled.
  useEffect(() => {
    if (!hasUnsavedChanges) {
      return;
    }

    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [hasUnsavedChanges]);

  // Autosave the in-progress edit locally (debounced) so it survives a reload.
  useEffect(() => {
    // A suggestion is not a page edit: restoring it later as one would save it.
    if (!isEditing || suggesting || !activeWikiId || !activePage || draftContent === activePage.content) {
      return;
    }

    const wikiId = activeWikiId;
    const path = activePage.path;
    // The base goes with the draft, so a save after a reload can still merge.
    const base = editBase ?? { content: activePage.content, version: activePage.version };
    const timer = window.setTimeout(() => saveDraft(wikiId, path, draftContent, base), 800);
    return () => window.clearTimeout(timer);
  }, [activePage, activeWikiId, draftContent, editBase, isEditing, suggesting]);

  // On opening a page, surface any autosaved draft that differs from the saved
  // content; drop a stale draft that already matches.
  useEffect(() => {
    if (!activeWikiId || !activePage) {
      setRecoverableDraft(undefined);
      return;
    }

    const draft = loadDraft(activeWikiId, activePage.path);
    if (draft && draft.content !== activePage.content) {
      setRecoverableDraft(draft);
    } else {
      if (draft) {
        clearDraft(activeWikiId, activePage.path);
      }
      setRecoverableDraft(undefined);
    }
  }, [activePage, activeWikiId]);

  const restoreDraft = useCallback(() => {
    if (!recoverableDraft) {
      return;
    }

    setDraftContent(recoverableDraft.content);
    // A draft from before the base was recorded falls back to the page as
    // loaded, which is how restoring always behaved.
    setEditBase(recoverableDraft.base ?? (activePage ? { content: activePage.content, version: activePage.version } : undefined));
    setMergeConflictsPending(
      unresolvedConflicts(recoverableDraft.content, recoverableDraft.base?.content ?? activePage?.content ?? "") > 0
    );
    setEditMode("code");
    setSaveError(undefined);
    setSaveState("idle");
    setIsEditing(true);
    setRecoverableDraft(undefined);
  }, [activePage, recoverableDraft]);

  const discardDraft = useCallback(() => {
    if (activeWikiId && activePage) {
      clearDraft(activeWikiId, activePage.path);
    }
    setRecoverableDraft(undefined);
  }, [activePage, activeWikiId]);

  useEffect(() => {
    setDraftContent(activePage?.content ?? "");
    setEditBase(undefined);
    setMergeConflictsPending(false);
    setMergeReview(undefined);
    setIsEditing(false);
    setSaveError(undefined);
    setSaveState("idle");
    setAiSetupOpen(false);
    setReviewOpen(false);
  }, [activePage?.path]);

  // Runs after the reset effect above (declaration order matters): if this page
  // was opened via an "Edit" request, drop straight into the editor.
  useEffect(() => {
    if (activePage && pendingEditPathRef.current === activePage.path) {
      pendingEditPathRef.current = undefined;
      setDraftContent(activePage.content);
      setEditBase({ content: activePage.content, version: activePage.version });
      setMergeConflictsPending(false);
      setEditMode("code");
      setSaveError(undefined);
      setSaveState("idle");
      setIsEditing(true);
    }
  }, [activePage]);

  // Loads a page's raw Markdown for export (may be a page other than the active one).
  const loadPageContent = useCallback(
    async (path: string): Promise<string> => {
      if (!wikiClient || !activeWikiId) {
        return "";
      }
      const page = await wikiClient.getPage(activeWikiId, path);
      return page.content;
    },
    [activeWikiId, wikiClient]
  );

  // Lists the active page's revisions from its Git history (newest first).
  const loadPageRevisions = useCallback(async (): Promise<readonly WikiPageRevision[]> => {
    if (!wikiClient || !activeWiki?.repositoryId || !pageMeta?.gitItemPath) {
      return [];
    }
    return wikiClient.getPageRevisions(activeWiki.repositoryId, pageMeta.gitItemPath, activeWiki.version);
  }, [activeWiki, pageMeta?.gitItemPath, wikiClient]);

  // Reads the page's Markdown as it was at a given revision.
  const loadRevisionContent = useCallback(
    async (revision: WikiPageRevision): Promise<string> => {
      if (!wikiClient || !activeWiki?.repositoryId) {
        throw new Error("Wiki repository unavailable.");
      }
      return wikiClient.getPageContentAtCommit(activeWiki.repositoryId, revision.gitItemPath, revision.commitId);
    },
    [activeWiki, wikiClient]
  );

  // Restoring opens the editor with the historical content as the draft, so the
  // user reviews and saves through the normal path (nothing is written blindly).
  const handleRestoreRevision = useCallback(
    (content: string) => {
      if (!activePage) {
        return;
      }
      setDraftContent(content);
      setEditBase({ content: activePage.content, version: activePage.version });
      setMergeConflictsPending(false);
      setEditMode("code");
      setSaveError(undefined);
      setSaveState("idle");
      setIsEditing(true);
    },
    [activePage]
  );

  // Returns the wiki-wide content index, rebuilding it when missing or stale.
  const ensureContentIndex = useCallback(async (): Promise<readonly IndexedWikiPage[]> => {
    if (!wikiClient || !activeWikiId) {
      return [];
    }
    const cached = contentIndexRef.current;
    if (cached && cached.wikiId === activeWikiId && Date.now() - cached.builtAt < 60000) {
      return cached.pages;
    }
    const pages = await loadAllWikiPages(wikiClient, activeWikiId);
    contentIndexRef.current = { wikiId: activeWikiId, pages, builtAt: Date.now() };
    return pages;
  }, [activeWikiId, wikiClient]);

  const invalidateContentIndex = useCallback(() => {
    contentIndexRef.current = undefined;
  }, []);

  // Query whether the current user follows the active page (parity #20).
  useEffect(() => {
    setFollowSubscriptionId(undefined);
    if (!projectId || !userId || !activeWikiId || !pageMeta?.id) {
      return;
    }

    if (!followClient) {
      return;
    }

    let cancelled = false;
    const target = { projectId, wikiId: activeWikiId, pageId: pageMeta.id, userId };
    followClient
      ?.getFollowSubscription(target)
      .then((subscriptionId) => {
        if (!cancelled) {
          setFollowSubscriptionId(subscriptionId ?? null);
        }
      })
      .catch(() => {
        // Leave as unknown: the menu entry stays disabled rather than lying.
      });
    return () => {
      cancelled = true;
    };
  }, [activeWikiId, followClient, pageMeta?.id, projectId, userId]);

  const toggleFollow = useCallback(async () => {
    if (!followClient || !projectId || !userId || !activeWikiId || !pageMeta?.id || followSubscriptionId === undefined) {
      return;
    }
    setFollowBusy(true);
    try {
      if (followSubscriptionId === null) {
        const target = { projectId, wikiId: activeWikiId, pageId: pageMeta.id, userId };
        const created = await followClient.follow(target);
        setFollowSubscriptionId(created);
      } else {
        await followClient.unfollow(followSubscriptionId);
        setFollowSubscriptionId(null);
      }
    } catch (followError: unknown) {
      void dialogs.alert(`Could not update follow: ${formatError(followError)}`);
    } finally {
      setFollowBusy(false);
    }
  }, [activeWikiId, followClient, followSubscriptionId, pageMeta?.id, projectId, userId]);

  // Lists the wiki's stored attachments (for the editor picker and the dialog).
  const listWikiAttachments = useCallback(async () => {
    if (!wikiClient || !activeWiki?.repositoryId) {
      return [];
    }
    return wikiClient.listAttachments(activeWiki.repositoryId, activeWiki.mappedPath);
  }, [activeWiki, wikiClient]);

  // After a rename/move, finds pages whose links point at the old path and asks
  // the user to update them (nothing is rewritten without confirmation).
  const scanInboundLinks = useCallback(
    async (oldPath: string, newPath: string) => {
      if (!wikiClient || !activeWikiId) {
        return;
      }
      try {
        invalidateContentIndex();
        const pages = await ensureContentIndex();
        const updates = pages
          .map((page) => ({ path: page.path, count: rewriteWikiLinks(page.content, oldPath, newPath).count }))
          .filter((update) => update.count > 0);
        if (updates.length > 0) {
          setLinkUpdatePlan({ oldPath, newPath, updates });
        }
      } catch {
        // Best-effort: a failed scan should never block the move itself.
      }
    },
    [activeWikiId, ensureContentIndex, invalidateContentIndex, wikiClient]
  );

  // Resolves a Markdown image reference to raw bytes for embedding in an export.
  const loadExportImage = useCallback(
    async (src: string, pagePath: string): Promise<ExportImage | null> => {
      if (!src) {
        return null;
      }
      try {
        if (HAS_SCHEME.test(src) || src.startsWith("//")) {
          const response = await fetch(src.startsWith("//") ? `https:${src}` : src);
          if (!response.ok) {
            return null;
          }
          return await toExportImage(new Uint8Array(await response.arrayBuffer()), src);
        }
        if (!wikiClient || !activeWiki?.repositoryId) {
          return null;
        }
        const wikiPath = resolveWikiImagePath(src, pagePath);
        if (!wikiPath) {
          return null;
        }
        const repoPath = joinRepositoryPath(activeWiki.mappedPath, wikiPath);
        const bytes = await wikiClient.getItemBytes(activeWiki.repositoryId, repoPath);
        return await toExportImage(new Uint8Array(bytes), wikiPath);
      } catch {
        return null;
      }
    },
    [activeWiki, wikiClient]
  );

  // A wiki can carry a house Word template so every export from the project
  // looks the same instead of depending on who ran it. Having none is the
  // normal case, so a miss here is not an error worth surfacing.
  const loadProjectWordTemplate = useCallback(async (): Promise<ArrayBuffer | null> => {
    if (!wikiClient || !activeWiki?.repositoryId) {
      return null;
    }
    try {
      const repoPath = joinRepositoryPath(activeWiki.mappedPath, PROJECT_TEMPLATE_WIKI_PATH);
      return await wikiClient.getItemBytes(activeWiki.repositoryId, repoPath);
    } catch {
      return null;
    }
  }, [activeWiki, wikiClient]);

  const applySplitRatioFromPointer = useCallback((clientX: number) => {
    const shell = splitShellRef.current;
    if (!shell) {
      return;
    }

    const rect = shell.getBoundingClientRect();
    if (rect.width <= 0) {
      return;
    }

    const relative = ((clientX - rect.left) / rect.width) * 100;
    const clamped = Math.max(20, Math.min(80, relative));
    setSplitRatio(clamped);
  }, []);

  const startSplitResize = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();

    const onPointerMove = (moveEvent: PointerEvent) => {
      applySplitRatioFromPointer(moveEvent.clientX);
    };

    const stopPointerTracking = () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", stopPointerTracking);
    };

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", stopPointerTracking);
  }, [applySplitRatioFromPointer]);

  // Drag the rail's right edge to widen it; double-click the handle to reset.
  const startNavResize = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();

    const onPointerMove = (moveEvent: PointerEvent) => {
      const left = navRef.current?.getBoundingClientRect().left;
      if (left === undefined) {
        return;
      }
      setNavWidth(clampNavWidth(moveEvent.clientX - left));
    };

    const stopPointerTracking = () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", stopPointerTracking);
    };

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", stopPointerTracking);
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(NAV_COLLAPSED_KEY, String(navCollapsed));
    } catch {
      // As for the width: the choice simply resets next session.
    }
  }, [navCollapsed]);

  // The drawer: modal while open, and it closes once a page is chosen - by a
  // tree link (the aside's onClick below), Escape, a press outside it, or the
  // page changing to another (Back, say). Not when the first page finishes
  // loading: see useCloseOnPageChange.
  const navDrawerOpen = Boolean(navDrawer?.open);
  // The host passes a new navDrawer object on every render; close through a ref
  // so this callback, and the effects that hold it, stay the same.
  const navDrawerOpenChangeRef = useRef(navDrawer?.onOpenChange);
  navDrawerOpenChangeRef.current = navDrawer?.onOpenChange;
  const closeNavDrawer = useCallback(() => navDrawerOpenChangeRef.current?.(false), []);
  useDrawerFocus({ drawerRef: navRef, onClose: closeNavDrawer, open: navDrawerOpen, triggerRef: navDrawer?.triggerRef });
  useCloseOnPageChange(activePage?.path, closeNavDrawer);

  useEffect(() => {
    try {
      window.localStorage.setItem(NAV_WIDTH_KEY, String(navWidth));
    } catch {
      // Storage may be unavailable — the width simply resets next session.
    }
  }, [navWidth]);

  const bookmarksAvailable = bookmarks.available;
  // Needs your review reads comments, and the pages to look at come from Recent
  // and Favourites: both are needed.
  const reviewAvailable = capabilities.comments && bookmarksAvailable;

  /**
   * Shares the page on screen (AB#1981): the share sheet where the frame
   * allows one, otherwise Copy link, always with the `?route=` link that
   * survives sign-in. Runs straight from the tap, so the browser still counts
   * it as one when it shares or copies.
   */
  const sharePageLinkUrl = useCallback(
    (path: string) =>
      capabilities.permalinks ? host.buildPageUrl(buildNavigationHash(activeWiki, path, wikis)) : undefined,
    [activeWiki, capabilities.permalinks, host, wikis]
  );
  const shareActivePage = useCallback(async () => {
    const url = activePage ? sharePageLinkUrl(activePage.path) : undefined;
    if (!activePage || !url) {
      return;
    }
    const outcome = await sharePageLink({ title: pageTitleFromPath(activePage.path), url });
    if (outcome === "copied") {
      setShareNotice("Link copied");
    } else if (outcome === "failed") {
      // Nothing could reach the clipboard: offer the link to copy by hand.
      await dialogs.prompt("Copy this link to the page:", url);
    }
  }, [activePage, dialogs, sharePageLinkUrl]);

  useEffect(() => {
    if (!shareNotice) {
      return;
    }
    const timer = window.setTimeout(() => setShareNotice(undefined), 3000);
    return () => window.clearTimeout(timer);
  }, [shareNotice]);
  const activeIsFavourite = activePage ? bookmarks.isFavourite(activePage.path) : false;
  const toggleFavourite = bookmarks.toggleFavourite;

  useEffect(() => {
    if (!activePage) {
      onHeaderMenuActionsChange?.([]);
      return;
    }

    const shareUrl = sharePageLinkUrl(activePage.path);
    const actions: HeaderMenuAction[] = [
      {
        id: isEditing ? "cancel-edit" : "edit-page",
        label: isEditing ? "Cancel edit" : "Edit page",
        onClick: isEditing ? cancelEditing : startEditing,
      },
      ...(capabilities.comments && pageMeta?.id
        ? [
            {
              id: "suggest-edit",
              label: "Suggest edit",
              disabled: isEditing,
              onClick: () => startSuggesting(),
            },
          ]
        : []),
      {
        id: "rename",
        label: "Rename page",
        disabled: isEditing,
        onClick: () => renamePageRef.current(activePage.path),
      },
      ...(shareUrl
        ? [
            {
              id: "share",
              label: shareMenuLabel(chooseShareMethod(browserShareEnvironment(), { title: pageTitleFromPath(activePage.path), url: shareUrl })),
              onClick: () => void shareActivePage(),
            },
          ]
        : []),
      {
        id: "history",
        label: "History",
        disabled: isEditing,
        onClick: () => setHistoryOpen(true),
      },
      {
        id: "attachments",
        label: "Attachments…",
        disabled: isEditing,
        onClick: () => setAttachmentsOpen(true),
      },
      {
        id: "export",
        label: "Export…",
        disabled: isEditing,
        onClick: () => setExportOpen(true),
      },
      {
        id: "ai-setup",
        label: "Use with AI assistants…",
        disabled: isEditing,
        onClick: () => setAiSetupOpen(true),
      },
    ];

    // A favourite shows at the top of the phone's Pages sheet (AB#1979), for
    // this person, wherever they open the wiki next.
    if (bookmarksAvailable) {
      actions.splice(actions.findIndex((action) => action.id === "rename"), 0, {
        id: "favourite",
        label: activeIsFavourite ? "Remove from favourites" : "Add to favourites",
        onClick: () => toggleFavourite(activePage.path),
      });
    }

    // Open suggestions and unanswered threads on the pages read lately. On a
    // phone this menu is also the bottom bar's More, and the Pages sheet has it.
    if (reviewAvailable) {
      actions.splice(actions.findIndex((action) => action.id === "rename"), 0, {
        id: "review",
        label: "Needs your review",
        disabled: isEditing,
        onClick: () => setReviewOpen(true),
      });
    }

    // Handing the wiki over to VS Code. Only offered from the hub — inside VS
    // Code the user is already there — and the clone entry needs the wiki's
    // repository URL, which an on-prem or unusual host may not report.
    if (capabilities.vsCodeHandoff) {
      // Only once a real clone URL is known: an entry that hands git a URL it
      // cannot clone is worse than no entry.
      if (cloneUrl) {
        actions.push({
          id: "clone-in-vscode",
          label: "Clone wiki in VS Code",
          onClick: () =>
            host.openExternal(`vscode://vscode.git/clone?url=${encodeURIComponent(cloneUrl)}`),
        });
      }

      actions.push({
        id: "install-vscode-extension",
        label: "Install the VS Code extension",
        onClick: () => host.openExternal(VS_CODE_EXTENSION_URL),
      });
    }

    // Following is a notification subscription held by the service, so it only
    // exists in the hub. Omit the entry rather than showing one that fails.
    if (capabilities.follow) {
      actions.splice(actions.findIndex((action) => action.id === "history") + 1, 0, {
        id: "follow",
        label: followSubscriptionId ? "Unfollow page" : "Follow page",
        disabled: isEditing || followBusy || followSubscriptionId === undefined,
        onClick: () => void toggleFollow(),
      });
    }

    onHeaderMenuActionsChange?.(actions);

    return () => {
      onHeaderMenuActionsChange?.([]);
    };
  }, [activeIsFavourite, activePage, bookmarksAvailable, cancelEditing, capabilities.comments, capabilities.follow, capabilities.vsCodeHandoff, cloneUrl, followBusy, followSubscriptionId, host, isEditing, onHeaderMenuActionsChange, pageMeta?.id, reviewAvailable, shareActivePage, sharePageLinkUrl, startEditing, startSuggesting, toggleFavourite, toggleFollow]);

  // Resolve the clone URL once per wiki, not per menu open.
  useEffect(() => {
    const repositoryId = activeWiki?.repositoryId;
    if (!capabilities.vsCodeHandoff || !wikiClient || !repositoryId) {
      setCloneUrl(undefined);
      return;
    }

    let cancelled = false;
    setCloneUrl(undefined);
    wikiClient
      .getRepositoryCloneUrl(repositoryId)
      .then((url) => {
        if (!cancelled) {
          setCloneUrl(url);
        }
      })
      .catch(() => {
        // Leave it unset; the action simply is not offered.
      });

    return () => {
      cancelled = true;
    };
  }, [activeWiki?.repositoryId, capabilities.vsCodeHandoff, wikiClient]);

  // Loads a page by path, trying hyphen/space variants, and (optionally) syncs
  // the URL hash. This is the single entry point for all navigation:
  // tree clicks, in-page links, deep links, and browser back/forward.
  const loadPageByPath = useCallback(
    async (rawPath: string, updateHash: boolean, anchor?: string): Promise<boolean> => {
      if (!wikiClient || !activeWikiId) {
        return false;
      }

      navigationCountRef.current += 1;
      setLoadState("loading");
      setError(undefined);

      for (const candidate of pagePathCandidates(rawPath)) {
        try {
          const page = await wikiClient.getPage(activeWikiId, candidate);
          setActivePage(page);
          setMissingPagePath(undefined);
          // Scroll to the anchor if one was requested, otherwise clear any stale
          // anchor from a previous page.
          setActiveAnchor(anchor);
          setLoadState("ready");
          lastNavigatedPathRef.current = page.path;
          if (updateHash) {
            const pageHash = buildNavigationHash(activeWiki, page.path, wikis);
            setNavigationHash(navigationServiceRef.current, anchor ? withHashAnchor(pageHash, anchor) : pageHash);
          }
          return true;
        } catch {
          // Try the next candidate.
        }
      }

      // Say so in the content area, keeping the tree, rather than replacing the
      // whole wiki with an error. The address shows what was asked for, so Back
      // returns to the page the link was on.
      const missingPath = normalizePagePath(rawPath);
      setActivePage(undefined);
      setActiveAnchor(undefined);
      setMissingPagePath(missingPath);
      setLoadState("ready");
      lastNavigatedPathRef.current = missingPath;
      if (updateHash) {
        setNavigationHash(navigationServiceRef.current, buildNavigationHash(activeWiki, missingPath, wikis));
      }
      return false;
    },
    [activeWiki, activeWikiId, wikiClient, wikis]
  );

  const handleConfirmLinkUpdates = useCallback(async () => {
    const plan = linkUpdatePlan;
    if (!plan || !wikiClient || !activeWikiId) {
      return;
    }
    setLinkUpdateBusy(true);
    const failures: string[] = [];
    try {
      for (const update of plan.updates) {
        try {
          const page = await wikiClient.getPage(activeWikiId, update.path);
          const rewritten = rewriteWikiLinks(page.content, plan.oldPath, plan.newPath);
          if (rewritten.count > 0) {
            await wikiClient.savePage(activeWikiId, { ...page, content: rewritten.content });
          }
        } catch {
          failures.push(update.path);
        }
      }
      invalidateContentIndex();
      // Refresh the active page if its content was just rewritten.
      if (activePage && plan.updates.some((update) => update.path === activePage.path)) {
        await loadPageByPath(activePage.path, false);
      }
      if (failures.length > 0) {
        await dialogs.alert(`Could not update links on: ${failures.join(", ")}`);
      }
    } finally {
      setLinkUpdateBusy(false);
      setLinkUpdatePlan(undefined);
    }
  }, [activePage, activeWikiId, invalidateContentIndex, linkUpdatePlan, loadPageByPath, wikiClient]);

  // Absolute, shareable Azure DevOps deep link to a heading on the current page.
  const buildHeadingUrl = useCallback(
    (slug: string): string | undefined => {
      if (!activePage) {
        return undefined;
      }

      if (!capabilities.permalinks) {
        return undefined;
      }

      return host.buildPageUrl(buildNavigationHash(activeWiki, activePage.path, wikis), slug);
    },
    [activePage, activeWiki, capabilities.permalinks, host, wikis]
  );

  // Absolute, shareable Azure DevOps URL for a page a link in the preview points
  // at, given the path as resolved from the link (still percent-encoded) and
  // the heading the link names, if any.
  const buildPageLinkUrl = useCallback(
    (linkPath: string, anchor?: string): string | undefined => {
      if (!capabilities.permalinks) {
        return undefined;
      }

      // The route hash is decoded once on load, which would turn a `%2D` (a
      // hyphen that is really a hyphen, not a space) into a plain one and send
      // the link to the wrong page. Escape the escape so it survives, the same
      // way a click hands the encoded path to pagePathCandidates.
      const routePath = linkPath.replace(/%2D/gi, "%252D");
      return host.buildPageUrl(buildNavigationHash(activeWiki, routePath, wikis), anchor);
    },
    [activeWiki, capabilities.permalinks, host, wikis]
  );

  // Clicking a heading permalink scrolls to it and reflects the anchor in the
  // route, so the URL stays shareable and back/forward restores the position.
  const handleHeadingLinkActivated = useCallback(
    (slug: string): void => {
      if (!activePage) {
        return;
      }

      setActiveAnchor(slug);
      setNavigationHash(
        navigationServiceRef.current,
        withHashAnchor(buildNavigationHash(activeWiki, activePage.path, wikis), slug)
      );
    },
    [activePage, activeWiki, wikis]
  );
  // Handles URL hash changes that originate outside our own navigation:
  // browser back/forward, or the user editing the URL. Kept in a ref so the
  // once-registered onHashChanged listener always sees current state.
  const hashChangeHandlerRef = useRef<(hash: string) => void>(() => {});
  hashChangeHandlerRef.current = (hash: string) => {
    const parsed = parseNavigationHash(hash);
    if (!parsed) {
      return;
    }

    const targetWikiId = findNavigationWikiId(parsed, wikis) ?? activeWikiId;
    if (!targetWikiId) {
      return;
    }

    void (async () => {
    if (!(await confirmDiscardEdits())) {
      return;
    }

    // A different (known) wiki was requested via the URL — switch to it and let
    // the page-load effect restore the requested page.
    if (targetWikiId !== activeWikiId) {
      savedNavigation.current = parsed;
      setActiveWikiId(targetWikiId);
      return;
    }

    // Ignore echoes of our own setHash() call — but still honor a new anchor on
    // the same page (e.g. the user pasted a deep link to another heading).
    if (parsed.pagePath === lastNavigatedPathRef.current) {
      if (parsed.anchor) {
        setActiveAnchor(parsed.anchor);
      }
      return;
    }

    void loadPageByPath(parsed.pagePath, false, parsed.anchor);
    })();
  };

  useEffect(() => {
    let cancelled = false;

    const listen = (navService: WikiHostNavigation) => {
      navService.onHashChanged((changedHash) => {
        hashChangeHandlerRef.current(changedHash);
      });
    };

    async function initNavigation() {
      const fallbackHash = window.location.hash;
      const navService = await host.getNavigation().catch(() => undefined);
      if (cancelled) return;
      if (navService) {
        const hash = await readHostHash(navService);
        if (cancelled) return;
        navigationServiceRef.current = navService;
        savedNavigation.current = parseNavigationHash(hash) ?? parseNavigationHash(fallbackHash) ?? null;
        listen(navService);
        setNavigationReady(true);
        return;
      }

      savedNavigation.current = parseNavigationHash(fallbackHash) ?? null;
      setNavigationReady(true);

      // The host may still deliver its navigation service, only later than it
      // was waited for (a slow cold load). Ask once more; a host that has none
      // answers straight away. If it arrives, take it over, so routes and Back
      // work for the rest of the session, and apply the route it holds unless
      // the user has already gone somewhere.
      const navigationCount = navigationCountRef.current;
      const lateService = await host.getNavigation().catch(() => undefined);
      if (cancelled || !lateService) return;
      const hash = await readHostHash(lateService);
      if (cancelled) return;
      navigationServiceRef.current = lateService;
      listen(lateService);
      setLateNavigation({ hash, navigationCount });
    }
    void initNavigation();
    return () => {
      cancelled = true;
    };
  }, [host]);

  // Applies the route of a navigation service that arrived late, once the wiki
  // it names has loaded.
  useEffect(() => {
    if (!lateNavigation || loadState !== "ready" || !activeWikiId) {
      return;
    }
    setLateNavigation(undefined);

    const navService = navigationServiceRef.current;
    const parsed = parseNavigationHash(lateNavigation.hash);
    const userMoved = navigationCountRef.current !== lateNavigation.navigationCount || isEditing;
    if (parsed && !userMoved && parsed.pagePath !== lastNavigatedPathRef.current) {
      const targetWikiId = findNavigationWikiId(parsed, wikis) ?? activeWikiId;
      if (targetWikiId !== activeWikiId) {
        savedNavigation.current = parsed;
        setActiveWikiId(targetWikiId);
      } else {
        void loadPageByPath(parsed.pagePath, true, parsed.anchor);
      }
      return;
    }

    const anchor = parsed && !userMoved && parsed.pagePath === lastNavigatedPathRef.current ? parsed.anchor : undefined;
    if (anchor) {
      setActiveAnchor(anchor);
    }

    // Otherwise the page on screen stays, and the address is brought into line
    // with it now that there is a host to write it to.
    if (activePage) {
      const pageHash = buildNavigationHash(activeWiki, activePage.path, wikis);
      setNavigationHash(navService, anchor ? withHashAnchor(pageHash, anchor) : pageHash);
      try {
        navService?.setDocumentTitle(pageTitleFromPath(activePage.path));
      } catch {
        // Non-fatal: leave the host-managed title unchanged.
      }
    }
  }, [activePage, activeWiki, activeWikiId, isEditing, lateNavigation, loadPageByPath, loadState, wikis]);

  // Reflect the active page's name in the host browser tab. The extension runs
  // in a cross-origin iframe, so setting document.title here has no effect on
  // the tab — the host navigation service is the only way to update it.
  useEffect(() => {
    if (!navigationReady || !activePage) {
      return;
    }
    try {
      navigationServiceRef.current?.setDocumentTitle(pageTitleFromPath(activePage.path));
    } catch {
      // Non-fatal: leave the host-managed title unchanged.
    }
  }, [navigationReady, activePage]);

  // The content area scrolls and persists across navigation (it lives outside
  // the per-page ErrorBoundary), so reset it to the top when moving to a
  // different page. Keyed on the path, so saving the same page keeps the scroll;
  // a deep-link anchor scroll runs afterward and takes precedence.
  useEffect(() => {
    if (contentRef.current) {
      contentRef.current.scrollTop = 0;
    }
  }, [activePage?.path]);

  // The wiki list does not depend on the route, so it is asked for at once,
  // while the host is still handing over its navigation service. A list kept
  // from the last visit is used meanwhile (stale-while-revalidate); the fresh
  // one replaces it only if it says something different.
  useEffect(() => {
    if (!wikiClient) {
      return;
    }

    let cancelled = false;
    const cached = navigationCacheKey ? readCachedWikis(navigationCacheKey) : undefined;
    setWikiListError(undefined);
    if (cached) {
      setWikis(cached);
      setWikiListState("stale");
    } else {
      setWikiListState("loading");
    }

    wikiClient.getWikis().then(
      (fresh) => {
        if (cancelled) {
          return;
        }
        if (navigationCacheKey) {
          writeCachedWikis(navigationCacheKey, fresh);
        }
        setWikis((current) => (sameWikis(current, fresh) ? current : fresh));
        setWikiListState("ready");
      },
      (loadError: unknown) => {
        if (cancelled) {
          return;
        }
        // With a kept list on screen, carry on with it: if the service is
        // really unreachable the page requests say so.
        if (!cached) {
          setWikiListError(formatError(loadError));
        }
        setWikiListState("ready");
      }
    );

    return () => { cancelled = true; };
  }, [navigationCacheKey, wikiClient]);

  // Chooses the wiki once the route is known: the one the route names, else the
  // first. A wiki already open stays open while it is still in the list.
  useEffect(() => {
    if (!navigationReady) {
      return;
    }

    if (!wikiClient) {
      setLoadState("failed");
      setError("PowerWiki needs an Azure DevOps project context.");
      return;
    }

    if (wikiListError) {
      setLoadState("failed");
      setError(wikiListError);
      return;
    }

    if (wikiListState === "loading") {
      return;
    }

    if (wikis.length === 0) {
      setLoadState("ready");
      return;
    }

    if (activeWikiId && wikis.some((wiki) => wiki.id === activeWikiId)) {
      return;
    }

    const saved = savedNavigation.current;
    const savedWikiId = findNavigationWikiId(saved, wikis);
    // A route naming a wiki the kept list does not have (one created since)
    // waits for the fresh list rather than opening the page in the wrong wiki.
    if (saved && (saved.wikiId || saved.wikiName) && !savedWikiId && wikiListState === "stale") {
      return;
    }
    setActiveWikiId(savedWikiId ?? wikis[0]?.id);
  }, [activeWikiId, navigationReady, wikiClient, wikiListError, wikiListState, wikis]);

  // Read through refs by the page load below, so a fresh wiki list that only
  // differs in detail does not reload the page on screen.
  const wikisRef = useRef(wikis);
  wikisRef.current = wikis;
  const activeWikiRef = useRef(activeWiki);
  activeWikiRef.current = activeWiki;
  const activeWikiKnown = Boolean(activeWiki);

  useEffect(() => {
    if (!wikiClient || !activeWikiId || !activeWikiKnown) {
      return;
    }

    let cancelled = false;
    const client = wikiClient;
    const wikiId = activeWikiId;
    const cacheKey = navigationCacheKey;

    async function loadPages() {
      setLoadState("loading");
      setError(undefined);
      setActivePage(undefined);
      setMissingPagePath(undefined);
      // The tree kept from the last visit stands in while the fresh one loads.
      const cachedTree = cacheKey ? readCachedPageTree(cacheKey, wikiId) : undefined;
      setPageList(cachedTree ? [...cachedTree.pages] : []);
      setLoadedPaths(new Set(cachedTree?.loadedPaths ?? []));

      try {
        const wikisNow = wikisRef.current;
        const wikiNow = activeWikiRef.current;
        const saved = savedNavigation.current;
        const savedInThisWiki = navigationTargetsWiki(saved, wikiId, wikisNow);
        const savedPath = savedInThisWiki ? saved?.pagePath : undefined;
        const savedAnchor = savedInThisWiki ? saved?.anchor : undefined;
        savedNavigation.current = null;
        const requestedCandidates = savedPath ? pagePathCandidates(savedPath) : [];

        // Everything below is asked for at once; each request is a round trip,
        // and none of these needs another's answer to be asked.
        //
        // The tree's lists for the ancestors of the page the route names, on
        // its most likely reading. Checked against the page that loads.
        const treeRequests = new Map<string, Promise<WikiPageSummary[]>>();
        const requestTreeLists = (paths: readonly string[]) => {
          for (const path of paths) {
            if (!treeRequests.has(path)) {
              treeRequests.set(path, client.getChildPages(wikiId, path).catch(() => []));
            }
          }
          pendingTreeLoadsRef.current = new Set(treeRequests.keys());
        };
        if (requestedCandidates[0]) {
          requestTreeLists(ancestorPaths(normalizePagePath(requestedCandidates[0])));
        }
        // Attachment images need the repository's URL, which the wiki list may
        // have left out; ask now so the page does not wait for it afterwards.
        const remoteUrlRequest =
          wikiNow?.repositoryRemoteUrlDeferred && wikiNow.repositoryId
            ? client.getRepositoryCloneUrl(wikiNow.repositoryId).catch(() => undefined)
            : undefined;

        // On the work item form the landing page is the work item's first linked
        // page, not the wiki's home page: the tab exists to show this item's
        // documentation. It has to be resolved here rather than corrected
        // afterwards — this effect sets the active page, so anything that
        // navigated in parallel would simply be overwritten by it.
        const linkedTarget =
          capabilities.linkedPages && host.linkedPages
            ? host.linkedPages.list().then((links) => links[0]?.path, () => undefined)
            : undefined;

        // Resolve the initial/deep-linked page, trying hyphen/space variants.
        // A deep link to a page that is not there shows "Page not found" and
        // keeps the address; landing on the home page instead made a broken or
        // outdated link look as if it had worked.
        //
        // The home page fallback is deliberately *not* taken on the work item
        // form. A work item with nothing linked has no wiki page to show, and
        // landing on the wiki home page there says the opposite of the truth: it
        // looks like documentation for this item when it is just the front of
        // the wiki, with nothing on screen to say so. The content area shows how
        // to link a page instead (see the linkedPages branch in the render).
        const result = await loadInitialPage(client, {
          wikiId,
          requestedCandidates,
          preferredPath: linkedTarget,
          chooseHome: capabilities.linkedPages ? undefined : chooseInitialPage,
          cachedRootPages: cachedTree ? cachedRootPages(cachedTree) : undefined,
        });
        const remoteUrl = await remoteUrlRequest;

        if (cancelled) return;

        const initialPage = result.page;
        const missingPath = result.requestedPageMissing && savedPath ? normalizePagePath(savedPath) : undefined;
        const ancestors = initialPage ? ancestorPaths(normalizePagePath(initialPage.path)) : [];
        requestTreeLists(ancestors);

        if (remoteUrlRequest) {
          setDeferredRemoteUrl({ wikiId, url: remoteUrl });
        }
        // The page goes on screen now; the tree's lists follow.
        if (!cachedTree) {
          setPageList(result.rootPages);
          setLoadedPaths(new Set(["/"]));
        }
        setActivePage(initialPage);
        setActiveAnchor(initialPage ? savedAnchor : undefined);
        setMissingPagePath(missingPath);
        setHomePagePath(result.homePath);
        setLoadState("ready");

        const wikiForHash = activeWikiRef.current;
        if (initialPage) {
          lastNavigatedPathRef.current = initialPage.path;
          // Keep a deep link's heading in the address, so the URL copied from
          // it still opens at that heading.
          const pageHash = buildNavigationHash(wikiForHash, initialPage.path, wikisRef.current);
          setNavigationHash(navigationServiceRef.current, savedAnchor ? withHashAnchor(pageHash, savedAnchor) : pageHash);
        } else if (missingPath) {
          // Written back so the address carries the route in its sign-in-safe
          // form too; the hash itself is unchanged.
          lastNavigatedPathRef.current = missingPath;
          setNavigationHash(navigationServiceRef.current, buildNavigationHash(wikiForHash, missingPath, wikisRef.current));
        }

        // Every list asked for, including a guess that turned out to be another
        // reading of the path: a list for a path that does not exist is empty.
        const treePaths = Array.from(treeRequests.keys());
        const treeLists = await Promise.all(treePaths.map((path) => treeRequests.get(path)!));
        if (cancelled) return;
        pendingTreeLoadsRef.current = undefined;
        setPageList(mergePageLists(result.rootPages, ...treeLists));
        setLoadedPaths(new Set(["/", ...treePaths]));
      } catch (loadError: unknown) {
        if (!cancelled) {
          pendingTreeLoadsRef.current = undefined;
          setLoadState("failed");
          setError(formatError(loadError));
        }
      }
    }

    void loadPages();
    return () => {
      cancelled = true;
      pendingTreeLoadsRef.current = undefined;
    };
    // The wiki list and the active wiki's details are read through refs: only
    // a different wiki, or a client, loads the page again.
  }, [activeWikiId, activeWikiKnown, capabilities.linkedPages, host.linkedPages, navigationCacheKey, wikiClient]);

  // The editors are a chunk of their own (onDemandPanels.tsx). Fetch it once
  // a page has been on screen a while, so the first Edit does not wait for it
  // and nothing before the first page competes with it.
  const pageShown = loadState === "ready" && Boolean(activePage);
  useEffect(() => {
    if (!pageShown) {
      return;
    }
    const handle = window.setTimeout(preloadEditors, EDITOR_PRELOAD_DELAY_MS);
    return () => window.clearTimeout(handle);
  }, [pageShown]);

  // Keeps the tree as it stands for the next visit, once the first load has
  // settled. Debounced, because expanding a branch changes it several times.
  useEffect(() => {
    if (!navigationCacheKey || !activeWikiId || loadState !== "ready" || pendingTreeLoadsRef.current || pageList.length === 0) {
      return;
    }
    const cacheKey = navigationCacheKey;
    const wikiId = activeWikiId;
    const handle = window.setTimeout(() => {
        writeCachedPageTree(cacheKey, wikiId, { pages: pageList, loadedPaths });
    }, 500);
    return () => window.clearTimeout(handle);
  }, [activeWikiId, loadState, loadedPaths, navigationCacheKey, pageList]);

  useEffect(() => {
    if (loadState === "loading" && !activePage) {
      onPageTitleChange?.("Loading wiki");
      return;
    }

    onPageTitleChange?.(activePage ? pageTitle(activePage.path) : missingPagePath ? "Page not found" : undefined);
  }, [activePage, loadState, missingPagePath, onPageTitleChange]);

  // The two drawers share one grid column, so opening either closes the other.
  // Narrowing the page to fit both would make the thing you came to read the
  // smallest part of the screen.
  const openComments = useCallback(() => {
    setCommentsOpen((open) => !open);
    setLinkedWorkItemsOpen(false);
  }, []);

  const openLinkedWorkItems = useCallback(() => {
    setLinkedWorkItemsOpen((open) => !open);
    setCommentsOpen(false);
  }, []);

  // Opens (never toggles) the comments drawer: a passage was clicked, or a
  // comment on one was just posted.
  const showComments = useCallback(() => {
    setCommentsOpen(true);
    setLinkedWorkItemsOpen(false);
  }, []);

  // Below the wide layout the drawers lie over the page (a full sheet on a
  // phone), so one left open would hide the next page entirely. Close them when
  // the page changes there; docked beside the page, they stay open as before.
  const layoutMode = useLayoutMode();
  // Phones get an edit button on each heading (AB#1982); see sectionEditAvailability.
  const coarsePointer = useCoarsePointer();
  const canEditSections = sectionEditingAvailable(layoutMode, coarsePointer) && Boolean(wikiClient && activeWikiId);
  const sectionEditing = useMemo(
    () =>
      canEditSections && activePage && !isEditing
        ? { lines: new Set(findPageSections(activePage.content).map((section) => section.line)), onEdit: startSectionEditing }
        : undefined,
    [activePage, canEditSections, isEditing, startSectionEditing]
  );
  const drawerPagePath = useRef(activePage?.path);
  useEffect(() => {
    if (drawerPagePath.current === activePage?.path) {
      return;
    }
    drawerPagePath.current = activePage?.path;
    if (layoutMode !== "wide") {
      setCommentsOpen(false);
      setLinkedWorkItemsOpen(false);
    }
  }, [activePage?.path, layoutMode]);

  const anchoredComments = useAnchoredComments({
    client: wikiClient,
    comments,
    currentUserId: userId,
    formatError,
    openPanel: showComments,
    pageId: pageMeta?.id,
    setComments,
    setError: setCommentsError,
    wikiId: activeWikiId,
  });

  // Needs your review (AB#1981): Recent and Favourites, bounded, read only
  // while the list is open.
  const reviewPaths = useMemo(
    () => reviewCandidatePaths(bookmarks.bookmarks.recent, bookmarks.bookmarks.favourites),
    [bookmarks.bookmarks.favourites, bookmarks.bookmarks.recent]
  );
  const reviewUser = useMemo(
    () => ({ displayName: host.context.userDisplayName, id: userId }),
    [host.context.userDisplayName, userId]
  );
  const reviewQueue = useReviewQueue({
    client: wikiClient,
    open: reviewOpen && reviewAvailable,
    paths: reviewPaths,
    user: reviewUser,
    wikiId: activeWikiId,
  });

  /**
   * Apply from the list goes through the page's own Apply, so the merge review
   * and the conditional (ETag) save are exactly those of the comments panel:
   * open the page if it is not on screen, then apply once its comments are in.
   */
  // A plain function of this render: handlePageSelected is declared further down.
  const applyFromReview = async (entry: ReviewEntry) => {
    setReviewOpen(false);
    setPendingReviewApply({ pageId: entry.pageId, requestedAt: Date.now(), threadId: entry.thread.root.id });
    if (pageMeta?.id !== entry.pageId) {
      await handlePageSelected(entry.pagePath);
    }
  };

  const pendingApplyThreads = anchoredComments.openThreads;
  useEffect(() => {
    if (!pendingReviewApply) {
      return;
    }
    // A page that never opened (refused, gone, or left for another) must not
    // start an Apply the next time it is visited.
    if (Date.now() - pendingReviewApply.requestedAt > REVIEW_APPLY_WAIT_MS) {
      setPendingReviewApply(undefined);
      return;
    }
    if (commentsLoading || pageMeta?.id !== pendingReviewApply.pageId || isEditing) {
      return;
    }
    const thread = pendingApplyThreads.find((candidate) => candidate.root.id === pendingReviewApply.threadId);
    setPendingReviewApply(undefined);
    if (thread?.suggestion) {
      void handleApplySuggestion(thread);
    } else {
      setCommentsError("That suggestion is no longer open: someone has applied or dismissed it.");
      showComments();
    }
    // handleApplySuggestion is a plain function of this render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [commentsLoading, isEditing, pageMeta?.id, pendingApplyThreads, pendingReviewApply, showComments]);

  /** Dismisses a suggestion from the list, the way the panel does: an optional reason, then a settling reply. */
  const dismissFromReview = useCallback(
    async (entry: ReviewEntry): Promise<boolean> => {
      if (!wikiClient || !activeWikiId) {
        return false;
      }
      const reason = await dialogs.prompt("Dismiss this suggestion? Give a reason (optional).", "");
      if (reason === undefined) {
        return false;
      }
      const trimmed = reason.trim();
      try {
        const settled = await settleThreadWithReply(
          wikiClient,
          activeWikiId,
          entry.pageId,
          entry.thread,
          trimmed ? `Dismissed: ${trimmed}` : "Dismissed",
          userId
        );
        if (pageMeta?.id === entry.pageId) {
          setComments((previous) => applySettledThread(previous, settled));
        }
        return true;
      } catch (failure: unknown) {
        await dialogs.alert(`The suggestion could not be dismissed: ${formatError(failure)}`);
        return false;
      }
    },
    [activeWikiId, dialogs, pageMeta?.id, userId, wikiClient]
  );

  const replyFromReview = useCallback(
    async (entry: ReviewEntry, text: string): Promise<boolean> => {
      if (!wikiClient || !activeWikiId) {
        return false;
      }
      try {
        const created = await wikiClient.addComment(activeWikiId, entry.pageId, text, entry.thread.root.id);
        if (pageMeta?.id === entry.pageId) {
          setComments((previous) => [...previous, created]);
        }
        return true;
      } catch (failure: unknown) {
        await dialogs.alert(`The reply could not be posted: ${formatError(failure)}`);
        return false;
      }
    },
    [activeWikiId, dialogs, pageMeta?.id, wikiClient]
  );

  useEffect(() => {
    if (!activePage || isEditing) {
      onPageBylineChange?.(undefined);
      return;
    }

    onPageBylineChange?.({
      change: pageChange,
      changeLoading: pageChangeLoading,
      commentCount: capabilities.comments && !commentsLoading ? anchoredComments.openThreadCount : undefined,
      commentsOpen: capabilities.comments ? commentsOpen : undefined,
      onToggleComments: capabilities.comments ? openComments : undefined,
      linkedWorkItemCount:
        capabilities.linkedWorkItems && !linkedWorkItemsLoading ? linkedWorkItems.items.length : undefined,
      linkedWorkItemsOpen: capabilities.linkedWorkItems ? linkedWorkItemsOpen : undefined,
      onToggleLinkedWorkItems: capabilities.linkedWorkItems ? openLinkedWorkItems : undefined,
    });

    return () => {
      onPageBylineChange?.(undefined);
    };
  }, [
    activePage,
    capabilities.comments,
    capabilities.linkedWorkItems,
    anchoredComments.openThreadCount,
    commentsLoading,
    commentsOpen,
    isEditing,
    linkedWorkItems.items.length,
    linkedWorkItemsLoading,
    linkedWorkItemsOpen,
    onPageBylineChange,
    openComments,
    openLinkedWorkItems,
    pageChange,
    pageChangeLoading,
  ]);

  // Loads the direct children of the active page so a [[_TOSP_]] placeholder can
  // be filled in. Scoped to pages that actually use the placeholder to avoid an
  // extra API call on every page view.
  useEffect(() => {
    if (!wikiClient || !activeWikiId || !activePage || !TOSP_PLACEHOLDER.test(activePage.content)) {
      setSubPages([]);
      return;
    }

    let cancelled = false;
    const client = wikiClient;
    const wikiId = activeWikiId;
    const parentPath = activePage.path;

    async function loadSubPages() {
      try {
        const children = await client.getChildPages(wikiId, parentPath);
        if (cancelled) {
          return;
        }
        setSubPages(
          [...children]
            .sort((a, b) => a.order - b.order)
            .map((child) => ({ path: child.path, title: pageTitle(child.path) }))
        );
      } catch {
        if (!cancelled) {
          setSubPages([]);
        }
      }
    }

    void loadSubPages();
    return () => { cancelled = true; };
  }, [activePage, activeWikiId, wikiClient]);

  // Loads the page's Git identity (id + path), its last-change byline, and its
  // comments whenever the active page changes.
  useEffect(() => {
    setPageMeta(undefined);
    setPageChange(undefined);
    setPageChangeLoading(Boolean(wikiClient && activeWikiId && activePage));
    setComments([]);
    setCommentsError(undefined);

    if (!wikiClient || !activeWikiId || !activePage) {
      setCommentsLoading(false);
      return;
    }

    let cancelled = false;
    const client = wikiClient;
    const wikiId = activeWikiId;
    const path = activePage.path;
    const repositoryId = activeWiki?.repositoryId;
    const branch = activeWiki?.version;
    setCommentsLoading(true);

    async function loadPageDetails() {
      let meta: WikiPageMeta | undefined;
      try {
        meta = await client.getPageMeta(wikiId, path);
      } catch {
        meta = undefined;
      }
      if (cancelled) {
        return;
      }
      setPageMeta(meta);

      if (meta?.gitItemPath && repositoryId) {
        void client
          .getPageLastChange(repositoryId, meta.gitItemPath, branch)
          .then((change) => {
            if (!cancelled) {
              setPageChange(change);
            }
          })
          .catch(() => {})
          .finally(() => {
            if (!cancelled) {
              setPageChangeLoading(false);
            }
          });
      } else {
        setPageChangeLoading(false);
      }

      if (!meta?.id || !capabilities.comments) {
        setCommentsLoading(false);
        return;
      }

      try {
        const list = await client.listComments(wikiId, meta.id);
        if (!cancelled) {
          setComments(list);
        }
      } catch (commentsFailure: unknown) {
        if (!cancelled) {
          setCommentsError(formatError(commentsFailure));
        }
      } finally {
        if (!cancelled) {
          setCommentsLoading(false);
        }
      }
    }

    void loadPageDetails();
    return () => { cancelled = true; };
  }, [activePage, activeWikiId, activeWiki?.repositoryId, activeWiki?.version, capabilities.comments, wikiClient]);

  // The work items linking to this page.
  //
  // Loaded with the page rather than when the drawer opens, because the count is
  // on the byline and a count that only appears after you click the thing it is
  // meant to label is no use. For a page nothing links to this costs a single
  // artifact query and no work item read at all.
  useEffect(() => {
    if (!activePage || !activeWikiId || !capabilities.linkedWorkItems || !workItemClient) {
      setLinkedWorkItems(NO_LINKED_WORK_ITEMS);
      setLinkedWorkItemsError(undefined);
      setLinkedWorkItemsLoading(false);
      return;
    }

    let cancelled = false;
    setLinkedWorkItems(NO_LINKED_WORK_ITEMS);
    setLinkedWorkItemsError(undefined);
    setLinkedWorkItemsLoading(true);

    workItemClient
      .getLinkedWorkItems({ wikiId: activeWikiId, path: activePage.path })
      .then((result) => {
        if (!cancelled) {
          setLinkedWorkItems(result);
        }
      })
      .catch((failure: unknown) => {
        if (!cancelled) {
          setLinkedWorkItemsError(formatError(failure));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLinkedWorkItemsLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [activePage?.path, activeWikiId, capabilities.linkedWorkItems, workItemClient]);

  const handleNodeExpand = useCallback(
    async (path: string): Promise<void> => {
      // The first page load may already be fetching this list for the tree;
      // it marks the path loaded when the list arrives.
      if (!wikiClient || !activeWikiId || loadedPaths.has(path) || pendingTreeLoadsRef.current?.has(path)) {
        return;
      }

      try {
        const children = await wikiClient.getChildPages(activeWikiId, path);
        setPageList((prev) => {
          const known = new Set(prev.map((p) => p.path));
          return [...prev, ...children.filter((p) => !known.has(p.path))];
        });
      } catch {
        // Leave the child list unchanged, but still mark the path as loaded below
        // so the tree clears its "Loading…" indicator instead of spinning forever.
      } finally {
        setLoadedPaths((prev) => new Set([...prev, path]));
      }
    },
    [activeWikiId, loadedPaths, wikiClient]
  );

  const handlePageSelected = useCallback(
    async (path: string) => {
      if (!(await confirmDiscardEdits())) {
        return;
      }

      await loadPageByPath(path, true);
    },
    [confirmDiscardEdits, loadPageByPath]
  );

  // The breadcrumb above the title opens pages the way the tree does, so Back
  // moves between wiki pages as it always has.
  const activePagePath = activePage?.path;
  useEffect(() => {
    onPageLocationChange?.(
      activePagePath ? { open: (path) => void handlePageSelected(path), path: activePagePath } : undefined
    );
  }, [activePagePath, handlePageSelected, onPageLocationChange]);
  useEffect(() => () => onPageLocationChange?.(undefined), [onPageLocationChange]);

  // Search covers every wiki in the project, so a hit can live in a wiki other
  // than the one being browsed. Switching wikis and letting the page-load effect
  // open the page is the route a deep link already takes, so results behave the
  // same way as a pasted URL.
  const handleSearchResultSelected = useCallback(
    async (path: string, wikiName?: string) => {
      if (!(await confirmDiscardEdits())) {
        return;
      }

      // Results occupy the content area, so the query has to clear or the page
      // you just chose never becomes visible.
      onSearchQueryChange?.("");

      const targetWikiId = wikiName ? wikis.find((wiki) => wiki.name === wikiName)?.id : undefined;
      if (targetWikiId && targetWikiId !== activeWikiId) {
        savedNavigation.current = { pagePath: path, wikiId: targetWikiId, wikiName };
        navigationCountRef.current += 1;
        setActiveWikiId(targetWikiId);
        return;
      }

      void loadPageByPath(path, true);
    },
    [activeWikiId, confirmDiscardEdits, loadPageByPath, wikis]
  );

  // Re-fetches the direct children of the given parent paths and merges them
  // into the flat page list, replacing any stale direct children. Used to keep
  // the tree in sync after a page is created, deleted, or moved.
  const reloadChildrenInto = useCallback(
    async (parents: readonly string[]) => {
      if (!wikiClient || !activeWikiId) {
        return;
      }

      const uniqueParents = Array.from(new Set(parents));
      const results = await Promise.all(
        uniqueParents.map(async (parent) => {
          try {
            return [parent, await wikiClient.getChildPages(activeWikiId, parent)] as const;
          } catch {
            return [parent, [] as WikiPageSummary[]] as const;
          }
        })
      );

      allPagesRequestRef.current = undefined;
      setAllPages(undefined);
      const removedParents = new Set(uniqueParents);
      setPageList((prev) => {
        const kept = prev.filter((page) => !removedParents.has(parentOfPath(page.path)));
        const known = new Set(kept.map((page) => page.path));
        const additions: WikiPageSummary[] = [];
        for (const [, children] of results) {
          for (const child of children) {
            if (!known.has(child.path)) {
              additions.push(child);
              known.add(child.path);
            }
          }
        }
        return [...kept, ...additions];
      });
      setLoadedPaths((prev) => new Set([...prev, ...uniqueParents]));
    },
    [activeWikiId, wikiClient]
  );

  const handleCreatePage = useCallback(
    async (parentPath: string) => {
      if (!wikiClient || !activeWikiId || !(await confirmDiscardEdits())) {
        return;
      }

      const title = (await dialogs.prompt("New page title"))?.trim();
      if (!title) {
        return;
      }

      const newPath = parentPath === "/" ? `/${title}` : `${parentPath}/${title}`;
      try {
        await wikiClient.createPage(activeWikiId, newPath, "");
        await reloadChildrenInto(parentPath === "/" ? ["/"] : [parentPath, "/"]);
        pendingEditPathRef.current = newPath;
        await loadPageByPath(newPath, true);
      } catch (createError: unknown) {
        void dialogs.alert(`Could not create page: ${formatError(createError)}`);
      }
    },
    [activeWikiId, confirmDiscardEdits, dialogs, loadPageByPath, reloadChildrenInto, wikiClient]
  );

  // "Create this page" on the Page not found view: the page the link asked for,
  // at the path it asked for, opened ready to edit like any new page.
  const handleCreateMissingPage = useCallback(async () => {
    const path = missingPagePath;
    if (!wikiClient || !activeWikiId || !path) {
      return;
    }
    try {
      await wikiClient.createPage(activeWikiId, path, "");
      const parent = parentOfPath(path);
      await reloadChildrenInto(parent === "/" ? ["/"] : [parent, "/"]);
      pendingEditPathRef.current = path;
      await loadPageByPath(path, true);
    } catch (createError: unknown) {
      void dialogs.alert(`Could not create page: ${formatError(createError)}`);
    }
  }, [activeWikiId, dialogs, loadPageByPath, missingPagePath, reloadChildrenInto, wikiClient]);

  const handleEditPage = useCallback(
    async (path: string) => {
      if (activePage?.path === path) {
        startEditing();
        return;
      }

      if (!(await confirmDiscardEdits())) {
        return;
      }

      pendingEditPathRef.current = path;
      await loadPageByPath(path, true);
    },
    [activePage?.path, confirmDiscardEdits, loadPageByPath, startEditing]
  );

  const handleDeletePage = useCallback(
    async (path: string) => {
      if (!wikiClient || !activeWikiId) {
        return;
      }

      if (!(await dialogs.confirm(`Delete "${pageTitle(path)}" and any of its sub-pages?`))) {
        return;
      }

      try {
        await wikiClient.deletePage(activeWikiId, path);
        removeBookmark(path);
        const parent = parentOfPath(path);
        await reloadChildrenInto([parent]);

        // If the deleted page (or one of its descendants) was open, fall back to
        // its parent, or the wiki home page when the parent is the root.
        if (activePage && (activePage.path === path || activePage.path.startsWith(`${path}/`))) {
          if (parent !== "/") {
            await loadPageByPath(parent, true);
          } else {
            setActivePage(undefined);
          }
        }
      } catch (deleteError: unknown) {
        void dialogs.alert(`Could not delete page: ${formatError(deleteError)}`);
      }
    },
    [activePage, activeWikiId, loadPageByPath, reloadChildrenInto, removeBookmark, wikiClient]
  );

  const performMove = useCallback(
    async (sourcePath: string, newPath: string, newOrder: number) => {
      if (!wikiClient || !activeWikiId) {
        return;
      }

      try {
        await wikiClient.movePage(activeWikiId, sourcePath, newPath, newOrder);
        renameBookmark(sourcePath, newPath);

        // Drop the moved subtree's stale entries; the reloads below re-add the
        // page under its new parent and lazily re-fetch its children.
        const isMoved = (candidate: string) =>
          candidate === sourcePath || candidate.startsWith(`${sourcePath}/`);
        allPagesRequestRef.current = undefined;
        setAllPages(undefined);
        setPageList((prev) => prev.filter((page) => !isMoved(page.path)));
        setLoadedPaths((prev) => new Set([...prev].filter((entry) => !isMoved(entry))));

        await reloadChildrenInto([parentOfPath(sourcePath), parentOfPath(newPath)]);

        // Follow the active page if it moved along with the dragged subtree.
        if (activePage && isMoved(activePage.path)) {
          const followedPath = newPath + activePage.path.slice(sourcePath.length);
          await loadPageByPath(followedPath, true);
        }

        // Offer to fix inbound links now pointing at the old path (#21 parity).
        void scanInboundLinks(sourcePath, newPath);
      } catch (moveError: unknown) {
        void dialogs.alert(`Could not move page: ${formatError(moveError)}`);
      }
    },
    [activePage, activeWikiId, loadPageByPath, reloadChildrenInto, renameBookmark, scanInboundLinks, wikiClient]
  );

  const handleOpenMoveDialog = useCallback(
    async (path: string) => {
      if (!(await confirmDiscardEdits())) {
        return;
      }
      setMoveDialogPath(path);
    },
    [confirmDiscardEdits]
  );

  // Renaming a page is a same-parent move that changes only its last path
  // segment; performMove keeps the caches, active page, and inbound links in
  // sync just like a drag move does.
  const handleRenamePage = useCallback(
    async (path: string) => {
      if (!(await confirmDiscardEdits())) {
        return;
      }

      const currentName = path.split("/").filter(Boolean).at(-1) ?? path;
      const nextName = (await dialogs.prompt("Rename page", currentName))?.trim();
      if (!nextName || nextName === currentName) {
        return;
      }

      if (nextName.includes("/")) {
        await dialogs.alert('A page name cannot contain "/".');
        return;
      }

      const parent = parentOfPath(path);
      const newPath = parent === "/" ? `/${nextName}` : `${parent}/${nextName}`;
      // Keep the page in its current slot; fall back to the end of the parent if
      // its order isn't known yet.
      const order =
        pageList.find((page) => page.path === path)?.order ??
        pageList.filter((page) => parentOfPath(page.path) === parent).length;
      await performMove(path, newPath, order);
    },
    [confirmDiscardEdits, dialogs, pageList, performMove]
  );
  // The header menu is built (via effect) before this handler is defined, so it
  // dispatches through a ref that always points at the current handler.
  renamePageRef.current = handleRenamePage;

  const handleConfirmMove = useCallback(
    async (destinationParent: string) => {
      const sourcePath = moveDialogPath;
      setMoveDialogPath(undefined);
      if (!sourcePath) {
        return;
      }

      const name = sourcePath.split("/").filter(Boolean).at(-1) ?? sourcePath;
      const newPath = destinationParent === "/" ? `/${name}` : `${destinationParent}/${name}`;
      if (newPath === sourcePath) {
        return;
      }

      // Append the page to the end of the destination's known children.
      const newOrder = pageList.filter((page) => parentOfPath(page.path) === destinationParent).length;
      await performMove(sourcePath, newPath, newOrder);
    },
    [moveDialogPath, pageList, performMove]
  );

  // The work item's linked pages, re-read after each link so the rail matches
  // the form. This goes through the host's form service rather than the REST
  // API, which is why it needs no work-item write scope.
  const refreshLinkedPagesReturning = useCallback(async (): Promise<readonly LinkedWikiPage[]> => {
    if (!host.linkedPages) {
      return [];
    }
    setLinkedPagesLoading(true);
    setLinkedPagesError(undefined);
    try {
      const links = await host.linkedPages.list();
      setLinkedPages(links);
      return links;
    } catch (failure: unknown) {
      setLinkedPagesError(formatError(failure));
      return [];
    } finally {
      setLinkedPagesLoading(false);
    }
  }, [host]);

  const refreshLinkedPages = useCallback(async () => {
    await refreshLinkedPagesReturning();
  }, [refreshLinkedPagesReturning]);

  useEffect(() => {
    if (capabilities.linkedPages) {
      void refreshLinkedPages();
    }
  }, [capabilities.linkedPages, refreshLinkedPages]);


  const handleLinkPage = useCallback(
    async (path: string) => {
      if (!host.linkedPages || !activeWikiId) {
        throw new Error("PowerWiki is still loading this wiki. Try again in a moment.");
      }
      await host.linkedPages.add({ wikiId: activeWikiId, path });
      await refreshLinkedPages();
      void handlePageSelected(path);
    },
    [activeWikiId, handlePageSelected, host, refreshLinkedPages]
  );

  // Unlinking is confirmed here rather than in the rail, because the
  // confirmation belongs to the host: `window.confirm` is unavailable in a
  // VS Code webview, so `dialogs.confirm` is async and may be a real UI.
  //
  // The copy names the page and says when the change lands, because neither is
  // obvious: the rail shows leaf titles, and the removal only becomes real when
  // the work item is saved — until then it is undone by discarding the item.
  const handleUnlinkPage = useCallback(
    async (page: LinkedWikiPage) => {
      if (!host.linkedPages) {
        throw new Error("PowerWiki is still loading this work item. Try again in a moment.");
      }

      const title = pageTitle(page.path);
      const confirmed = await dialogs.confirm(
        `Unlink "${title}" from this work item?\n\n` +
          "The wiki page itself is not changed. The link is removed when you save the work item."
      );
      if (!confirmed) {
        return;
      }

      await host.linkedPages.remove({ path: page.path });
      const remaining = await refreshLinkedPagesReturning();
      // Leaving the unlinked page on screen would show content the rail no
      // longer offers a way back to. Move to whatever is still linked, or to the
      // placeholder that explains how to link something.
      if (activePage?.path === page.path) {
        const next = remaining.find((linked) => linked.path !== page.path);
        if (next) {
          void handlePageSelected(next.path);
        } else {
          setActivePage(undefined);
          setActiveAnchor(undefined);
        }
      }
    },
    [activePage?.path, dialogs, handlePageSelected, host, refreshLinkedPagesReturning]
  );

  const treeActions = useMemo<WikiPageTreeActions>(
    () => ({
      onAddSubPage: (path) => void handleCreatePage(path),
      onDeletePage: (path) => void handleDeletePage(path),
      onEditPage: (path) => void handleEditPage(path),
      onMoveNode: (sourcePath, newPath, newOrder) => void performMove(sourcePath, newPath, newOrder),
      onMovePage: handleOpenMoveDialog,
      onNodeExpand: (path) => void handleNodeExpand(path),
      onPageSelected: (path) => void handlePageSelected(path),
      onRenamePage: (path) => void handleRenamePage(path),
      getPageUrl: (path) =>
        capabilities.permalinks ? host.buildPageUrl(buildNavigationHash(activeWiki, path, wikis)) : undefined,
    }),
    [activeWiki, capabilities.permalinks, handleCreatePage, handleDeletePage, handleEditPage, handleNodeExpand, handleOpenMoveDialog, handlePageSelected, handleRenamePage, host, performMove, wikis]
  );

  async function handleSavePage() {
    if (!wikiClient || !activeWikiId || !activePage) {
      return;
    }

    if (draftConflictCount > 0) {
      setSaveState("failed");
      setSaveError(
        `Resolve the marked conflicts before saving: keep the text you want in each block and delete the ` +
          `"${OURS_MARKER}", "=======" and "${THEIRS_MARKER}" lines.`
      );
      return;
    }

    const wikiId = activeWikiId;
    const page = activePage;
    const ours = draftContent;
    const base: DraftBase = editBase ?? { content: page.content, version: page.version };
    const appliedSuggestion = applyingSuggestion;

    setSaveError(undefined);
    setSaveState("saving");

    try {
      // Conditional on the version the edit started from: if someone saved
      // since, the client refuses with a PageVersionConflictError. Saving is
      // also when older one-line query tables become the form the built-in wiki
      // reads; opening a page never changes it. A merge after a refusal works
      // on the text as typed, and its result is converted when it is saved.
      const savedPage = await wikiClient.savePage(wikiId, {
        ...page,
        content: normalizeQueryTables(ours),
        version: base.version,
      });
      clearDraft(wikiId, page.path);
      setRecoverableDraft(undefined);
      invalidateContentIndex();
      setActivePage(savedPage);
      setDraftContent(savedPage.content);
      setEditBase(undefined);
      setMergeConflictsPending(false);
      setMergeReview(undefined);
      setIsEditing(false);
      setSaveState("idle");
      if (appliedSuggestion) {
        // Only now, with the change saved, is the suggestion done.
        void anchoredComments.closeWithReply(appliedSuggestion.thread, "Applied", appliedSuggestion.pageId);
      }
    } catch (saveFailure: unknown) {
      if (isPageVersionConflict(saveFailure)) {
        try {
          await mergeWithLatest(wikiId, page.path, base, ours);
          return;
        } catch (mergeFailure: unknown) {
          setMergeReview(undefined);
          setSaveState("failed");
          setSaveError(
            `Someone else saved this page while you were editing, and their version could not be loaded to merge: ` +
              formatError(mergeFailure)
          );
          return;
        }
      }
      setMergeReview(undefined);
      setSaveState("failed");
      setSaveError(formatError(saveFailure));
    }
  }

  /**
   * Posts the suggestion-mode draft as a suggested edit (AB#1952): a comment
   * holding the change as a diff, anchored to the selection it started from or
   * to the first passage it changes. The page itself is never written.
   */
  async function handleSubmitSuggestion() {
    if (!activePage || !suggesting) {
      return;
    }
    const base: DraftBase = editBase ?? { content: activePage.content, version: activePage.version };

    let text: string;
    try {
      let anchor = suggesting.anchor;
      if (!anchor) {
        const patch = parseSuggestionDiff(createSuggestionDiff(base.content, draftContent));
        const passage = patch ? firstChangedPassage(patch) : undefined;
        anchor = passage ? { v: 1, exact: passage, ...(base.version ? { commit: base.version } : {}) } : undefined;
      }
      text = composeSuggestionText({
        anchor,
        base: base.content,
        baseVersion: base.version,
        proposed: draftContent,
        summary: suggestionSummary,
      });
    } catch (composeFailure: unknown) {
      setSaveState("failed");
      setSaveError(composeFailure instanceof SuggestionError ? composeFailure.message : formatError(composeFailure));
      return;
    }

    setSaveError(undefined);
    setSaveState("saving");
    try {
      await anchoredComments.createSuggestion(text);
      setDraftContent(activePage.content);
      setEditBase(undefined);
      setIsEditing(false);
      setSaveState("idle");
    } catch (postFailure: unknown) {
      setSaveState("failed");
      setSaveError(`The suggestion could not be posted: ${formatError(postFailure)}`);
    }
  }

  /**
   * Applies a suggested edit: merges it with the page as it is now and opens
   * the result in the editor - for review when it merged cleanly, with marked
   * conflicts when it overlaps a later change. Nothing is saved until the user
   * saves, through the same conditional save as any edit; the thread is
   * answered and resolved only then.
   */
  async function handleApplySuggestion(thread: CommentThread) {
    if (!wikiClient || !activeWikiId || !activePage || !thread.suggestion || isEditing) {
      return;
    }
    const wikiId = activeWikiId;
    const path = activePage.path;
    const threadPageId = pageMeta?.id;
    if (threadPageId === undefined) {
      return;
    }
    const repositoryId = activeWiki?.repositoryId;
    const gitItemPath = pageMeta?.gitItemPath;
    // The page version is a commit id on hosts that report one as such; only
    // then can history be asked for it. Anything else falls through to the
    // suggestion's own text.
    const loadAtVersion: LoadPageAtVersion | undefined =
      repositoryId && gitItemPath
        ? async (version) =>
            /^[0-9a-f]{40}$/i.test(version)
              ? wikiClient.getPageContentAtCommit(repositoryId, gitItemPath, version)
              : undefined
        : undefined;

    try {
      const latest = await wikiClient.getPage(wikiId, path);
      const plan = await planSuggestionApply(thread.suggestion, latest.content, loadAtVersion);
      setActivePage((current) => (current?.path === path ? latest : current));
      if (plan.kind === "unchanged") {
        setCommentsError("The page already reads as this suggestion proposes. Resolve or dismiss it if it is done.");
        return;
      }
      setCommentsError(undefined);
      setDraftContent(plan.merged);
      setEditBase({ content: latest.content, version: latest.version });
      setMergeConflictsPending(plan.kind === "conflict");
      setEditMode("code");
      setSaveError(undefined);
      setSaveState("idle");
      setIsEditing(true);
      setApplyingSuggestion({ pageId: threadPageId, thread });
      setMergeReview(plan.kind === "clean" ? { latest: latest.content, merged: plan.merged } : undefined);
    } catch (applyFailure: unknown) {
      setCommentsError(formatError(applyFailure));
    }
  }

  /**
   * Dismisses a suggested edit: an optional reason and a "Dismissed" reply,
   * resolved too where the user wrote it (see closeWithReply).
   */
  async function handleDismissSuggestion(thread: CommentThread) {
    const reason = await dialogs.prompt("Dismiss this suggestion? Give a reason (optional).", "");
    if (reason === undefined) {
      return;
    }
    const trimmed = reason.trim();
    await anchoredComments.closeWithReply(thread, trimmed ? `Dismissed: ${trimmed}` : "Dismissed");
  }

  /**
   * A save lost a race: merge the edit with what is stored now.
   *
   * The latest version becomes the new base (its version is what the next save
   * is conditional on) and the merged text the draft. A clean merge opens a
   * review of the result against the stored page; nothing is saved until the
   * user says so. Overlapping edits are left as marked conflict blocks in the
   * Markdown editor, which blocks saving until they are resolved.
   */
  async function mergeWithLatest(wikiId: string, path: string, base: DraftBase, ours: string): Promise<void> {
    if (!wikiClient) {
      return;
    }
    const latest = await wikiClient.getPage(wikiId, path);
    const merged = threeWayMerge(base.content, ours, latest.content);
    // The section's offsets were into the text the edit started from; the
    // merged page goes to the full editor, which is where conflicts are marked.
    setSectionEdit(undefined);

    setActivePage((current) => (current?.path === path ? latest : current));
    setEditBase({ content: latest.content, version: latest.version });
    setMergeConflictsPending(merged.conflicts > 0);
    setDraftContent(merged.text);
    setSaveError(undefined);
    setSaveState("idle");

    if (merged.conflicts > 0) {
      setMergeReview(undefined);
      return;
    }
    if (merged.text === latest.content) {
      // Their save already contains everything this edit changed.
      clearDraft(wikiId, path);
      setRecoverableDraft(undefined);
      invalidateContentIndex();
      setMergeReview(undefined);
      setEditBase(undefined);
      setMergeConflictsPending(false);
      setIsEditing(false);
      setTaskListNotice(
        "Someone else saved this page while you were editing, with the same changes you made, so there was nothing left to save."
      );
      return;
    }
    setMergeReview({ latest: latest.content, merged: merged.text });
  }

  /**
   * Ticks or unticks one task list item from the page view, saving the page.
   *
   * Goes through the same `savePage` the editor does, with the version the page
   * was rendered from, so the hub's If-Match check still applies. Before that it
   * re-reads the page: a host without an ETag (a local clone) has no other way
   * to notice that the file changed since it was shown, and the line number is
   * only meaningful against the text it was rendered from. Either way, a page
   * that moved on is reloaded and the reader told, never overwritten.
   */
  const handleToggleTask = useCallback(
    async (line: number, checked: boolean): Promise<boolean> => {
      const page = activePage;
      if (!wikiClient || !activeWikiId || !page) {
        return false;
      }

      setTaskListNotice(undefined);
      const reloadIfChanged = async (): Promise<boolean> => {
        const latest = await wikiClient.getPage(activeWikiId, page.path);
        if (latest.content === page.content) {
          return false;
        }
        setActivePage((current) => (current?.path === page.path ? latest : current));
        setTaskListNotice(
          "This page was changed elsewhere after it was shown, so your change to the task list was not saved. " +
            "The latest version is now shown; tick the item again if it still needs changing."
        );
        return true;
      };

      try {
        const updated = setTaskListItemChecked(page.content, line, checked);
        if (updated === undefined) {
          setTaskListNotice("That task could not be found in the page's Markdown, so nothing was saved.");
          return false;
        }
        if (updated === page.content) {
          return true;
        }

        if (await reloadIfChanged()) {
          return false;
        }

        const saved = await wikiClient.savePage(activeWikiId, { ...page, content: updated });
        invalidateContentIndex();
        setActivePage((current) => (current?.path === page.path ? saved : current));
        return true;
      } catch (toggleFailure: unknown) {
        // A rejected If-Match lands here: if the page moved on, say that rather
        // than surfacing the raw service error.
        try {
          if (await reloadIfChanged()) {
            return false;
          }
        } catch {
          // Fall through to the original failure, which is the useful one.
        }
        setTaskListNotice(`Could not save the task list change: ${formatError(toggleFailure)}`);
        return false;
      }
    },
    [activePage, activeWikiId, invalidateContentIndex, wikiClient]
  );

  const handleAddComment = useCallback(
    async (text: string) => {
      if (!wikiClient || !activeWikiId || !pageMeta?.id) {
        return;
      }

      setCommentSubmitting(true);
      try {
        const created = await wikiClient.addComment(activeWikiId, pageMeta.id, text);
        setComments((prev) => [...prev, created]);
        setCommentsError(undefined);
      } catch (commentFailure: unknown) {
        setCommentsError(formatError(commentFailure));
      } finally {
        setCommentSubmitting(false);
      }
    },
    [activeWikiId, pageMeta?.id, wikiClient]
  );

  const uploadAttachment = useCallback(
    async (file: File) => {
      if (!wikiClient || !activeWikiId) {
        throw new Error("PowerWiki needs an Azure DevOps project context to upload files.");
      }

      const base64 = await fileToBase64(file);
      const attachment = await wikiClient.createAttachment(activeWikiId, buildAttachmentName(file), base64);
      return { name: attachment.name, path: attachment.path, isImage: isImageFile(file) };
    },
    [activeWikiId, wikiClient]
  );
  // The active wiki with its repository URL filled in when the wiki list left
  // it out (`repositoryRemoteUrlDeferred`): attachment URLs are built from it.
  const imageWiki = useMemo(
    () =>
      activeWiki && !activeWiki.repositoryRemoteUrl && deferredRemoteUrl?.wikiId === activeWiki.id && deferredRemoteUrl.url
        ? { ...activeWiki, repositoryRemoteUrl: deferredRemoteUrl.url }
        : activeWiki,
    [activeWiki, deferredRemoteUrl]
  );
  const resolveImageSrc = useCallback(
    (src: string, currentPath: string): string | undefined => {
      if (!imageWiki) {
        return undefined;
      }

      const path = resolveWikiImagePath(src, currentPath);
      if (path) {
        return host.buildAttachmentUrl(imageWiki, path);
      }

      // Pages migrated from the built-in wiki carry absolute Azure DevOps
      // attachment URLs. They still name a file in this repository, so map them
      // back to a repository path and let the host serve it — that is what makes
      // those images render off a local clone with no service to call.
      const azureDevOpsPath = resolveAzureDevOpsImagePath(src, imageWiki.repositoryRemoteUrl);
      if (azureDevOpsPath) {
        return host.buildAttachmentUrl(imageWiki, azureDevOpsPath);
      }

      return undefined;
    },
    [host, imageWiki]
  );
  /**
   * Repoints every reference to a diagram at its new revision.
   *
   * This is what keeps one diagram shared by several pages in sync. It is not
   * optional bookkeeping: the wiki attachments API is create-only (a second PUT
   * to the same name is rejected, and there is no update or delete endpoint), so
   * a saved edit lands under a new filename and the old references would
   * otherwise keep showing the old picture.
   *
   * The page open in the editor is rewritten in the draft buffer rather than on
   * the server — saving it here would be clobbered by the user's own save.
   */
  const replaceDiagramReferences = useCallback(
    async (oldPath: string, newPath: string): Promise<readonly string[]> => {
      if (!wikiClient || !activeWikiId) {
        return [];
      }

      const updated: string[] = [];
      const editingPath = isEditing ? activePage?.path : undefined;
      if (editingPath) {
        const rewritten = rewriteWikiLinks(draftContent, oldPath, newPath);
        if (rewritten.count > 0) {
          setDraftContent(rewritten.content);
          updated.push(editingPath);
        }
      }

      const rewritePage = async (path: string): Promise<void> => {
        const page = await wikiClient.getPage(activeWikiId, path);
        const rewritten = rewriteWikiLinks(page.content, oldPath, newPath);
        if (rewritten.count > 0) {
          const saved = await wikiClient.savePage(activeWikiId, { ...page, content: rewritten.content });
          // The page on screen must be repointed in memory too, not just on the
          // server. Each save writes a *new* attachment (the attachments API
          // cannot overwrite), so a stale copy keeps rendering the old file and
          // the diagram appears not to have changed at all.
          setActivePage((current) => (current?.path === path ? saved : current));
          updated.push(path);
        }
      };

      const failures: string[] = [];

      // The active page is handled explicitly rather than through the index, so
      // the common case (a diagram on the page you are looking at) updates even
      // if the index is cold or slightly stale.
      if (activePage && !editingPath) {
        try {
          await rewritePage(activePage.path);
        } catch {
          failures.push(activePage.path);
        }
      }

      // Other pages come from the wiki-wide content index (also used by the
      // rename link scan). Each candidate is re-read before rewriting so a stale
      // index never overwrites newer content.
      for (const indexed of await ensureContentIndex()) {
        if (
          indexed.path === editingPath ||
          indexed.path === activePage?.path ||
          countDiagramReferences(indexed.content, oldPath) === 0
        ) {
          continue;
        }
        try {
          await rewritePage(indexed.path);
        } catch {
          failures.push(indexed.path);
        }
      }

      invalidateContentIndex();
      if (activePage && !editingPath && updated.includes(activePage.path)) {
        await loadPageByPath(activePage.path, false);
      }
      if (failures.length > 0) {
        throw new Error(`The diagram was saved, but these pages could not be updated: ${failures.join(", ")}`);
      }
      return updated;
    },
    [
      activePage,
      activeWikiId,
      draftContent,
      ensureContentIndex,
      invalidateContentIndex,
      isEditing,
      loadPageByPath,
      wikiClient,
    ]
  );

  /** Opens the draw.io editor on an existing diagram, loading its current bytes first. */
  const handleEditDiagram = useCallback(
    (src: string) => {
      const resolved = resolveImageSrc(src, activePage?.path ?? "/");
      if (!resolved) {
        setDiagramStatus("That diagram could not be located in this wiki.");
        return;
      }

      setDiagramError(undefined);
      setDiagramStatus("Opening diagram…");
      host.loadImageDataUrl(resolved)
        .then((dataUrl) => {
          setDiagramStatus(undefined);
          // Opened only once the bytes are in hand: the editor loads its content
          // when it starts, so it must not open on an empty canvas first.
          setDiagramTarget({ path: src, dataUrl });
        })
        .catch((loadFailure: unknown) => {
          setDiagramStatus(undefined);
          setError(formatError(loadFailure));
        });
    },
    [activePage?.path, resolveImageSrc]
  );

  /**
   * Opens the editor for a brand new diagram and resolves with the stored
   * attachment once it is saved (or undefined if the user closes without
   * saving), so the Markdown editor can insert the reference at the cursor.
   */
  const handleCreateDiagram = useCallback((): Promise<AttachmentUploadResult | undefined> => {
    setDiagramError(undefined);
    setDiagramStatus(undefined);
    setDiagramTarget({});
    return new Promise<AttachmentUploadResult | undefined>((resolve) => {
      pendingDiagramRef.current = resolve;
    });
  }, []);

  const closeDiagramEditor = useCallback(() => {
    pendingDiagramRef.current?.(undefined);
    pendingDiagramRef.current = undefined;
    setDiagramTarget(undefined);
    setDiagramError(undefined);
  }, []);

  const handleSaveDiagram = useCallback(
    async (pngDataUrl: string, title: string) => {
      if (!wikiClient || !activeWikiId) {
        setDiagramError("PowerWiki needs an Azure DevOps project context to save diagrams.");
        return;
      }

      const oldPath = diagramTarget?.path;

      // Saving without having changed anything must not leave a duplicate file
      // behind. The attachments API is create-only, so an unnecessary upload can
      // never be undone — and re-exporting an untouched diagram reproduces the
      // stored bytes exactly, which makes the no-op case reliably detectable.
      const loaded = diagramTarget?.dataUrl;
      if (oldPath && loaded && dataUrlToBase64(loaded) === dataUrlToBase64(pngDataUrl)) {
        setDiagramTarget(undefined);
        setDiagramStatus("No changes to save.");
        return;
      }

      setDiagramBusy(true);
      setDiagramError(undefined);
      try {
        // Every save writes a new revision; the attachments API cannot overwrite.
        const name = oldPath ? nextDiagramName(oldPath) : newDiagramName(title);
        const attachment = await wikiClient.createAttachment(
          activeWikiId,
          name,
          dataUrlToBase64(pngDataUrl)
        );

        if (oldPath) {
          // The diagram is safely stored the moment the attachment is written.
          // Repointing every page that references it is a wiki-wide scan that
          // can run for a long time on a large wiki, so release the editor now
          // and report the rest through the toast. Holding the modal open for
          // the scan is what made a completed save look like a hang.
          setDiagramTarget(undefined);
          setDiagramBusy(false);
          setDiagramStatus("Updating pages that use this diagram…");
          try {
            const updated = await replaceDiagramReferences(oldPath, attachment.path);
            setDiagramStatus(
              updated.length > 1
                ? `Diagram updated on ${updated.length} pages.`
                : "Diagram updated."
            );
          } catch (rewriteFailure: unknown) {
            // The dialog has gone, so this can no longer be shown as its error.
            setDiagramStatus(`Diagram saved, but updating pages failed: ${formatError(rewriteFailure)}`);
          }
          return;
        }

        pendingDiagramRef.current?.({ name: attachment.name, path: attachment.path, isImage: true });
        pendingDiagramRef.current = undefined;
        setDiagramStatus("Diagram inserted.");
        setDiagramTarget(undefined);
      } catch (saveFailure: unknown) {
        setDiagramError(formatError(saveFailure));
      } finally {
        setDiagramBusy(false);
      }
    },
    [activeWikiId, diagramTarget?.path, replaceDiagramReferences, wikiClient]
  );

  // Diagram status is a transient confirmation, so it clears itself.
  useEffect(() => {
    if (!diagramStatus) {
      return;
    }
    const timer = window.setTimeout(() => setDiagramStatus(undefined), 4000);
    return () => window.clearTimeout(timer);
  }, [diagramStatus]);

  const loadQueryTableImpl = useCallback(
    async (queryId: string) => {
      if (!workItemClient) {
        throw new Error("Azure Boards query rendering is unavailable in this host.");
      }

      return workItemClient.getQueryTable(queryId);
    },
    [workItemClient]
  );
  const loadQueryChartImpl = useCallback(
    async (queryId: string, field: string) => {
      if (!workItemClient) {
        throw new Error("Azure Boards query charts are unavailable in this host.");
      }

      return workItemClient.getQueryChartData(queryId, field);
    },
    [workItemClient]
  );
  const loadWorkItemTreeImpl = useCallback(
    async (rootId: number, depth: number) => {
      if (!workItemClient) {
        throw new Error("Azure Boards work item trees are unavailable in this host.");
      }

      return workItemClient.getWorkItemTree(rootId, depth);
    },
    [workItemClient]
  );
  const loadQueryTreeImpl = useCallback(
    async (queryId: string) => {
      if (!workItemClient) {
        throw new Error("Azure Boards work item trees are unavailable in this host.");
      }

      return workItemClient.getQueryTree(queryId);
    },
    [workItemClient]
  );
  const loadQueryCountImpl = useCallback(
    async (queryId: string) => {
      if (!workItemClient) {
        throw new Error("Azure Boards query counts are unavailable in this host.");
      }

      return workItemClient.getQueryCount(queryId);
    },
    [workItemClient]
  );
  const pullRequestClient = capabilities.pullRequests ? host.pullRequests : undefined;
  const loadPullRequests = useMemo(
    () => (pullRequestClient ? (spec: PullRequestsSpec) => pullRequestClient.listPullRequests(spec) : undefined),
    [pullRequestClient]
  );
  const dashboardProjectUrl = host.context.projectUrl;
  const loadWorkItemBadgeImpl = useCallback(
    async (id: number) => {
      if (!workItemClient) {
        throw new Error("Work item details are unavailable in this host.");
      }

      return workItemClient.getWorkItemBadgeDetails(id);
    },
    [workItemClient]
  );
  // Undefined rather than a stub when the host has no identity service: the
  // renderer's own fallback then leaves the mention inert instead of showing a
  // chip that never resolves. Same for work items below.
  const loadQueryTable = workItemClient ? loadQueryTableImpl : undefined;
  const loadQueryChart = workItemClient ? loadQueryChartImpl : undefined;
  const loadWorkItemTree = workItemClient ? loadWorkItemTreeImpl : undefined;
  const loadQueryTree = workItemClient ? loadQueryTreeImpl : undefined;
  const loadQueryCount = workItemClient ? loadQueryCountImpl : undefined;
  const loadWorkItemBadge = workItemClient ? loadWorkItemBadgeImpl : undefined;
  const loadMention = useMemo(
    () => (identityClient ? (id: string) => identityClient.getMentionIdentity(id) : undefined),
    [identityClient]
  );

  // Undefined rather than a stub for the same reason as loadMention: a host with
  // no identity service should show no `@` picker at all, rather than one that
  // opens and can never fill.
  const searchIdentities = useMemo(
    () => (identityClient ? (query: string) => identityClient.searchIdentities(query) : undefined),
    [identityClient]
  );
  const openWorkItem = useMemo(
    () => (workItemClient ? (id: number) => void workItemClient.openWorkItem(id) : undefined),
    [workItemClient]
  );

  // The pieces of the page rail, shared by the docked rail and the phone's
  // Pages sheet, which arranges them differently.
  const pagesSheet = Boolean(navDrawer) && (capabilities.pageTree || (bookmarks.available && !capabilities.linkedPages));
  const showNav = capabilities.pageTree || pagesSheet;
  const sheetQuery = treeFilter.trim();
  const wikiSelectorView = capabilities.wikiSelector ? (
    <WikiSelector
      activeWikiId={activeWikiId}
      disabled={loadState === "loading"}
      onWikiSelected={(wikiId) => {
        void (async () => {
          if (!(await confirmDiscardEdits())) {
            return;
          }

          savedNavigation.current = null;
          navigationCountRef.current += 1;
          setActiveWikiId(wikiId);
        })();
      }}
      wikis={wikis}
    />
  ) : null;
  const treeFilterBox = (
    <div className="powerwiki-nav-search">
      <input
        aria-label="Filter pages by name"
        className="powerwiki-nav-search-input"
        disabled={!activeWikiId}
        onChange={(event) => setTreeFilter(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && treeFilter) {
            // Clears the box first; the sheet closes on the next Escape.
            event.stopPropagation();
            event.nativeEvent.stopImmediatePropagation();
            setTreeFilter("");
          }
        }}
        placeholder={navDrawer ? "Find a page by name…" : "Filter pages…"}
        type="search"
        value={treeFilter}
      />
      {treeFilter ? (
        <button
          aria-label="Clear filter"
          className="powerwiki-nav-search-clear"
          onClick={() => setTreeFilter("")}
          type="button"
        >
          ×
        </button>
      ) : null}
    </div>
  );
  const treeView = (
    <div className="powerwiki-nav-tree">
      {/* When a filter matches nothing, show only that. Rendering the
          tree as well produces its "no pages in this wiki" empty state
          beside it, which is both a duplicate and untrue. */}
      {sheetQuery && filteredPageTree.length === 0 ? (
        <p className="powerwiki-nav-filter-empty">No page name matches “{sheetQuery}”.</p>
      ) : (
        <WikiPageTree
          actions={treeActions}
          activePath={activePage?.path}
          expandAll={Boolean(sheetQuery)}
          highlightQuery={treeFilter}
          isLoading={loadState === "loading" && navigationTree.length === 0}
          nodes={filteredPageTree}
        />
      )}
    </div>
  );
  const newPageButton = (
    <button
      className="powerwiki-new-page"
      disabled={loadState === "loading" || !activeWikiId}
      onClick={() => void handleCreatePage("/")}
      type="button"
    >
      <PlusIcon />
      <span>New page</span>
    </button>
  );
  // Where there is no tree to filter (VS Code), the sheet lists title matches.
  const sheetMatches =
    pagesSheet && !capabilities.pageTree && sheetQuery
      ? pageLinks
          .filter((link) => link.title.toLocaleLowerCase().includes(sheetQuery.toLocaleLowerCase()))
          .slice(0, SHEET_MATCH_LIMIT)
          .map((link) => normalizeStoredPagePath(link.path))
      : [];

  if (loadState === "failed") {
    return (
      <StatusMessage
        message={error ?? "PowerWiki could not load wiki content."}
        title="Unable to load wiki"
      />
    );
  }

  return (
    <>
      {/* The rail is the whole page-navigation surface, so a host that already
          has one of its own turns it off wholesale rather than emptying it. In
          VS Code that host is the Explorer: the pages are files, so a second
          tree beside it would be a duplicate that could disagree. */}
      {capabilities.linkedPages ? (
        <WikiLinkedPagesRail
          activePath={activePage?.path}
          allPages={pageLinks}
          allPagesError={allPagesError}
          allPagesLoading={allPagesLoading}
          error={linkedPagesError}
          loading={linkedPagesLoading}
          onAdd={handleLinkPage}
          onPickerOpened={() => void loadAllPages()}
          onSelect={(path) => void handlePageSelected(path)}
          onUnlink={handleUnlinkPage}
          pages={linkedPages}
        />
      ) : null}

      {showNav && navDrawerOpen ? (
        <div aria-hidden="true" className="powerwiki-nav-scrim" />
      ) : null}
      {showNav ? (
      <aside
        aria-label={pagesSheet ? "Pages" : "Wiki pages"}
        className={
          navDrawer
            ? `powerwiki-nav drawer powerwiki-pages-sheet${navDrawerOpen ? " open" : ""}`
            : navCollapsed ? "powerwiki-nav collapsed" : "powerwiki-nav"
        }
        id="powerwiki-nav"
        // Out of the tab order and the accessibility tree while it is slid away.
        inert={navDrawer && !navDrawerOpen ? true : undefined}
        // Choosing a page puts the sheet away, the current page included (that
        // is no navigation, so the page-change effect above would not see it).
        onClick={
          navDrawer
            ? (event) => {
                if ((event.target as Element).closest(".wiki-page-tree-link, .powerwiki-sheet-link")) {
                  closeNavDrawer();
                }
              }
            : undefined
        }
        ref={navRef}
        style={navDrawer || navCollapsed ? undefined : { width: `${navWidth}px` }}
        tabIndex={navDrawer ? -1 : undefined}
      >
        {navDrawer ? (
          // The phone's Pages sheet (AB#1979): find a page by name first, then
          // Favourites and Recent, then the whole tree.
          <>
            <div className="powerwiki-sheet-header">
              <h2>Pages</h2>
              <button
                aria-label="Close pages"
                className="powerwiki-header-icon-button powerwiki-sheet-close"
                onClick={closeNavDrawer}
                type="button"
              >
                <CloseIcon />
              </button>
            </div>
            {treeFilterBox}
            <div className="powerwiki-pages-sheet-body">
              {sheetQuery && onOpenSearch ? (
                <button
                  className="powerwiki-sheet-search-all"
                  onClick={() => {
                    closeNavDrawer();
                    onOpenSearch(sheetQuery);
                  }}
                  type="button"
                >
                  <SearchIcon />
                  <span>Search all pages for “{sheetQuery}”</span>
                </button>
              ) : null}
              {!sheetQuery && reviewAvailable ? (
                <button
                  className="powerwiki-sheet-review"
                  onClick={() => {
                    closeNavDrawer();
                    setReviewOpen(true);
                  }}
                  type="button"
                >
                  <CommentIcon />
                  <span>Needs your review</span>
                </button>
              ) : null}
              {!sheetQuery && bookmarks.available ? (
                <PageBookmarkLists
                  activePath={activePage?.path}
                  favourites={bookmarks.bookmarks.favourites}
                  onOpen={(path) => void handlePageSelected(path)}
                  recent={bookmarks.bookmarks.recent}
                />
              ) : null}
              {capabilities.pageTree ? (
                <section aria-labelledby="powerwiki-all-pages-heading" className="powerwiki-sheet-tree">
                  <h2 id="powerwiki-all-pages-heading">All pages</h2>
                  {wikiSelectorView}
                  {treeView}
                </section>
              ) : sheetQuery ? (
                sheetMatches.length > 0 ? (
                  <PageLinkList
                    activePath={activePage ? normalizeStoredPagePath(activePage.path) : undefined}
                    icon="page"
                    onOpen={(path) => void handlePageSelected(path)}
                    paths={sheetMatches}
                  />
                ) : (
                  <p className="powerwiki-nav-filter-empty">No page name matches “{sheetQuery}”.</p>
                )
              ) : null}
            </div>
            {capabilities.pageTree ? <div className="powerwiki-nav-footer">{newPageButton}</div> : null}
          </>
        ) : navCollapsed ? (
          <button
            aria-label="Expand navigation panel"
            className="powerwiki-nav-expand"
            onClick={() => setNavCollapsed(false)}
            type="button"
          >
            <ExpandPanelIcon />
          </button>
        ) : (
          <>
            {wikiSelectorView}
            {treeFilterBox}
            {treeView}
            <div className="powerwiki-nav-footer">
              {newPageButton}
              <button
                aria-label="Collapse navigation panel"
                className="powerwiki-nav-collapse"
                onClick={() => setNavCollapsed(true)}
                type="button"
              >
                <CollapsePanelIcon />
              </button>
            </div>
            <div
              aria-label="Resize the page tree"
              aria-orientation="vertical"
              className="powerwiki-nav-resizer"
              onDoubleClick={() => setNavWidth(NAV_WIDTH_DEFAULT)}
              onPointerDown={startNavResize}
              role="separator"
              title="Drag to resize (double-click to reset)"
            />
          </>
        )}
      </aside>
      ) : null}

      {/* While editing the content area stops scrolling and becomes a flex
          column, so the editor (and the split preview beside it) fill the whole
          height the hub gives us instead of a fixed viewport fraction. */}
      <article
        className={activePage && isEditing ? "powerwiki-content editing" : "powerwiki-content"}
        // Which page is on screen, readable from the DOM. The VS Code host
        // reports it back to the extension so an editor tab and its webview
        // cannot disagree about what they are showing.
        data-powerwiki-page-path={activePage?.path}
        ref={contentRef}
      >
        <ErrorBoundary key={activePage?.path ?? "no-page"} label="page">
        {/* A full-text query takes over the content area rather than the rail:
            snippets need the width, and the tree stays visible so the reader
            keeps their place in the wiki while scanning results. */}
        {searchQuery.trim() ? (
          <WikiSearchResults
            activeWikiName={activeWiki?.name}
            onSearchContent={searchContent}
            contentSearchUnavailableReason={contentSearchUnavailableReason}
            onSelect={handleSearchResultSelected}
            pages={pageLinks}
            query={searchQuery}
          />
        ) : reviewOpen && reviewAvailable && !isEditing ? (
          <ReviewQueuePanel
            loading={reviewQueue.loading}
            onApply={applyFromReview}
            onClose={() => setReviewOpen(false)}
            onDismiss={dismissFromReview}
            onOpenPage={(path) => {
              setReviewOpen(false);
              void handlePageSelected(path);
            }}
            onRefresh={reviewQueue.refresh}
            onReply={replyFromReview}
            pageCount={reviewPaths.length}
            queue={reviewQueue.queue}
          />
        ) : aiSetupOpen && activePage && !isEditing ? (
          <WikiAiSetupPage
            onClose={() => setAiSetupOpen(false)}
            onOpenExternal={(url) => host.openExternal(url)}
            target={{
              organizationUrl: organizationUrl(host.context),
              projectName: host.context.projectName,
              pageLink: capabilities.permalinks
                ? host.buildPageUrl(buildNavigationHash(activeWiki, activePage.path, wikis))
                : undefined,
              pageTitle: pageTitle(activePage.path),
            }}
          />
        ) : activePage && isEditing && sectionEdit ? (
          <SectionEditor
            changed={hasUnsavedChanges}
            error={saveState === "failed" ? saveError : undefined}
            heading={sectionEdit.heading}
            onCancel={cancelEditing}
            onChange={changeSectionText}
            onOpenFullEditor={() => setSectionEdit(undefined)}
            onSave={() => void (suggesting ? handleSubmitSuggestion() : handleSavePage())}
            onUploadAttachment={wikiClient && activeWikiId ? uploadAttachment : undefined}
            pageTitle={pageTitle(activePage.path)}
            saving={saveState === "saving"}
            suggest={
              capabilities.comments && pageMeta?.id
                ? {
                    enabled: Boolean(suggesting),
                    onToggle: (enabled) => {
                      setSuggesting(enabled ? {} : undefined);
                      setSuggestionSummary("");
                      setSaveError(undefined);
                      setSaveState("idle");
                    },
                    summary: suggestionSummary,
                    onSummaryChange: setSuggestionSummary,
                  }
                : undefined
            }
            value={sectionEdit.text}
          />
        ) : activePage && isEditing ? (
          <section className="wiki-editor-shell" aria-label={`Editing ${pageTitle(activePage.path)}`}>
            <div className="wiki-editor-toolbar">
              <div>
                <strong>{pageTitle(activePage.path)}</strong>
                <span>
                  {suggesting
                    ? hasUnsavedChanges ? "Suggesting changes" : "Suggesting: no changes yet"
                    : applyingSuggestion
                      ? "Applying a suggestion"
                      : hasUnsavedChanges ? "Unsaved changes" : "No changes"}
                </span>
              </div>
              <div className="wiki-editor-toolbar-actions">
                <select
                  aria-label="Edit mode"
                  className="wiki-editor-mode-select"
                  disabled={saveState === "saving"}
                  onChange={(event) => setEditMode(event.target.value as EditMode)}
                  value={editMode}
                >
                  <option value="code">Code</option>
                  <option value="splitCode">Split Code</option>
                  {/* Rich text re-writes the whole page's Markdown, which would turn a
                      small suggestion into a diff of every line. */}
                  <option disabled={draftConflictCount > 0 || Boolean(suggesting)} value="richText">
                    Rich Text
                  </option>
                </select>
                {suggesting ? (
                  <button
                    disabled={saveState === "saving" || !hasUnsavedChanges}
                    onClick={() => void handleSubmitSuggestion()}
                    type="button"
                  >
                    {saveState === "saving" ? "Submitting" : "Submit suggestion"}
                  </button>
                ) : (
                  <button
                    disabled={saveState === "saving" || !hasUnsavedChanges || draftConflictCount > 0}
                    onClick={() => void handleSavePage()}
                    title={draftConflictCount > 0 ? "Resolve the marked conflicts before saving" : undefined}
                    type="button"
                  >
                    {saveState === "saving" ? "Saving" : "Save"}
                  </button>
                )}
                <button
                  disabled={saveState === "saving"}
                  onClick={cancelEditing}
                  type="button"
                >
                  Cancel
                </button>
              </div>
            </div>
            {suggesting ? (
              <div className="wiki-editor-suggestion-banner" role="region" aria-label="Suggestion">
                <span>
                  <strong>Suggestion mode.</strong> Nothing is saved to the page: your change is posted as a comment
                  for someone who can edit the page to apply or dismiss.
                </span>
                <input
                  aria-label="Summary of the suggestion"
                  disabled={saveState === "saving"}
                  maxLength={200}
                  onChange={(event) => setSuggestionSummary(event.target.value)}
                  placeholder="Summary of the suggestion"
                  value={suggestionSummary}
                />
              </div>
            ) : null}
            {saveState === "failed" && saveError ? (
              <p className="wiki-editor-error" role="alert">{saveError}</p>
            ) : null}
            {draftConflictCount > 0 && applyingSuggestion ? (
              <p className="wiki-editor-conflict-notice" role="status">
                The page has changed since this suggestion was made, and {draftConflictCount === 1
                  ? "one of those changes overlaps it"
                  : `${draftConflictCount} of those changes overlap it`}. Each conflict is marked in the editor: the
                suggested text follows <code>{OURS_MARKER}</code> and the page as saved now comes before{" "}
                <code>{THEIRS_MARKER}</code>. Keep the text you want, delete the marker lines, then save. Saving is
                blocked until no markers remain.
              </p>
            ) : draftConflictCount > 0 ? (
              <p className="wiki-editor-conflict-notice" role="status">
                Someone else saved this page while you were editing, and {draftConflictCount === 1
                  ? "one of their changes overlaps yours"
                  : `${draftConflictCount} of their changes overlap yours`}. Each conflict is marked in the editor
                between <code>{OURS_MARKER}</code> and <code>{THEIRS_MARKER}</code>: keep the text you want, delete
                the marker lines, then save. Saving is blocked until no markers remain.
              </p>
            ) : null}
            {editMode === "richText" ? (
              <WikiRichTextEditor
                currentPath={activePage.path}
                disabled={saveState === "saving"}
                onPrompt={dialogs.prompt}
                onChange={setDraftContent}
                onResolveImageSrc={resolveImageSrc}
                onLoadImage={loadImageObjectUrl}
                onLoadMention={loadMention}
                onSearchIdentities={searchIdentities}
                onUploadAttachment={uploadAttachment}
                value={draftContent}
              />
            ) : null}
            {editMode === "code" ? (
              <WikiPageEditor
                disabled={saveState === "saving"}
                onChange={setDraftContent}
                onCreateDiagram={handleCreateDiagram}
                onListAttachments={listWikiAttachments}
                onSearchIdentities={searchIdentities}
                onUploadAttachment={uploadAttachment}
                pages={pageLinks}
                value={draftContent}
              />
            ) : null}
            {editMode === "splitCode" ? (
              <div className="wiki-editor-split-shell" ref={splitShellRef}>
                <div className="wiki-editor-split-pane wiki-editor-split-pane-code" style={{ width: `${splitRatio}%` }}>
                  <WikiPageEditor
                    disabled={saveState === "saving"}
                    onChange={setDraftContent}
                    onCreateDiagram={handleCreateDiagram}
                    onListAttachments={listWikiAttachments}
                    onSearchIdentities={searchIdentities}
                    onTopLineChange={splitScroll.onEditorTopLineChange}
                    onUploadAttachment={uploadAttachment}
                    pages={pageLinks}
                    scrollControlRef={splitScroll.editorControlRef}
                    value={draftContent}
                  />
                </div>
                <div
                  aria-label="Resize code and preview panes"
                  className="wiki-editor-split-resizer"
                  onPointerDown={startSplitResize}
                  role="separator"
                />
                <div
                  className="wiki-editor-split-pane wiki-editor-split-pane-preview"
                  ref={splitScroll.previewRef}
                  style={{ width: `${100 - splitRatio}%` }}
                >
                  <MarkdownPreview
                    markdown={draftContent}
                    currentPath={activePage.path}
                    subPages={subPages}
                    anchor={activeAnchor}
                    buildHeadingUrl={buildHeadingUrl}
                    buildPageLinkUrl={buildPageLinkUrl}
                    onHeadingLinkActivated={handleHeadingLinkActivated}
                    onLoadQueryTable={loadQueryTable}
                    onLoadQueryChart={loadQueryChart}
                    onLoadWorkItemTree={loadWorkItemTree}
                    onLoadQueryTree={loadQueryTree}
                    onLoadQueryCount={loadQueryCount}
                    onLoadPullRequests={loadPullRequests}
                    dashboardProjectUrl={dashboardProjectUrl}
                    onLoadWorkItemBadge={loadWorkItemBadge}
                    onLoadMention={loadMention}
                    onNavigate={(path) => {
                      void confirmDiscardEdits().then((confirmed) => {
                        if (confirmed) {
                          void loadPageByPath(path, true);
                        }
                      });
                    }}
                    onOpenWorkItem={openWorkItem}
                    onResolveImageSrc={resolveImageSrc}
                    onLoadImage={loadImageObjectUrl}
                    onEditDiagram={handleEditDiagram}
                    linkEmbeds={capabilities.embeds ? "links" : undefined}
                  />
                </div>
              </div>
            ) : null}
          </section>
        ) : activePage ? (
          <>
            {recoverableDraft ? (
              <div className="wiki-draft-recovery" role="alert">
                <span className="wiki-draft-recovery-text">
                  You have an unsaved draft of this page from {formatDraftTime(recoverableDraft.savedAt)}.
                </span>
                <span className="wiki-draft-recovery-actions">
                  <button className="wiki-draft-recovery-restore" onClick={restoreDraft} type="button">
                    Restore draft
                  </button>
                  <button onClick={discardDraft} type="button">
                    Discard
                  </button>
                </span>
              </div>
            ) : null}
            {taskListNotice ? (
              <div className="wiki-task-list-notice" role="alert">
                <span>{taskListNotice}</span>
                <button onClick={() => setTaskListNotice(undefined)} type="button">
                  Dismiss
                </button>
              </div>
            ) : null}
            <AnchoredCommentsLayer
              activeThreadId={anchoredComments.activeThreadId}
              commit={activePage.version}
              enabled={capabilities.comments && Boolean(pageMeta?.id) && !commentsLoading}
              focusRequest={anchoredComments.focusRequest}
              onCreate={anchoredComments.createAnchored}
              onResolutions={anchoredComments.setResolutions}
              onSuggest={(selection) => startSuggesting(selection.anchor)}
              onThreadActivated={anchoredComments.activateThread}
              threads={anchoredComments.openThreads}
            >
            <MarkdownPreview
              markdown={activePage.content}
              currentPath={activePage.path}
              subPages={subPages}
              anchor={activeAnchor}
              buildHeadingUrl={buildHeadingUrl}
              buildPageLinkUrl={buildPageLinkUrl}
              onHeadingLinkActivated={handleHeadingLinkActivated}
              onLoadQueryTable={loadQueryTable}
              onLoadQueryChart={loadQueryChart}
              onLoadWorkItemTree={loadWorkItemTree}
              onLoadQueryTree={loadQueryTree}
                    onLoadQueryCount={loadQueryCount}
                    onLoadPullRequests={loadPullRequests}
                    dashboardProjectUrl={dashboardProjectUrl}
              onLoadWorkItemBadge={loadWorkItemBadge}
              onLoadMention={loadMention}
              onNavigate={(path) => {
                void confirmDiscardEdits().then((confirmed) => {
                  if (confirmed) {
                    void loadPageByPath(path, true);
                  }
                });
              }}
              onOpenWorkItem={openWorkItem}
              onResolveImageSrc={resolveImageSrc}
              onLoadImage={loadImageObjectUrl}
              onEditDiagram={handleEditDiagram}
              onToggleTask={handleToggleTask}
              linkEmbeds={capabilities.embeds ? "frames" : undefined}
              sectionEditing={sectionEditing}
              onThisPage
            />
            </AnchoredCommentsLayer>
          </>
        ) : missingPagePath && loadState !== "loading" ? (
          <WikiPageNotFound
            onCreate={() => void handleCreateMissingPage()}
            onGoHome={
              homePagePath && homePagePath !== missingPagePath
                ? () => void loadPageByPath(homePagePath, true)
                : undefined
            }
            path={missingPagePath}
          />
        ) : capabilities.linkedPages && loadState !== "loading" ? (
          // "Select a page to view it" is the hub's answer, and it is the wrong
          // one here: on the work item form there may be no page to select.
          <WikiLinkedPagesPlaceholder />
        ) : (
          <StatusMessage
            message={loadState === "loading" ? "Loading wiki content." : "Select a page to view it."}
            title={loadState === "loading" ? "Loading" : "No page selected"}
          />
        )}
        </ErrorBoundary>
      </article>

      {capabilities.comments && activePage && !isEditing && commentsOpen ? (
        <WikiCommentsPanel
          activeThreadId={anchoredComments.activeThreadId}
          error={commentsError}
          groups={anchoredComments.groups}
          loading={commentsLoading}
          onClose={() => setCommentsOpen(false)}
          onReply={anchoredComments.reply}
          onSelectThread={anchoredComments.selectThread}
          onSetResolved={anchoredComments.setResolved}
          onReact={anchoredComments.react}
          canResolve={anchoredComments.canResolve}
          // Applying and dismissing go with editing, which every host with
          // comments offers; the service's own permissions decide the save.
          onApplySuggestion={handleApplySuggestion}
          onDismissSuggestion={handleDismissSuggestion}
          onSubmit={handleAddComment}
          submitting={commentSubmitting}
        />
      ) : null}

      {capabilities.linkedWorkItems && activePage && !isEditing && linkedWorkItemsOpen ? (
        <WikiLinkedWorkItemsPanel
          error={linkedWorkItemsError}
          icons={linkedWorkItems.icons}
          items={linkedWorkItems.items}
          loading={linkedWorkItemsLoading}
          onClose={() => setLinkedWorkItemsOpen(false)}
          onOpen={(id) => void workItemClient?.openWorkItem(id)}
        />
      ) : null}

      {moveDialogPath ? (
        <WikiMovePageDialog
          homePath={pageTree[0]?.path}
          movingPath={moveDialogPath}
          nodes={pageTree}
          onCancel={() => setMoveDialogPath(undefined)}
          onConfirm={(destinationParent) => void handleConfirmMove(destinationParent)}
          onExpand={(path) => void handleNodeExpand(path)}
        />
      ) : null}

      {attachmentsOpen ? (
        <WikiAttachmentsDialog
          loadAttachments={listWikiAttachments}
          onClose={() => setAttachmentsOpen(false)}
          resolveImageSrc={resolveImageSrc}
          onLoadImage={loadImageObjectUrl}
        />
      ) : null}

      {diagramTarget ? (
        <DrawioEditorDialog
          busy={diagramBusy}
          error={diagramError}
          fullScreen={host.fullScreen}
          onClose={closeDiagramEditor}
          onSave={(pngDataUrl, title) => void handleSaveDiagram(pngDataUrl, title)}
          target={diagramTarget}
        />
      ) : null}

      {diagramStatus ? (
        <div className="powerwiki-diagram-toast" role="status">
          {diagramStatus}
        </div>
      ) : null}

      {shareNotice ? (
        <div className="powerwiki-diagram-toast powerwiki-share-toast" role="status">
          {shareNotice}
        </div>
      ) : null}

      {linkUpdatePlan ? (
        <WikiLinkUpdateDialog
          busy={linkUpdateBusy}
          newPath={linkUpdatePlan.newPath}
          oldPath={linkUpdatePlan.oldPath}
          onConfirm={() => void handleConfirmLinkUpdates()}
          onSkip={() => setLinkUpdatePlan(undefined)}
          updates={linkUpdatePlan.updates}
        />
      ) : null}

      {mergeReview && activePage && isEditing ? (
        <WikiMergeReviewDialog
          latestContent={mergeReview.latest}
          mergedContent={mergeReview.merged}
          onBackToEditing={() => setMergeReview(undefined)}
          onSaveMerged={() => void handleSavePage()}
          pageTitle={pageTitleFromPath(activePage.path)}
          saving={saveState === "saving"}
          {...(applyingSuggestion
            ? {
                intro:
                  "The suggested change has been merged with the page as it is saved now. Review the result: the " +
                  "left side is the page as it is saved now, the right side is what will be saved.",
                saveLabel: "Save page",
                title: "Apply suggestion",
              }
            : {})}
        />
      ) : null}

      {historyOpen && activePage ? (
        <WikiHistoryDialog
          currentContent={activePage.content}
          loadContentAt={loadRevisionContent}
          loadRevisions={loadPageRevisions}
          onClose={() => setHistoryOpen(false)}
          onRestore={handleRestoreRevision}
          pageTitle={pageTitleFromPath(activePage.path)}
        />
      ) : null}

      {exportOpen && activePage ? (
        <WikiExportDialog
          allowPdf={capabilities.printToPdf}
          onSaveFile={(fileName, blob) => host.saveExportedFile(fileName, blob)}
          currentPage={{ path: activePage.path, title: pageTitleFromPath(activePage.path) }}
          loadImage={loadExportImage}
          loadPageContent={loadPageContent}
          loadProjectTemplate={loadProjectWordTemplate}
          onClose={() => setExportOpen(false)}
          onExpandNode={(path) => void handleNodeExpand(path)}
          renderOptions={{
            themeMode,
            resolveImageSrc,
            loadQueryTable,
            loadQueryChart,
            loadWorkItemTree,
            loadQueryTree,
            loadQueryCount,
            loadPullRequests,
            dashboardProjectUrl,
            loadWorkItemBadge,
            loadMention,
          }}
          treeNodes={pageTree}
        />
      ) : null}
    </>
  );
}

function parentOfPath(path: string): string {
  const segments = normalizePagePath(path).split("/").filter(Boolean);
  if (segments.length <= 1) {
    return "/";
  }
  return "/" + segments.slice(0, -1).join("/");
}

function formatError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }

  return "An unknown error occurred while loading wiki content.";
}

function pageTitle(path: string): string {
  const segments = path.split("/").filter(Boolean);
  return segments.at(-1) ?? path;
}

function chooseInitialPage(pages: readonly WikiPageSummary[]): string | undefined {
  return (
    pages.find((page) => page.path === "/Home")?.path ??
    pages.find((page) => page.order === 0)?.path ??
    pages[0]?.path
  );
}

