import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { useLayoutMode } from "../app/layout/layoutMode";
import { useThemeMode } from "../app/themeMode";
import { isDrawioPath } from "../drawio/drawioDiagram";
import { MENTION_ATTR, MENTION_SELECTOR } from "./adoMentionsPlugin";
import { TOSP_PLACEHOLDER_ATTR, TOSP_PLACEHOLDER_VALUE } from "./adoPlaceholdersPlugin";
import { QUERY_TABLE_ATTR, QUERY_TABLE_SELECTOR, WORK_ITEM_ATTR, WORK_ITEM_SELECTOR } from "./adoWorkItemsPlugin";
import { copyToClipboard, selectElementText } from "./clipboard";
import { createMarkdownRenderer } from "./createMarkdownRenderer";
import { addDiagramTools, DIAGRAM_EDIT_SELECTOR, DIAGRAM_SOURCE_ATTR } from "./diagramTools";
import { appendInlineSvg } from "./inlineSvg";
import { addCopyButtons, highlightCodeBlocks } from "./enhancePreview";
import type { LinkEmbedMode } from "./linkEmbedsPlugin";
import { renderMath } from "./mathRender";
import { OnThisPage } from "./OnThisPage";
import { collectPageOutline, sameOutline, type OutlineEntry } from "./pageOutline";
import { prepareTableCards, switchTableView } from "./tableCards";
import { ZoomPanOverlay } from "./ZoomPanOverlay";
import { addMermaidToolbars, downloadMermaidSvg, keepDiagramsReadable } from "./mermaidTools";
import { renderMermaidDiagrams } from "./renderMermaidDiagrams";
import { sectionEditLineFromEvent, syncSectionEditButtons } from "./sectionEditButtons";
import type { QueryChartData } from "./queryChart";
import { enrichQueryCharts, type QueryChartLoader } from "./queryChartRender";
import type { WorkItemTreeData } from "./workItemTree";
import {
  enrichWorkItemTrees,
  switchWorkItemTreeView,
  TREE_VIEW_TOGGLE_ATTR,
  treeItemIdFromEvent,
  wireWorkItemTreeNodes,
  type WorkItemTreeLoader,
} from "./workItemTreeRender";
import { handleTreeListClick, handleTreeListKey } from "./workItemTreeList";
import {
  addQueryFallbackToggles,
  FALLBACK_TOGGLE_SELECTOR,
  switchQueryFallbackView,
  syncQueryFallbacks,
} from "./queryFallbackRender";
import type { QueryTreeData } from "./queryTree";
import { enrichQueryTrees, type QueryTreeLoader } from "./queryTreeRender";
import type { QueryCountData } from "./queryTile";
import { enrichQueryTiles, type QueryCountLoader } from "./queryTileRender";
import type { PullRequestList } from "./pullRequests";
import { enrichPullRequests, type PullRequestsLoader } from "./pullRequestsRender";
import { toSafeImageUrl } from "./safeImageUrl";
import { sanitizeRenderedHtml } from "./sanitizeRenderedHtml";
import { TASK_CHECKBOX_CLASS, TASK_LINE_ATTR } from "./taskListPlugin";

/** A direct child of the current page, used to fill the [[_TOSP_]] placeholder. */
export interface WikiSubPage {
  readonly path: string;
  readonly title: string;
}

export interface QueryTableColumn {
  readonly name: string;
  readonly referenceName: string;
}

export interface QueryTableRow {
  readonly id: number;
  readonly values: ReadonlyMap<string, string>;
  /** Nested rows, present only for hierarchical (tree) query results. */
  readonly children?: readonly QueryTableRow[];
}

export interface QueryTableResult {
  readonly columns: readonly QueryTableColumn[];
  readonly name?: string;
  readonly nativeUrl?: string;
  readonly rows: readonly QueryTableRow[];
  /**
   * Reference names of columns whose values are rich HTML (e.g. Description,
   * Acceptance Criteria, History). Their markup is flattened to plain text.
   */
  readonly htmlColumns?: ReadonlySet<string>;
  /** True when `rows` is a hierarchy of parent/child work items to render as a tree. */
  readonly isTree?: boolean;
  /** Inline SVG markup for each work item type name, shown before the title. */
  readonly icons?: ReadonlyMap<string, string>;
}

export interface WorkItemBadgeDetails {
  readonly id: number;
  readonly state?: string;
  readonly title?: string;
  readonly type?: string;
}

/** A resolved `@<guid>` mention. */
export interface MentionIdentity {
  readonly id: string;
  readonly displayName: string;
  readonly uniqueName?: string;
}

interface MarkdownPreviewProps {
  readonly markdown: string;
  /** Wiki path of the page being rendered; used to resolve relative links. */
  readonly currentPath?: string;
  /** Direct child pages, rendered where a [[_TOSP_]] placeholder appears. */
  readonly subPages?: readonly WikiSubPage[];
  /** Resolves rendered image sources before the HTML is inserted into the DOM. */
  readonly onResolveImageSrc?: (src: string, currentPath: string) => string | undefined;
  /**
   * Loads a resolved attachment URL as a displayable object URL, fetched with
   * the extension's Azure DevOps credentials. Wiki attachment images sit behind
   * an authenticated API that a bare cross-origin <img src> can't reach from the
   * sandboxed iframe, so they are fetched here instead. When omitted, the
   * resolved URL is used directly (best effort).
   */
  readonly onLoadImage?: (url: string) => Promise<string>;
  /** Loads an embedded Azure Boards query table. */
  readonly onLoadQueryTable?: (queryId: string) => Promise<QueryTableResult>;
  /** Loads the grouped field's values for an embedded Azure Boards query chart. */
  readonly onLoadQueryChart?: QueryChartLoader;
  /** Loads a work item and its descendants for an embedded work item tree. */
  readonly onLoadWorkItemTree?: WorkItemTreeLoader;
  /** Loads a saved tree query's work items, for a query table drawn as a tree. */
  readonly onLoadQueryTree?: QueryTreeLoader;
  /** Counts a saved query's work items, for a query tile. */
  readonly onLoadQueryCount?: QueryCountLoader;
  /** Lists a repository's pull requests, for a pull requests widget. */
  readonly onLoadPullRequests?: PullRequestsLoader;
  /**
   * The current project's absolute web URL, ending in "/", which resolves a
   * relative `/_dashboards/dashboard/<id>` link for a dashboard link card.
   */
  readonly dashboardProjectUrl?: string;
  /** Called when an internal wiki link is clicked, with the resolved wiki path. */
  readonly onNavigate?: (path: string) => void;
  /** Opens the native Azure DevOps work item UI. */
  readonly onOpenWorkItem?: (id: number) => void;
  /** Loads details used to enrich inline work item badges. */
  readonly onLoadWorkItemBadge?: (id: number) => Promise<WorkItemBadgeDetails>;
  /** Resolves an `@<guid>` mention to the person's display name. */
  readonly onLoadMention?: (id: string) => Promise<MentionIdentity>;
  /** Heading slug to scroll into view once the page has rendered, if any. */
  readonly anchor?: string;
  /**
   * Builds an absolute, shareable Azure DevOps URL for a heading slug. Used to
   * fix heading permalinks so copying them yields a working link rather than one
   * relative to the extension's CDN iframe.
   */
  readonly buildHeadingUrl?: (slug: string) => string | undefined;
  /**
   * Builds an absolute, shareable Azure DevOps URL for a wiki page path (as
   * resolved from a link, still percent-encoded) and the heading the link
   * names after its `#`, if any. Used to give in-wiki links a real `href`, so
   * opening one in a new tab or copying it lands on the page (and heading)
   * rather than on the extension's CDN iframe.
   */
  readonly buildPageLinkUrl?: (path: string, anchor?: string) => string | undefined;
  /** Called when a heading permalink is clicked (to reflect it in the route). */
  readonly onHeadingLinkActivated?: (slug: string) => void;
  /**
   * Opens the draw.io editor for a stored diagram, given its wiki path exactly
   * as written in the Markdown. When omitted, no edit affordance is shown.
   */
  readonly onEditDiagram?: (src: string) => void;
  /**
   * Makes task list checkboxes clickable and saves a tick through the caller,
   * given the 1-based source line of the item and the state the reader chose.
   * Resolves true once saved; false when the change was not kept, which puts
   * the checkbox back. When omitted, checkboxes stay read-only — the editor's
   * own preview leaves this out so a click there cannot save behind the
   * author's back.
   */
  readonly onToggleTask?: (line: number, checked: boolean) => Promise<boolean>;
  /**
   * What a bare link to an allowlisted service (YouTube, Loom, Figma, Power BI)
   * on a line of its own becomes: an embedded frame, a labelled "Open original"
   * link, or - when omitted - an ordinary link. See `linkEmbedsPlugin`.
   */
  readonly linkEmbeds?: LinkEmbedMode;
  /**
   * Puts a small edit button on the headings whose 1-based source lines are
   * listed, which opens that section on its own (AB#1982). When omitted, no
   * heading has one.
   */
  readonly sectionEditing?: {
    readonly lines: ReadonlySet<number>;
    readonly onEdit: (line: number) => void;
  };
  /**
   * Offers "On this page" above the page in the narrow layout: the page's
   * headings in a sheet, each jumping to its section and, through
   * `onHeadingLinkActivated`, into the address. The reading view sets it; the
   * editor's preview does not.
   */
  readonly onThisPage?: boolean;
}

