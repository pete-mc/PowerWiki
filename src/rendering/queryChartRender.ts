// Paints a `::: query-chart :::` placeholder: a header like the query table's,
// then a <pre class="mermaid"> holding the generated chart source. The live
// preview and the exporters run their usual Mermaid pass afterwards, which
// turns it into an SVG with the reader's theme, the zoom/download toolbar, and
// a rasterised image in Word.

import {
  QUERY_CHART_ATTR,
  QUERY_CHART_GROUP_BY_ATTR,
  QUERY_CHART_TITLE_ATTR,
  QUERY_CHART_TOP_ATTR,
  QUERY_CHART_TYPE_ATTR,
} from "./adoWorkItemsPlugin";
import {
  countQueryValues,
  describeQueryChart,
  isFieldReferenceName,
  isQueryId,
  MAX_CHART_TOP,
  MIN_CHART_TOP,
  toChartSlices,
  toMermaidChart,
  type QueryChartData,
  type QueryChartSpec,
} from "./queryChart";
import { setWidgetBusy } from "./widgetLoading";

/** What the chart currently shows, so a repeat enrichment pass leaves a drawn chart alone. */
const RENDERED_ATTR = "data-powerwiki-chart-rendered";

/**
 * Reads a chart placeholder's parameters back from the DOM. The renderer wrote
 * them from a validated directive, but raw HTML in a page can carry the same
 * attributes, so they are checked again; an invalid set yields undefined.
 */
export function readQueryChartSpec(element: HTMLElement): QueryChartSpec | undefined {
  const queryId = element.getAttribute(QUERY_CHART_ATTR) ?? "";
  const type = element.getAttribute(QUERY_CHART_TYPE_ATTR) ?? "pie";
  const groupBy = element.getAttribute(QUERY_CHART_GROUP_BY_ATTR) ?? "";
  const title = element.getAttribute(QUERY_CHART_TITLE_ATTR) ?? undefined;
  const top = Number(element.getAttribute(QUERY_CHART_TOP_ATTR));

  if (
    !isQueryId(queryId) ||
    (type !== "pie" && type !== "bar") ||
    !isFieldReferenceName(groupBy) ||
    !Number.isInteger(top) ||
    top < MIN_CHART_TOP ||
    top > MAX_CHART_TOP
  ) {
    return undefined;
  }

  return { queryId, type, groupBy, title: title || undefined, top };
}

/** Cache key for a chart's data: the same query grouped by another field is another request. */
export function queryChartKey(spec: Pick<QueryChartSpec, "queryId" | "groupBy">): string {
  return `${spec.queryId}|${spec.groupBy}`;
}

export function renderQueryChartMessage(container: HTMLElement, message: string, isError = true): void {
  const state = `${isError ? "error" : "status"}:${message}`;
  if (container.getAttribute(RENDERED_ATTR) === state) {
    return;
  }
  container.setAttribute(RENDERED_ATTR, state);
  container.replaceChildren();
  container.classList.toggle("powerwiki-query-table-error", isError);

  const paragraph = document.createElement("p");
  paragraph.className = "powerwiki-query-table-status";
  paragraph.textContent = message;
  container.appendChild(paragraph);
}

/**
 * Draws the chart for a loaded query. Idempotent: when the container already
 * shows this exact chart (drawn or still waiting for Mermaid) it is left as is,
 * so re-running enrichment never throws away a rendered SVG.
 */
export function renderQueryChart(container: HTMLElement, spec: QueryChartSpec, data: QueryChartData): void {
  const slices = toChartSlices(countQueryValues(data.values, spec.groupBy), spec.top);
  const source = slices.length > 0 ? toMermaidChart(spec.type, slices, spec.title) : "";
  const state = `chart:${data.name ?? ""}|${data.nativeUrl ?? ""}|${data.values.length}|${source}`;
  if (container.getAttribute(RENDERED_ATTR) === state) {
    return;
  }
  container.setAttribute(RENDERED_ATTR, state);
  container.replaceChildren();
  container.classList.remove("powerwiki-query-table-error");

  const header = document.createElement("div");
  header.className = "powerwiki-query-table-header";

  const title = document.createElement("strong");
  title.textContent = data.name ?? "Azure Boards query";
  header.appendChild(title);

  const count = document.createElement("span");
  count.textContent = `${data.values.length} item${data.values.length === 1 ? "" : "s"}`;
  header.appendChild(count);

  if (data.nativeUrl) {
    const nativeLink = document.createElement("a");
    nativeLink.href = data.nativeUrl;
    nativeLink.rel = "noopener noreferrer";
    nativeLink.target = "_blank";
    nativeLink.textContent = "Open in Azure DevOps";
    header.appendChild(nativeLink);
  }
  container.appendChild(header);

  if (!source) {
    const empty = document.createElement("p");
    empty.className = "powerwiki-query-table-status";
    empty.textContent = "No work items matched this query.";
    container.appendChild(empty);
    return;
  }

  const chart = document.createElement("pre");
  chart.className = "mermaid";
  chart.textContent = source;
  container.appendChild(chart);

  const note = document.createElement("p");
  note.className = "powerwiki-query-chart-note";
  note.textContent = describeQueryChart(spec, data);
  container.appendChild(note);
}