const TOSP_PLACEHOLDER_SELECTOR = `[${TOSP_PLACEHOLDER_ATTR}="${TOSP_PLACEHOLDER_VALUE}"]`;

const TASK_CHECKBOX_SELECTOR = `input.${TASK_CHECKBOX_CLASS}[${TASK_LINE_ATTR}]`;

const markdownRenderer = createMarkdownRenderer();

// Matches any URI scheme (http:, https:, mailto:, tel:, etc.).
const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:/i;

// Holds an attachment image's resolved (authenticated) URL until enrichImages
// fetches it with credentials and swaps in a displayable object URL.
const ATTACHMENT_IMAGE_ATTR = "data-powerwiki-image";

// The image's original Markdown destination, kept alongside the resolved URL.
// Diagram editing needs the path as the author wrote it, because that is the
// string it has to find and rewrite when a new revision is saved.
const ATTACHMENT_SOURCE_ATTR = "data-powerwiki-image-src";

// An attachment image that could not be fetched (see enrichImages).
const IMAGE_FAILED_ATTR = "data-powerwiki-image-failed";

// A page link's href as authored, kept when the href itself is replaced by an
// absolute Azure DevOps URL (see rewritePageLinks). Clicks resolve from this.
const PAGE_LINK_HREF_ATTR = "data-powerwiki-href";

interface ImageEnrichmentContext {
  /** Resolved URL -> object URL for images already fetched this session. */
  readonly cache: Map<string, string>;
  readonly inFlight: Set<string>;
  readonly failed: Set<string>;
  readonly onLoadImage?: (url: string) => Promise<string>;
  readonly onSettled: () => void;
}

// Loads attachment images that resolveImageSources parked in a data attribute.
// Keyed by the resolved URL (like the work-item badge enricher is keyed by id):
// several <img>s pointing at the same attachment share one fetch, and an
// onSettled bump re-runs the layout effect so the cached object URL applies to
// every current node. Idempotent and self-healing across DOM rebuilds.
function enrichImages(container: HTMLElement, ctx: ImageEnrichmentContext): void {
  const images = Array.from(container.querySelectorAll<HTMLImageElement>(`img[${ATTACHMENT_IMAGE_ATTR}]`));
  for (const image of images) {
    const planted = image.getAttribute(ATTACHMENT_IMAGE_ATTR);
    if (!planted) {
      continue;
    }

    // This URL comes back out of the DOM, not from the renderer, so it never
    // went through the sanitizer's URI validation — DOMPurify leaves `data-*`
    // attributes alone, so a page author can plant one in raw HTML. Everything
    // below uses the parsed result rather than the raw attribute text, so what
    // reaches `src` (and the authenticated fetch) is a URL we validated.
    const target = toSafeImageUrl(planted);
    if (!target) {
      image.removeAttribute(ATTACHMENT_IMAGE_ATTR);
      continue;
    }

    const load = ctx.onLoadImage;
    if (!load) {
      // No authenticated loader — fall back to the resolved URL directly.
      if (image.getAttribute("src") !== target) {
        image.setAttribute("src", target);
      }
      continue;
    }

    const cached = ctx.cache.get(target);
    if (cached) {
      if (image.getAttribute("src") !== cached) {
        image.setAttribute("src", cached);
      }
      continue;
    }

    if (ctx.failed.has(target)) {
      // Stops the stylesheet keeping room for an image that is not coming.
      image.setAttribute(IMAGE_FAILED_ATTR, "");
      continue;
    }
    if (ctx.inFlight.has(target)) {
      continue;
    }
    ctx.inFlight.add(target);
    void load(target)
      .then((objectUrl) => {
        ctx.cache.set(target, objectUrl);
      })
      .catch(() => {
        ctx.failed.add(target);
      })
      .finally(() => {
        ctx.inFlight.delete(target);
        ctx.onSettled();
      });
  }
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Resolves an in-page link href to an absolute wiki page path.
 *
 * Returns null for links that should be left to default browser handling
 * (external URLs with a scheme, protocol-relative URLs, and pure fragments).
 *
 * Relative links resolve against the current page path using standard URL
 * semantics (e.g. from "/A/B", "C" -> "/A/C", "../D" -> "/D").
 */
/**
 * Resolves a link's href against the current page, to an absolute wiki path.
 *
 * Returns the path **still percent-encoded**, and that is the point. Azure
 * DevOps escapes a literal hyphen in a page title as `%2D`, because in a stored
 * file name a hyphen means a space — "List - Firewall rules" is written
 * `List-%2D-Firewall-rules`. Decoding here collapsed that escape into an
 * ordinary hyphen, and by the time anything tried to work out which hyphens had
 * been spaces the information was gone: every such link 404'd (GitHub #29).
 *
 * So this does one job — relative to absolute — and leaves working out which
 * spelling of the path names a page to the caller, which is the only place that
 * can try more than one.
 */
function resolveInternalPath(href: string, currentPath: string): string | null {
  if (!href || href.startsWith("#") || href.startsWith("//") || HAS_SCHEME.test(href)) {
    return null;
  }

  try {
    const base = "http://wiki" + encodeURI(currentPath.startsWith("/") ? currentPath : `/${currentPath}`);
    return new URL(href, base).pathname;
  } catch {
    return null;
  }
}

export function MarkdownPreview({
  markdown,
  currentPath,
  subPages,
  onLoadMention,
  onLoadQueryTable,
  onLoadQueryChart,
  onLoadWorkItemTree,
  onLoadQueryTree,
  onLoadQueryCount,
  onLoadPullRequests,
  dashboardProjectUrl,
  onLoadWorkItemBadge,
  onNavigate,
  onOpenWorkItem,
  onResolveImageSrc,
  onLoadImage,
  anchor,
  buildHeadingUrl,
  buildPageLinkUrl,
  onHeadingLinkActivated,
  onEditDiagram,
  onToggleTask,
  linkEmbeds,
  sectionEditing,
  onThisPage
}: MarkdownPreviewProps) {
  const previewRef = useRef<HTMLDivElement>(null);
  const narrow = useLayoutMode() === "narrow";
  // A tick is saving. Every checkbox is held read-only until it settles, so a
  // second tick cannot race the first to the same page version.
  const taskSaveInFlightRef = useRef(false);
  const onToggleTaskRef = useRef(onToggleTask);
  onToggleTaskRef.current = onToggleTask;
  const onEditSectionRef = useRef(sectionEditing?.onEdit);
  onEditSectionRef.current = sectionEditing?.onEdit;
  const sectionLines = sectionEditing?.lines;
  const queryCacheRef = useRef(new Map<string, QueryTableResult>());
  const queryErrorCacheRef = useRef(new Map<string, string>());
  const queryInFlightRef = useRef(new Set<string>());
  const chartCacheRef = useRef(new Map<string, QueryChartData>());
  const chartErrorCacheRef = useRef(new Map<string, string>());
  const chartInFlightRef = useRef(new Set<string>());
  const treeCacheRef = useRef(new Map<string, WorkItemTreeData>());
  const treeErrorCacheRef = useRef(new Map<string, string>());
  const treeInFlightRef = useRef(new Set<string>());
  const queryTreeCacheRef = useRef(new Map<string, QueryTreeData>());
  const queryTreeErrorCacheRef = useRef(new Map<string, string>());
  const queryTreeInFlightRef = useRef(new Set<string>());
  const tileCacheRef = useRef(new Map<string, QueryCountData>());
  const tileErrorCacheRef = useRef(new Map<string, string>());
  const tileInFlightRef = useRef(new Set<string>());
  const pullRequestsCacheRef = useRef(new Map<string, PullRequestList>());
  const pullRequestsErrorCacheRef = useRef(new Map<string, string>());
  const pullRequestsInFlightRef = useRef(new Set<string>());
  const workItemCacheRef = useRef(new Map<number, WorkItemBadgeDetails>());
  const workItemInFlightRef = useRef(new Set<number>());
  const workItemFailedRef = useRef(new Set<number>());
  const mentionCacheRef = useRef(new Map<string, MentionIdentity>());
  const mentionInFlightRef = useRef(new Set<string>());
  const mentionFailedRef = useRef(new Set<string>());
  // Attachment image object URLs, keyed by resolved URL (see enrichImages).
  const imageCacheRef = useRef(new Map<string, string>());
  const imageInFlightRef = useRef(new Set<string>());
  const imageFailedRef = useRef(new Set<string>());
  const mountedRef = useRef(true);
  // Tracks the base HTML currently written into the container so enrichment
  // re-runs (an async result arriving, a subpage list changing, a theme change)
  // don't needlessly wipe and rebuild the already-enriched DOM.
  const renderedHtmlRef = useRef<string | undefined>(undefined);
  // Bumped whenever an async enrichment result arrives so the enrichment effect
  // re-runs and re-applies the now-cached result to the current DOM nodes.
  const [enrichmentVersion, setEnrichmentVersion] = useState(0);
  // The image currently shown in the click-to-zoom lightbox, if any, along with
  // its authored wiki path when that image is an editable draw.io diagram.
  const [lightboxSrc, setLightboxSrc] = useState<string | undefined>(undefined);
  const [lightboxDiagram, setLightboxDiagram] = useState<string | undefined>(undefined);
  // Serialized SVG of the Mermaid diagram open in the pan/zoom overlay, if any.
  const [mermaidZoom, setMermaidZoom] = useState<string | undefined>(undefined);
  // The page's headings, for "On this page" in the narrow layout.
  const [outline, setOutline] = useState<readonly OutlineEntry[]>([]);
  const showOutline = Boolean(onThisPage) && narrow;
  const themeMode = useThemeMode();

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const bumpEnrichment = useCallback(() => {
    if (mountedRef.current) {
      setEnrichmentVersion((version) => version + 1);
    }
  }, []);
  const html = useMemo(() => {
    const sanitizedHtml = sanitizeRenderedHtml(markdownRenderer.render(markdown, { linkEmbeds, dashboardProjectUrl }));
    return currentPath && onResolveImageSrc
      ? resolveImageSources(sanitizedHtml, currentPath, onResolveImageSrc)
      : sanitizedHtml;
  }, [currentPath, dashboardProjectUrl, linkEmbeds, markdown, onResolveImageSrc]);

  // PowerWiki owns the preview container's DOM directly rather than handing it
  // to React through dangerouslySetInnerHTML. React only ever sees an empty
  // <div>, so it can never rewrite the subtree during an unrelated re-render and
  // wipe the query/work-item enrichment layered on top of the base HTML — the
  // race that previously left placeholders stuck as "Loading query."/plain "#N"
  // after navigating between pages or resizing the split editor.
  //
  // Everything runs in one layout effect, before the browser paints, so the
  // base HTML is written and cache-hit enrichment applied atomically with no
  // window where a raw placeholder is visible or unprocessed. The effect also
  // re-runs on an enrichmentVersion bump to fold in async results, re-querying
  // the live container each time so it self-heals after any rebuild.
  useLayoutEffect(() => {
    const container = previewRef.current;
    if (!container) {
      return;
    }

    // Rebuild the base HTML only when it actually changed. On an enrichment
    // re-run (same html, new async data) we keep the existing nodes and simply
    // re-apply enrichment, which is idempotent.
    if (renderedHtmlRef.current !== html) {
      container.innerHTML = html;
      renderedHtmlRef.current = html;
    }

    fillSubPagePlaceholders(container, subPages);
    enrichQueryCharts(container, {
      cache: chartCacheRef.current,
      errorCache: chartErrorCacheRef.current,
      inFlight: chartInFlightRef.current,
      onLoadQueryChart,
      onSettled: bumpEnrichment,
    });
    enrichWorkItemTrees(container, {
      cache: treeCacheRef.current,
      errorCache: treeErrorCacheRef.current,
      inFlight: treeInFlightRef.current,
      onLoadWorkItemTree,
      onSettled: bumpEnrichment,
      narrow,
    });
    enrichQueryTrees(container, {
      cache: queryTreeCacheRef.current,
      errorCache: queryTreeErrorCacheRef.current,
      inFlight: queryTreeInFlightRef.current,
      onLoadQueryTree,
      onSettled: bumpEnrichment,
      narrow,
    });
    enrichQueryTiles(container, {
      cache: tileCacheRef.current,
      errorCache: tileErrorCacheRef.current,
      inFlight: tileInFlightRef.current,
      onLoadQueryCount,
      onSettled: bumpEnrichment,
    });
    enrichPullRequests(container, {
      cache: pullRequestsCacheRef.current,
      errorCache: pullRequestsErrorCacheRef.current,
      inFlight: pullRequestsInFlightRef.current,
      onLoadPullRequests,
      onSettled: bumpEnrichment,
    });
    // After the chart and tree passes (a tree on a query that is not a tree
    // query shows its table too) and before the table pass, so a table the
    // reader asked for starts loading now.
    syncQueryFallbacks(container);
    enrichQueryTables(container, {
      cache: queryCacheRef.current,
      errorCache: queryErrorCacheRef.current,
      inFlight: queryInFlightRef.current,
      onLoadQueryTable,
      onSettled: bumpEnrichment,
    });
    addQueryFallbackToggles(container);
    enrichWorkItemBadges(container, {
      cache: workItemCacheRef.current,
      failed: workItemFailedRef.current,
      inFlight: workItemInFlightRef.current,
      onLoadWorkItemBadge,
      onSettled: bumpEnrichment,
    });
    enrichMentions(container, {
      cache: mentionCacheRef.current,
      failed: mentionFailedRef.current,
      inFlight: mentionInFlightRef.current,
      onLoadMention,
      onSettled: bumpEnrichment,
    });
    enrichImages(container, {
      cache: imageCacheRef.current,
      inFlight: imageInFlightRef.current,
      failed: imageFailedRef.current,
      onLoadImage,
      onSettled: bumpEnrichment,
    });
    addCopyButtons(container);
    prepareTableCards(container, narrow);
    if (onEditDiagram) {
      addDiagramTools(container, ATTACHMENT_SOURCE_ATTR);
    }
    setTaskCheckboxesInteractive(container, Boolean(onToggleTask) && !taskSaveInFlightRef.current);
    rewriteHeadingLinks(container, buildHeadingUrl);
    syncSectionEditButtons(container, sectionLines);
    if (currentPath) {
      rewritePageLinks(container, currentPath, buildPageLinkUrl);
    }
    void highlightCodeBlocks(container);
    void renderMath(container);
    if (showOutline) {
      const next = collectPageOutline(container);
      setOutline((current) => (sameOutline(current, next) ? current : next));
    }
  }, [buildHeadingUrl, buildPageLinkUrl, bumpEnrichment, currentPath, enrichmentVersion, html, onEditDiagram, onLoadImage, onLoadMention, onLoadPullRequests, onLoadQueryChart, onLoadQueryCount, onLoadQueryTable, onLoadQueryTree, onLoadWorkItemBadge, onLoadWorkItemTree, onToggleTask, sectionLines, subPages, narrow, showOutline]);

  // Release the attachment object URLs this preview created when it unmounts.
  useEffect(() => {
    const cache = imageCacheRef.current;
    return () => {
      for (const objectUrl of cache.values()) {
        URL.revokeObjectURL(objectUrl);
      }
      cache.clear();
    };
  }, []);

  // Once the page content (and its heavy enrichment) is in the DOM, scroll the
  // requested heading into view. Deferred so mermaid/query layout settles first.
  useEffect(() => {
    const container = previewRef.current;
    if (!container || !anchor) {
      return;
    }

    const timer = window.setTimeout(() => {
      const target = findHeading(container, anchor);
      target?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 300);
    return () => window.clearTimeout(timer);
  }, [anchor, html]);

  // Mermaid runs in its own layout effect (after the one above, by declaration
  // order) so a host theme change re-renders diagrams without disturbing the
  // query/work-item enrichment. It also re-runs on an enrichment bump, because
  // a query chart arrives as Mermaid source after its query loads; diagrams
  // already drawn are skipped, so that pass only draws the new ones.
  useLayoutEffect(() => {
    const container = previewRef.current;
    if (!container) {
      return;
    }

    void renderMermaidDiagrams(container, themeMode).then(() => {
      keepDiagramsReadable(container, narrow);
      addMermaidToolbars(container);
      wireWorkItemTreeNodes(container);
    });
  }, [enrichmentVersion, html, narrow, themeMode]);

  // "On this page": scroll to the heading and put it in the address, as a
  // heading permalink does.
  const jumpToHeading = useCallback(
    (slug: string) => {
      findHeading(previewRef.current, slug)?.scrollIntoView({ behavior: "smooth", block: "start" });
      onHeadingLinkActivated?.(slug);
    },
    [onHeadingLinkActivated]
  );

  function handleTaskCheckbox(checkbox: HTMLInputElement, event: React.MouseEvent<HTMLDivElement>) {
    const toggle = onToggleTaskRef.current;
    const line = Number(checkbox.getAttribute(TASK_LINE_ATTR));
    if (!toggle || taskSaveInFlightRef.current || !Number.isInteger(line) || line < 1) {
      event.preventDefault();
      return;
    }

    // The browser has already flipped the box; that is the reader's choice.
    const checked = checkbox.checked;
    taskSaveInFlightRef.current = true;
    const container = previewRef.current;
    if (container) {
      setTaskCheckboxesInteractive(container, false);
    }

    void toggle(line, checked)
      .catch(() => false)
      .then((kept) => {
        if (!kept && checkbox.isConnected) {
          checkbox.checked = !checked;
        }
      })
      .finally(() => {
        taskSaveInFlightRef.current = false;
        const current = previewRef.current;
        if (mountedRef.current && current) {
          setTaskCheckboxesInteractive(current, Boolean(onToggleTaskRef.current));
        }
      });
  }

  function handleClick(event: React.MouseEvent<HTMLDivElement>) {
    // A task checkbox, before the modifier check: Ctrl+click on a checkbox
    // still means "tick it", not "open in a new tab".
    const taskCheckbox = (event.target as HTMLElement).closest<HTMLInputElement>(TASK_CHECKBOX_SELECTOR);
    if (taskCheckbox) {
      handleTaskCheckbox(taskCheckbox, event);
      return;
    }

    // Ignore modified clicks so users can still open links in a new tab.
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return;
    }

    // A wide table's "Show as table" / "Show as cards" (narrow layout).
    if (switchTableView(event.target)) {
      event.preventDefault();
      return;
    }

    // A work item tree's "Show list" / "Show diagram": repaint it in the other
    // view, and keep keyboard focus on the toggle that replaces this one.
    const switchedTree = switchWorkItemTreeView(event.target);
    if (switchedTree) {
      event.preventDefault();
      bumpEnrichment();
      window.setTimeout(() => switchedTree.querySelector<HTMLElement>(`[${TREE_VIEW_TOGGLE_ATTR}]`)?.focus(), 0);
      return;
    }

    // A chart or tree drawn from a query table: "Show table" and back.
    const switchedFallback = switchQueryFallbackView(event.target);
    if (switchedFallback) {
      event.preventDefault();
      bumpEnrichment();
      window.setTimeout(() => {
        const visible = Array.from(switchedFallback.querySelectorAll<HTMLElement>(FALLBACK_TOGGLE_SELECTOR)).find(
          (toggle) => !toggle.closest("[hidden]")
        );
        visible?.focus();
      }, 0);
      return;
    }

    // A list tree's expand/collapse arrow, before the item it sits in opens.
    if (handleTreeListClick(event.target)) {
      event.preventDefault();
      return;
    }

    const mermaidButton = (event.target as HTMLElement).closest<HTMLElement>("[data-mermaid-action]");
    if (mermaidButton) {
      event.preventDefault();
      const svg = mermaidButton.closest("pre")?.querySelector("svg");
      const action = mermaidButton.getAttribute("data-mermaid-action");
      if (svg) {
        if (action === "zoom") {
          setMermaidZoom(svg.outerHTML);
        } else if (action === "svg") {
          downloadMermaidSvg(svg);
        }
      }
      return;
    }

    // Checked before the image handler below, so clicking "Edit diagram" opens
    // the editor rather than the zoom lightbox.
    const diagramButton = (event.target as HTMLElement).closest<HTMLElement>(DIAGRAM_EDIT_SELECTOR);
    if (diagramButton && onEditDiagram) {
      event.preventDefault();
      const source = diagramButton.getAttribute(DIAGRAM_SOURCE_ATTR);
      if (source) {
        onEditDiagram(source);
      }
      return;
    }

    const copyButton = (event.target as HTMLElement).closest<HTMLButtonElement>(".powerwiki-copy-code");
    if (copyButton) {
      event.preventDefault();
      const code = copyButton.closest("pre")?.querySelector("code");
      if (code) {
        void copyToClipboard(code.textContent ?? "").then((ok) => {
          // Where nothing could copy, the code is selected for the browser's
          // own Copy (a phone's selection menu, or Ctrl+C).
          if (!ok) {
            selectElementText(code);
          }
          copyButton.textContent = ok ? "Copied" : narrow ? "Selected" : "Press Ctrl+C";
          window.setTimeout(() => {
            copyButton.textContent = "Copy";
          }, 1500);
        });
      }
      return;
    }

    // Click a content image (not one that is itself a link) to zoom it. A
    // diagram carries its authored path so the overlay can offer to edit it.
    const image = (event.target as HTMLElement).closest<HTMLImageElement>("img");
    if (image && !image.closest("a")) {
      event.preventDefault();
      setLightboxSrc(image.currentSrc || image.src);
      const source = image.getAttribute(ATTACHMENT_SOURCE_ATTR) ?? "";
      setLightboxDiagram(onEditDiagram && isDrawioPath(source) ? source : undefined);
      return;
    }

    // A heading's "edit this section" button, before the permalink beside it.
    const sectionLine = sectionEditLineFromEvent(event.target);
    if (sectionLine !== undefined) {
      event.preventDefault();
      onEditSectionRef.current?.(sectionLine);
      return;
    }

    // Heading permalink: scroll to the heading, copy a shareable link, and
    // reflect it in the route — never let the browser follow the absolute href
    // (that would load Azure DevOps inside the extension iframe).
    const headingLink = (event.target as HTMLElement).closest<HTMLAnchorElement>("a.powerwiki-heading-anchor");
    if (headingLink) {
      event.preventDefault();
      const slug = headingSlug(headingLink);
      if (slug) {
        const heading = headingLink.closest<HTMLElement>("h1,h2,h3,h4,h5,h6");
        (heading ?? findHeading(previewRef.current, slug))?.scrollIntoView({ behavior: "smooth", block: "start" });
        const shareUrl = buildHeadingUrl?.(slug);
        if (shareUrl) {
          void copyToClipboard(shareUrl).then((ok) => flashHeadingCopied(headingLink, ok));
        }
        onHeadingLinkActivated?.(slug);
      }
      return;
    }

    // A work item drawn in a work item tree (an SVG node, not a link).
    const treeItemId = treeItemIdFromEvent(event.target);
    if (treeItemId !== undefined && onOpenWorkItem) {
      event.preventDefault();
      onOpenWorkItem(treeItemId);
      return;
    }

    // On a phone a diagram fits the page, so tapping it opens it full screen
    // to pinch and pan; a hover toolbar is no use to a finger.
    if (narrow) {
      const diagram = (event.target as HTMLElement).closest<HTMLElement>("pre.mermaid-rendered");
      const svg = diagram?.querySelector("svg");
      if (svg && !(event.target as HTMLElement).closest("a")) {
        event.preventDefault();
        setMermaidZoom(svg.outerHTML);
        return;
      }
    }

    const workItemLink = (event.target as HTMLElement).closest<HTMLElement>(WORK_ITEM_SELECTOR);
    const workItemId = workItemLink ? Number(workItemLink.getAttribute(WORK_ITEM_ATTR)) : 0;
    if (workItemId > 0 && onOpenWorkItem) {
      event.preventDefault();
      onOpenWorkItem(workItemId);
      return;
    }

    const anchor = (event.target as HTMLElement).closest("a");
    if (!anchor) {
      return;
    }

    const rewrittenHref = anchor.getAttribute(PAGE_LINK_HREF_ATTR);
    // A page link with an absolute href: a modified click (new tab or window)
    // is left to the browser, which now has a URL that works outside the iframe.
    if (rewrittenHref && (event.ctrlKey || event.metaKey || event.shiftKey)) {
      return;
    }

    const href = rewrittenHref ?? anchor.getAttribute("href");
    if (!href) {
      return;
    }

    // Keep footnote navigation inside this preview, including the return link.
    if (href.startsWith("#") && (anchor.closest(".footnote-ref") || anchor.classList.contains("footnote-backref"))) {
      event.preventDefault();
      const id = href.slice(1);
      const selector = anchor.classList.contains("footnote-backref") ? ".footnote-anchor[id]" : ".footnote-item[id]";
      const target = Array.from(previewRef.current?.querySelectorAll<HTMLElement>(selector) ?? [])
        .find((element) => element.id === id);
      if (target) {
        target.scrollIntoView({ behavior: "smooth", block: "center" });
      }
      return;
    }

    // External links: open in a new tab (the extension runs inside an iframe).
    if (HAS_SCHEME.test(href) || href.startsWith("//")) {
      anchor.setAttribute("target", "_blank");
      anchor.setAttribute("rel", "noopener noreferrer");
      return;
    }

    const targetPath = currentPath ? resolveInternalPath(href, currentPath) : null;
    if (targetPath && onNavigate) {
      event.preventDefault();
      onNavigate(targetPath);
    }
  }

  // Work item tree nodes are SVG groups with a tab stop; Enter or Space opens
  // the work item, as a click does. In a list tree the arrow keys move and
  // expand or collapse, per the WAI-ARIA tree pattern.
  function handleKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (!event.defaultPrevented && !event.altKey && !event.ctrlKey && !event.metaKey && handleTreeListKey(event.key, event.target)) {
      event.preventDefault();
      return;
    }
    if ((event.key !== "Enter" && event.key !== " ") || event.defaultPrevented || !onOpenWorkItem) {
      return;
    }
    const treeItemId = treeItemIdFromEvent(event.target);
    if (treeItemId !== undefined) {
      event.preventDefault();
      onOpenWorkItem(treeItemId);
    }
  }

  return (
    <>
      {showOutline ? <OnThisPage entries={outline} onJump={jumpToHeading} /> : null}
      <div
        className={themeMode === "dark" ? "markdown-preview pw-dark" : "markdown-preview"}
        onClick={handleClick}
        onKeyDown={handleKeyDown}
        ref={previewRef}
      />
      {lightboxSrc ? (
        <ZoomPanOverlay
          action={
            lightboxDiagram && onEditDiagram
              ? {
                  label: "Edit diagram",
                  onActivate: () => {
                    const source = lightboxDiagram;
                    setLightboxSrc(undefined);
                    setLightboxDiagram(undefined);
                    onEditDiagram(source);
                  },
                }
              : undefined
          }
          contentClassName="powerwiki-image-zoom-content"
          maxInitialScale={1}
          onClose={() => {
            setLightboxSrc(undefined);
            setLightboxDiagram(undefined);
          }}
        >
          <img alt="" src={lightboxSrc} />
        </ZoomPanOverlay>
      ) : null}
      {mermaidZoom ? (
        <ZoomPanOverlay
          contentClassName="powerwiki-mermaid-zoom-content"
          onClose={() => setMermaidZoom(undefined)}
          rootClassName="powerwiki-mermaid-zoom"
        >
          <div dangerouslySetInnerHTML={{ __html: mermaidZoom }} />
        </ZoomPanOverlay>
      ) : null}
    </>
  );
}