export type QueryChartLoader = (queryId: string, groupBy: string) => Promise<QueryChartData>;

export const QUERY_CHART_UNAVAILABLE = "Azure Boards query charts are unavailable here.";
const INVALID_PLACEHOLDER = "Query chart: the chart's parameters are not valid.";

export interface QueryChartEnrichmentContext {
  readonly cache: Map<string, QueryChartData>;
  readonly errorCache: Map<string, string>;
  readonly inFlight: Set<string>;
  readonly onLoadQueryChart?: QueryChartLoader;
  readonly onSettled: () => void;
}

/**
 * The live preview's pass: paints cached results and starts one load per
 * query and field. Safe to call repeatedly, like the query table's pass.
 */
export function enrichQueryCharts(container: HTMLElement, ctx: QueryChartEnrichmentContext): void {
  for (const element of placeholders(container)) {
    const spec = readQueryChartSpec(element);
    if (!spec) {
      renderQueryChartMessage(element, INVALID_PLACEHOLDER);
      continue;
    }

    setWidgetBusy(element, false);
    const key = queryChartKey(spec);
    const cached = ctx.cache.get(key);
    if (cached) {
      renderQueryChart(element, spec, cached);
      continue;
    }
    const cachedError = ctx.errorCache.get(key);
    if (cachedError) {
      renderQueryChartMessage(element, cachedError);
      continue;
    }

    const load = ctx.onLoadQueryChart;
    if (!load) {
      ctx.errorCache.set(key, QUERY_CHART_UNAVAILABLE);
      renderQueryChartMessage(element, QUERY_CHART_UNAVAILABLE);
      continue;
    }

    renderQueryChartMessage(element, `Loading query ${spec.queryId}.`, false);
    setWidgetBusy(element, true);
    if (ctx.inFlight.has(key)) {
      continue;
    }
    ctx.inFlight.add(key);
    void load(spec.queryId, spec.groupBy)
      .then((data) => {
        ctx.cache.set(key, data);
        ctx.errorCache.delete(key);
      })
      .catch((error: unknown) => {
        ctx.errorCache.set(key, formatChartError(error));
      })
      .finally(() => {
        ctx.inFlight.delete(key);
        ctx.onSettled();
      });
  }
}

/** The exporters' pass: loads each chart once and paints it before Mermaid runs. */
export async function loadQueryChartsForExport(container: HTMLElement, load: QueryChartLoader | undefined): Promise<void> {
  const loaded = new Map<string, Promise<QueryChartData>>();
  for (const element of placeholders(container)) {
    const spec = readQueryChartSpec(element);
    if (!spec) {
      renderQueryChartMessage(element, INVALID_PLACEHOLDER);
      continue;
    }
    if (!load) {
      renderQueryChartMessage(element, QUERY_CHART_UNAVAILABLE);
      continue;
    }
    const key = queryChartKey(spec);
    let data = loaded.get(key);
    if (!data) {
      data = load(spec.queryId, spec.groupBy);
      loaded.set(key, data);
    }
    try {
      renderQueryChart(element, spec, await data);
    } catch (error: unknown) {
      renderQueryChartMessage(element, formatChartError(error));
    }
  }
}

function placeholders(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(`[${QUERY_CHART_ATTR}]`));
}

function formatChartError(error: unknown): string {
  return error instanceof Error ? `Unable to load query chart: ${error.message}` : "Unable to load query chart.";
}