interface QueryEnrichmentContext {
  readonly cache: Map<string, QueryTableResult>;
  readonly errorCache: Map<string, string>;
  readonly inFlight: Set<string>;
  readonly onLoadQueryTable?: (queryId: string) => Promise<QueryTableResult>;
  readonly onSettled: () => void;
}

interface WorkItemEnrichmentContext {
  readonly cache: Map<number, WorkItemBadgeDetails>;
  readonly failed: Set<number>;
  readonly inFlight: Set<number>;
  readonly onLoadWorkItemBadge?: (id: number) => Promise<WorkItemBadgeDetails>;
  readonly onSettled: () => void;
}

interface MentionEnrichmentContext {
  readonly cache: Map<string, MentionIdentity>;
  readonly failed: Set<string>;
  readonly inFlight: Set<string>;
  readonly onLoadMention?: (id: string) => Promise<MentionIdentity>;
  readonly onSettled: () => void;
}

/**
 * Enables or disables every task list checkbox the renderer produced. They are
 * rendered disabled, so a preview that cannot save never shows a box that looks
 * clickable; the class lets the stylesheet give the clickable ones a pointer.
 */
function setTaskCheckboxesInteractive(container: HTMLElement, interactive: boolean): void {
  for (const checkbox of Array.from(container.querySelectorAll<HTMLInputElement>(TASK_CHECKBOX_SELECTOR))) {
    checkbox.disabled = !interactive;
    checkbox.classList.toggle("powerwiki-task-interactive", interactive);
  }
}

/** Fills every [[_TOSP_]] table-of-subpages placeholder in the container. */
function fillSubPagePlaceholders(container: HTMLElement, subPages: readonly WikiSubPage[] | undefined): void {
  const placeholders = Array.from(container.querySelectorAll(TOSP_PLACEHOLDER_SELECTOR));
  for (const placeholder of placeholders) {
    placeholder.replaceChildren();

    if (!subPages || subPages.length === 0) {
      const empty = document.createElement("p");
      empty.className = "powerwiki-subpages-empty";
      empty.textContent = "No subpages.";
      placeholder.appendChild(empty);
      continue;
    }

    const list = document.createElement("ul");
    for (const subPage of subPages) {
      const item = document.createElement("li");
      const anchor = document.createElement("a");
      // Absolute wiki path; handleClick resolves it to an in-app navigation.
      anchor.setAttribute("href", encodeURI(subPage.path));
      anchor.textContent = subPage.title;
      item.appendChild(anchor);
      list.appendChild(item);
    }
    placeholder.appendChild(list);
  }
}

/**
 * Applies cached query results (or kicks off a single load per query id) to
 * every query-table placeholder currently in the container. Safe to call
 * repeatedly: it re-queries the live DOM and only starts a load when there is
 * no cached result, error, or in-flight request for that query.
 */
function enrichQueryTables(container: HTMLElement, ctx: QueryEnrichmentContext): void {
  const queryTables = Array.from(container.querySelectorAll<HTMLElement>(QUERY_TABLE_SELECTOR));
  for (const queryTable of queryTables) {
    const queryId = queryTable.getAttribute(QUERY_TABLE_ATTR);
    if (!queryId) {
      continue;
    }

    const cachedResult = ctx.cache.get(queryId);
    if (cachedResult) {
      renderQueryResult(queryTable, cachedResult);
      continue;
    }

    const cachedError = ctx.errorCache.get(queryId);
    if (cachedError) {
      renderQueryMessage(queryTable, cachedError);
      continue;
    }

    renderQueryLoading(queryTable, queryId);

    const load = ctx.onLoadQueryTable;
    if (!load) {
      const unavailable = "Azure Boards query rendering is unavailable.";
      ctx.errorCache.set(queryId, unavailable);
      renderQueryMessage(queryTable, unavailable);
      continue;
    }

    // Only one in-flight request per query id; the settled callback re-runs
    // enrichment and paints the cached result on the current node.
    if (ctx.inFlight.has(queryId)) {
      continue;
    }
    ctx.inFlight.add(queryId);
    void load(queryId)
      .then((result) => {
        ctx.cache.set(queryId, result);
        ctx.errorCache.delete(queryId);
      })
      .catch((error: unknown) => {
        ctx.errorCache.set(queryId, formatQueryError(error));
      })
      .finally(() => {
        ctx.inFlight.delete(queryId);
        ctx.onSettled();
      });
  }
}

/**
 * Enriches every inline work-item badge in the container with the work item's
 * type/title/state, loading details once per id. Badges keep opening the native
 * work item form even when enrichment fails, so a failed load leaves the basic
 * badge in place and is not retried.
 */
function enrichWorkItemBadges(container: HTMLElement, ctx: WorkItemEnrichmentContext): void {
  // Query-table id and title links carry the work-item id (so a click opens the
  // item) but are intentionally rendered as plain links, so they are excluded here.
  const badges = Array.from(
    container.querySelectorAll<HTMLElement>(
      `${WORK_ITEM_SELECTOR}:not(.powerwiki-query-id-link):not(.powerwiki-query-title-link)`
    )
  );
  for (const badge of badges) {
    const id = Number(badge.getAttribute(WORK_ITEM_ATTR));
    if (!Number.isInteger(id) || id <= 0) {
      continue;
    }

    const cachedBadge = ctx.cache.get(id);
    if (cachedBadge) {
      renderWorkItemBadge(badge, cachedBadge);
      continue;
    }

    renderWorkItemBadge(badge, { id });

    const load = ctx.onLoadWorkItemBadge;
    if (!load || ctx.failed.has(id) || ctx.inFlight.has(id)) {
      continue;
    }
    ctx.inFlight.add(id);
    void load(id)
      .then((details) => {
        ctx.cache.set(id, details);
      })
      .catch(() => {
        ctx.failed.add(id);
      })
      .finally(() => {
        ctx.inFlight.delete(id);
        ctx.onSettled();
      });
  }
}

/**
 * Replaces every `@<guid>` mention placeholder with the person's display name,
 * resolving each id once. A mention whose identity can't be resolved keeps a
 * neutral label (with the id on hover) rather than exposing the raw GUID, and is
 * not retried.
 */
function enrichMentions(container: HTMLElement, ctx: MentionEnrichmentContext): void {
  for (const mention of Array.from(container.querySelectorAll<HTMLElement>(MENTION_SELECTOR))) {
    const id = mention.getAttribute(MENTION_ATTR);
    if (!id) {
      continue;
    }

    const cached = ctx.cache.get(id);
    if (cached) {
      renderMention(mention, cached);
      continue;
    }

    const load = ctx.onLoadMention;
    if (!load || ctx.failed.has(id)) {
      renderMention(mention, undefined);
      continue;
    }

    if (ctx.inFlight.has(id)) {
      continue;
    }
    ctx.inFlight.add(id);
    void load(id)
      .then((identity) => {
        ctx.cache.set(id, identity);
      })
      .catch(() => {
        ctx.failed.add(id);
      })
      .finally(() => {
        ctx.inFlight.delete(id);
        ctx.onSettled();
      });
  }
}

/** Paints a mention chip. Pass no identity for the unresolved fallback. */
export function renderMention(element: HTMLElement, identity: MentionIdentity | undefined): void {
  const id = element.getAttribute(MENTION_ATTR) ?? "";
  element.textContent = identity ? `@${identity.displayName}` : "@unknown user";
  element.title = identity?.uniqueName ?? id;
  element.classList.toggle("powerwiki-mention-unresolved", !identity);
}

function renderQueryLoading(container: HTMLElement, queryId: string): void {
  container.replaceChildren();
  container.classList.remove("powerwiki-query-table-error");

  const message = document.createElement("p");
  message.className = "powerwiki-query-table-status";
  message.textContent = `Loading query ${queryId}.`;
  container.appendChild(message);
}

export function renderQueryMessage(container: HTMLElement, message: string): void {
  container.replaceChildren();
  container.classList.add("powerwiki-query-table-error");

  const paragraph = document.createElement("p");
  paragraph.className = "powerwiki-query-table-status";
  paragraph.textContent = message;
  container.appendChild(paragraph);
}

export interface RenderQueryOptions {
  /** Start tree rows collapsed to their roots. Defaults to true. */
  readonly initiallyCollapsed?: boolean;
}

export function renderQueryResult(
  container: HTMLElement,
  result: QueryTableResult,
  options: RenderQueryOptions = {}
): void {
  container.replaceChildren();
  container.classList.remove("powerwiki-query-table-error");

  const header = document.createElement("div");
  header.className = "powerwiki-query-table-header";

  const title = document.createElement("strong");
  title.textContent = result.name ?? "Azure Boards query";
  header.appendChild(title);

  const itemCount = result.isTree ? countTreeRows(result.rows) : result.rows.length;
  const count = document.createElement("span");
  count.textContent = `${itemCount} item${itemCount === 1 ? "" : "s"}`;
  header.appendChild(count);

  if (result.nativeUrl) {
    const nativeLink = document.createElement("a");
    nativeLink.href = result.nativeUrl;
    nativeLink.rel = "noopener noreferrer";
    nativeLink.target = "_blank";
    nativeLink.textContent = "Open in Azure DevOps";
    header.appendChild(nativeLink);
  }

  container.appendChild(header);

  if (result.rows.length === 0) {
    const empty = document.createElement("p");
    empty.className = "powerwiki-query-table-status";
    empty.textContent = "No work items matched this query.";
    container.appendChild(empty);
    return;
  }

  const scroller = document.createElement("div");
  scroller.className = "powerwiki-query-table-scroll";
  const table = document.createElement("table");
  const head = document.createElement("thead");
  const headRow = document.createElement("tr");

  for (const column of result.columns) {
    const cell = document.createElement("th");
    cell.scope = "col";
    cell.textContent = column.name;
    headRow.appendChild(cell);
  }

  head.appendChild(headRow);
  table.appendChild(head);

  const body = document.createElement("tbody");
  const initiallyCollapsed = options.initiallyCollapsed ?? true;
  appendQueryRows(body, result.rows, result, 0, initiallyCollapsed);
  if (result.isTree && initiallyCollapsed) {
    refreshTreeVisibility(body);
  }
  table.appendChild(body);
  scroller.appendChild(table);
  container.appendChild(scroller);
}

/** Longest plain-text value shown inline before it is clipped with an ellipsis. */
const MAX_QUERY_CELL_TEXT = 500;

/** Total number of work items across a tree's roots and their descendants. */
function countTreeRows(rows: readonly QueryTableRow[]): number {
  return rows.reduce((total, row) => total + 1 + countTreeRows(row.children ?? []), 0);
}

/**
 * Appends a set of query rows to the table body. For tree results the first
 * column is indented by depth and gains an expand/collapse toggle; children are
 * emitted immediately after their parent so a single visibility pass can hide
 * collapsed subtrees.
 */
function appendQueryRows(
  body: HTMLElement,
  rows: readonly QueryTableRow[],
  result: QueryTableResult,
  depth: number,
  initiallyCollapsed: boolean
): void {
  for (const row of rows) {
    const hasChildren = (row.children?.length ?? 0) > 0;
    const tableRow = document.createElement("tr");
    tableRow.dataset.depth = String(depth);
    if (hasChildren && initiallyCollapsed) {
      tableRow.classList.add("powerwiki-query-collapsed");
    }

    result.columns.forEach((column, index) => {
      const cell = document.createElement("td");

      if (result.isTree && index === 0) {
        cell.className = "powerwiki-query-tree-cell";
        cell.style.paddingLeft = `${8 + depth * 18}px`;
        cell.appendChild(hasChildren ? createTreeToggle(tableRow, body) : createTreeSpacer());
        const content = document.createElement("span");
        content.className = "powerwiki-query-tree-content";
        fillQueryCell(content, row, column, result);
        cell.appendChild(content);
      } else {
        fillQueryCell(cell, row, column, result);
      }

      tableRow.appendChild(cell);
    });

    body.appendChild(tableRow);

    if (hasChildren) {
      appendQueryRows(body, row.children ?? [], result, depth + 1, initiallyCollapsed);
    }
  }
}

/**
 * Renders one cell's value: the id link, the type-icon + title link, an HTML
 * field flattened to clipped plain text, or plain text.
 */
function fillQueryCell(
  cell: HTMLElement,
  row: QueryTableRow,
  column: QueryTableColumn,
  result: QueryTableResult
): void {
  const value = row.values.get(column.referenceName) ?? "";

  if (column.referenceName === "System.Id") {
    // A plain hyperlinked id inside a query table (not a full work-item badge —
    // those are too wide for a dense table). The query-id-link class both styles
    // it as a plain link and opts it out of badge enrichment; it keeps the
    // work-item id attribute so a click still opens the item.
    const link = document.createElement("a");
    link.href = "#";
    link.className = "powerwiki-query-id-link";
    link.setAttribute(WORK_ITEM_ATTR, String(row.id));
    link.title = `Open work item ${row.id}`;
    link.textContent = value || String(row.id);
    cell.appendChild(link);
    return;
  }

  if (column.referenceName === "System.Title") {
    fillTitleCell(cell, row, value, result.icons);
    return;
  }

  // HTML fields (Description, Acceptance Criteria, History, …) are flattened to
  // plain text so the table stays dense and free of stray markup.
  const text = value && result.htmlColumns?.has(column.referenceName) ? htmlToPlainText(value) : value;
  setClippedText(cell, text);
}

/** Renders the title cell: the work item type icon followed by a link that opens it. */
function fillTitleCell(
  cell: HTMLElement,
  row: QueryTableRow,
  title: string,
  icons: ReadonlyMap<string, string> | undefined
): void {
  cell.classList.add("powerwiki-query-title-cell");

  const type = row.values.get("System.WorkItemType");
  const svg = type ? icons?.get(type) : undefined;
  if (svg) {
    const icon = document.createElement("span");
    icon.className = "powerwiki-query-wit-icon";
    icon.setAttribute("aria-hidden", "true");
    appendInlineSvg(icon, svg);
    cell.appendChild(icon);
  }

  // The title opens the work item in the same modal as inline id/badge links: it
  // carries the work-item id and the query-title-link class opts it out of badge
  // enrichment while the shared click handler intercepts it.
  const link = document.createElement("a");
  link.href = "#";
  link.className = "powerwiki-query-title-link";
  link.setAttribute(WORK_ITEM_ATTR, String(row.id));
  link.title = `Open ${title || `work item ${row.id}`}`;
  link.textContent = title || String(row.id);
  cell.appendChild(link);
}

/** Sets a cell's text, clipping over-long values and preserving the full text on hover. */
function setClippedText(cell: HTMLElement, text: string): void {
  if (text.length > MAX_QUERY_CELL_TEXT) {
    cell.textContent = `${text.slice(0, MAX_QUERY_CELL_TEXT).trimEnd()}…`;
    cell.title = text;
  } else {
    cell.textContent = text;
  }
}

/** Flattens HTML field markup to a single line of plain text. */
function htmlToPlainText(html: string): string {
  // A DOMParser document is inert: no scripts run and no resources (images) load.
  const doc = new DOMParser().parseFromString(html, "text/html");
  // textContent would otherwise include the source of these elements.
  doc.querySelectorAll("script, style, noscript").forEach((element) => element.remove());
  return (doc.body.textContent ?? "").replace(/\s+/g, " ").trim();
}

/** Parses trusted first-party SVG icon markup and appends it, ignoring anything invalid. */
/** An expand/collapse toggle for a tree row; collapsing hides its descendants. */
function createTreeToggle(tableRow: HTMLElement, body: HTMLElement): HTMLButtonElement {
  const collapsed = tableRow.classList.contains("powerwiki-query-collapsed");
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "powerwiki-query-tree-toggle";
  toggle.setAttribute("aria-expanded", String(!collapsed));
  toggle.setAttribute("aria-label", collapsed ? "Expand" : "Collapse");
  toggle.addEventListener("click", () => {
    const nowCollapsed = tableRow.classList.toggle("powerwiki-query-collapsed");
    toggle.setAttribute("aria-expanded", String(!nowCollapsed));
    toggle.setAttribute("aria-label", nowCollapsed ? "Expand" : "Collapse");
    refreshTreeVisibility(body);
  });
  return toggle;
}

/** A fixed-width placeholder that keeps leaf rows aligned with toggled rows. */
function createTreeSpacer(): HTMLSpanElement {
  const spacer = document.createElement("span");
  spacer.className = "powerwiki-query-tree-spacer";
  return spacer;
}

/**
 * Recomputes row visibility after a toggle: a row is hidden when any of its
 * ancestors is collapsed. Rows are in document order with a `data-depth`, so a
 * single pass with a stack of active collapsed depths suffices.
 */
function refreshTreeVisibility(body: HTMLElement): void {
  const collapsedDepths: number[] = [];

  for (const child of Array.from(body.children)) {
    const tableRow = child as HTMLElement;
    const depth = Number(tableRow.dataset.depth ?? "0");

    while (collapsedDepths.length > 0 && depth <= collapsedDepths[collapsedDepths.length - 1]) {
      collapsedDepths.pop();
    }

    tableRow.hidden = collapsedDepths.length > 0;

    if (!tableRow.hidden && tableRow.classList.contains("powerwiki-query-collapsed")) {
      collapsedDepths.push(depth);
    }
  }
}

export function renderWorkItemBadge(badge: HTMLElement, details: WorkItemBadgeDetails): void {
  const titleParts = [
    details.type,
    `#${details.id}`,
    details.title,
    details.state ? `(${details.state})` : undefined
  ].filter(Boolean);

  badge.title = titleParts.join(" ");
  badge.replaceChildren();
  badge.classList.add("powerwiki-work-item-badge-rich");
  badge.style.setProperty("--pw-work-item-type-color", workItemTypeColor(details.type));

  const marker = document.createElement("span");
  marker.className = "powerwiki-work-item-type-marker";
  marker.setAttribute("aria-hidden", "true");
  badge.appendChild(marker);

  const id = document.createElement("span");
  id.className = "powerwiki-work-item-id";
  id.textContent = String(details.id);
  badge.appendChild(id);

  if (details.title) {
    const title = document.createElement("span");
    title.className = "powerwiki-work-item-title";
    title.textContent = details.title;
    badge.appendChild(title);
  }

  if (details.state) {
    badge.setAttribute("data-powerwiki-work-item-state", details.state);

    const state = document.createElement("span");
    state.className = "powerwiki-work-item-state";

    const stateDot = document.createElement("span");
    stateDot.className = "powerwiki-work-item-state-dot";
    stateDot.setAttribute("aria-hidden", "true");
    state.appendChild(stateDot);
    state.appendChild(document.createTextNode(details.state));
    badge.appendChild(state);
  }
}

function workItemTypeColor(type: string | undefined): string {
  switch (type?.trim().toLowerCase()) {
    case "issue":
      return "#107c10";
    case "bug":
      return "#cc293d";
    case "task":
      return "#0078d4";
    case "user story":
      return "#773b93";
    case "feature":
      return "#773b93";
    case "epic":
      return "#ff7b00";
    default:
      return "#0078d4";
  }
}

function formatQueryError(error: unknown): string {
  if (error instanceof Error) {
    return `Unable to load query: ${error.message}`;
  }

  return "Unable to load query.";
}

function resolveImageSources(
  html: string,
  currentPath: string,
  resolveImageSrc: (src: string, currentPath: string) => string | undefined
): string {
  const template = document.createElement("template");
  template.innerHTML = html;

  for (const image of Array.from(template.content.querySelectorAll("img"))) {
    const src = image.getAttribute("src");
    if (!src) {
      continue;
    }

    const resolvedSrc = resolveImageSrc(src, currentPath);
    if (resolvedSrc) {
      // Stash the resolved (authenticated) URL and drop src so no failing
      // cross-origin request fires; enrichImages fetches it with credentials
      // and swaps in an object URL once the bytes arrive.
      image.setAttribute(ATTACHMENT_IMAGE_ATTR, resolvedSrc);
      image.setAttribute(ATTACHMENT_SOURCE_ATTR, safeDecode(src));
      image.removeAttribute("src");
    }
  }

  return template.innerHTML;
}

/** The heading slug for a permalink, from its heading's id (preferred) or href. */
function headingSlug(link: HTMLElement): string {
  const heading = link.closest<HTMLElement>("h1,h2,h3,h4,h5,h6");
  if (heading?.id) {
    return heading.id;
  }

  const href = link.getAttribute("href") ?? "";
  return href.startsWith("#") ? href.slice(1) : link.dataset.anchorSlug ?? "";
}

function findHeading(container: HTMLElement | null, slug: string): HTMLElement | null {
  if (!container || !slug) {
    return null;
  }

  try {
    return container.querySelector<HTMLElement>(`#${CSS.escape(slug)}`);
  } catch {
    return null;
  }
}

/**
 * Rewrites markdown-it-anchor's default `#slug` heading permalinks to absolute
 * Azure DevOps deep links, so copying a heading link yields a URL that resolves
 * on the Azure DevOps site rather than the extension's CDN iframe. A plain click
 * is still intercepted (scroll in place); a modified click opens the deep link.
 */
function rewriteHeadingLinks(container: HTMLElement, buildHeadingUrl?: (slug: string) => string | undefined): void {
  if (!buildHeadingUrl) {
    return;
  }

  for (const link of Array.from(container.querySelectorAll<HTMLAnchorElement>("a.powerwiki-heading-anchor"))) {
    const slug = headingSlug(link);
    if (!slug) {
      continue;
    }

    link.dataset.anchorSlug = slug;
    const url = buildHeadingUrl(slug);
    if (url) {
      link.setAttribute("href", url);
      link.setAttribute("target", "_blank");
      link.setAttribute("rel", "noopener noreferrer");
    }
  }
}

/**
 * Replaces each in-wiki page link's href with the page's absolute Azure DevOps
 * URL. Left relative, the browser resolves it against the extension iframe's
 * CDN origin, so a link opened in a new tab or copied led to an "Access Denied"
 * page there. The authored href is kept for handleClick, which still turns a
 * plain click into in-app navigation.
 */
function rewritePageLinks(
  container: HTMLElement,
  currentPath: string,
  buildPageLinkUrl?: (path: string, anchor?: string) => string | undefined
): void {
  if (!buildPageLinkUrl) {
    return;
  }

  for (const link of Array.from(container.querySelectorAll<HTMLAnchorElement>("a[href]"))) {
    // Already rewritten on an earlier pass; its href is absolute now anyway.
    if (link.hasAttribute(PAGE_LINK_HREF_ATTR)) {
      continue;
    }

    const href = link.getAttribute("href") ?? "";
    const targetPath = resolveInternalPath(href, currentPath);
    // A link to an attachment is a file, not a page; a page URL would be wrong.
    if (!targetPath || targetPath.startsWith("/.attachments/")) {
      continue;
    }

    const url = buildPageLinkUrl(targetPath, linkFragment(href));
    if (url) {
      link.setAttribute(PAGE_LINK_HREF_ATTR, href);
      link.setAttribute("href", url);
    }
  }
}

/** The heading a link names after its `#`, decoded; undefined if it names none. */
function linkFragment(href: string): string | undefined {
  const index = href.indexOf("#");
  const raw = index < 0 ? "" : href.slice(index + 1);
  if (!raw) {
    return undefined;
  }
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function flashHeadingCopied(link: HTMLElement, ok: boolean): void {
  link.setAttribute("data-powerwiki-copied", ok ? "copied" : "failed");
  window.setTimeout(() => link.removeAttribute("data-powerwiki-copied"), 1400);
}
