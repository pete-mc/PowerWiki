// Paints a pull requests widget (dashboardPlugin.ts writes the placeholder):
// a header like the query table's, then one row per pull request with its
// title, author, age and draft or review state, each linking to it.
//
// The repository's link the author wrote under the marker stays visible while
// the list loads and when it cannot be loaded, so the widget still leads
// somewhere useful; once the list is drawn it is hidden.

import {
  PULL_REQUESTS_ATTR,
  PULL_REQUESTS_SELECTOR,
  PULL_REQUESTS_STATUS_ATTR,
  PULL_REQUESTS_TOP_ATTR,
} from "./dashboardPlugin";
import {
  formatPullRequestAge,
  isRepositoryName,
  MAX_PULL_REQUESTS_TOP,
  MIN_PULL_REQUESTS_TOP,
  pullRequestStateLabel,
  type PullRequestList,
  type PullRequestsSpec,
  type PullRequestStatusFilter,
} from "./pullRequests";
import { setWidgetBusy } from "./widgetLoading";

export type PullRequestsLoader = (spec: PullRequestsSpec) => Promise<PullRequestList>;

export const PULL_REQUESTS_UNAVAILABLE = "Azure Repos pull requests are unavailable here.";
const INVALID_PLACEHOLDER = "Pull requests: the widget's parameters are not valid.";
const RENDERED_ATTR = "data-powerwiki-pull-requests-rendered";
const STATUSES: readonly PullRequestStatusFilter[] = ["active", "completed", "abandoned", "all"];

/** Reads a placeholder's parameters back from the DOM, checked again; undefined when invalid. */
export function readPullRequestsSpec(element: HTMLElement): PullRequestsSpec | undefined {
  const repo = element.getAttribute(PULL_REQUESTS_ATTR) ?? "";
  const status = (element.getAttribute(PULL_REQUESTS_STATUS_ATTR) ?? "active") as PullRequestStatusFilter;
  const topText = element.getAttribute(PULL_REQUESTS_TOP_ATTR) ?? "";
  const top = Number(topText);
  if (
    !isRepositoryName(repo) ||
    !STATUSES.includes(status) ||
    !/^\d+$/.test(topText) ||
    top < MIN_PULL_REQUESTS_TOP ||
    top > MAX_PULL_REQUESTS_TOP
  ) {
    return undefined;
  }
  return { repo, status, top };
}

/** Cache key: the same repository with another status or length is another request. */
export function pullRequestsKey(spec: PullRequestsSpec): string {
  return `${spec.repo}|${spec.status}|${spec.top}`;
}

function body(container: HTMLElement): HTMLElement {
  let element = container.querySelector<HTMLElement>(":scope > .powerwiki-pull-requests-body");
  if (!element) {
    element = document.createElement("div");
    element.className = "powerwiki-pull-requests-body";
    container.prepend(element);
  }
  return element;
}

function setFallbackLinkHidden(container: HTMLElement, hidden: boolean): void {
  for (const link of Array.from(container.querySelectorAll<HTMLElement>(":scope > .powerwiki-pull-requests-link"))) {
    link.hidden = hidden;
  }
}

export function renderPullRequestsMessage(container: HTMLElement, message: string, isError = true): void {
  const state = `${isError ? "error" : "status"}:${message}`;
  if (container.getAttribute(RENDERED_ATTR) === state) {
    return;
  }
  container.setAttribute(RENDERED_ATTR, state);
  container.classList.toggle("powerwiki-query-table-error", isError);
  setFallbackLinkHidden(container, false);

  const paragraph = document.createElement("p");
  paragraph.className = "powerwiki-query-table-status";
  paragraph.textContent = message;
  body(container).replaceChildren(paragraph);
}

/** Draws the list. Idempotent; `now` sets the ages, for tests and exports. */
export function renderPullRequests(container: HTMLElement, spec: PullRequestsSpec, data: PullRequestList, now: Date): void {
  const state = `list:${JSON.stringify(data)}|${spec.status}`;
  if (container.getAttribute(RENDERED_ATTR) === state) {
    return;
  }
  container.setAttribute(RENDERED_ATTR, state);
  container.classList.remove("powerwiki-query-table-error");
  setFallbackLinkHidden(container, true);

  const header = document.createElement("div");
  header.className = "powerwiki-query-table-header";
  const title = document.createElement("strong");
  title.textContent = `Pull requests: ${data.repository}`;
  header.appendChild(title);
  const count = document.createElement("span");
  const shown = data.items.length;
  count.textContent = `${shown}${spec.status === "all" ? "" : ` ${spec.status}`}${shown >= spec.top ? " (newest)" : ""}`;
  header.appendChild(count);
  if (data.nativeUrl) {
    const nativeLink = document.createElement("a");
    nativeLink.href = data.nativeUrl;
    nativeLink.rel = "noopener noreferrer";
    nativeLink.target = "_blank";
    nativeLink.textContent = "Open in Azure DevOps";
    header.appendChild(nativeLink);
  }

  const parts: HTMLElement[] = [header];
  if (data.items.length === 0) {
    const empty = document.createElement("p");
    empty.className = "powerwiki-query-table-status";
    empty.textContent =
      spec.status === "all" ? "No pull requests in this repository." : `No ${spec.status} pull requests.`;
    parts.push(empty);
  } else {
    const list = document.createElement("ul");
    list.className = "powerwiki-pull-requests-list";
    for (const item of data.items) {
      const row = document.createElement("li");
      row.className = "powerwiki-pull-request";

      const link = document.createElement(item.url ? "a" : "span");
      link.className = "powerwiki-pull-request-title";
      link.textContent = item.title || `Pull request ${item.id}`;
      if (link instanceof HTMLAnchorElement && item.url) {
        link.href = item.url;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
      }
      row.appendChild(link);

      const meta = document.createElement("span");
      meta.className = "powerwiki-pull-request-meta";
      const age = formatPullRequestAge(item.createdDate, now);
      meta.textContent = [`!${item.id}`, item.author, age].filter(Boolean).join(" · ");
      row.appendChild(meta);

      const badge = document.createElement("span");
      badge.className = "powerwiki-pull-request-state";
      badge.setAttribute("data-powerwiki-pull-request-state", item.isDraft && item.status === "active" ? "draft" : item.status === "active" ? item.review : item.status);
      badge.textContent = pullRequestStateLabel(item);
      row.appendChild(badge);

      list.appendChild(row);
    }
    parts.push(list);
  }
  body(container).replaceChildren(...parts);
}

function placeholders(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(PULL_REQUESTS_SELECTOR));
}

export interface PullRequestsEnrichmentContext {
  readonly cache: Map<string, PullRequestList>;
  readonly errorCache: Map<string, string>;
  readonly inFlight: Set<string>;
  readonly onLoadPullRequests?: PullRequestsLoader;
  readonly onSettled: () => void;
  readonly now?: () => Date;
}

/** The live preview's pass, like the query table's. */
export function enrichPullRequests(container: HTMLElement, ctx: PullRequestsEnrichmentContext): void {
  for (const element of placeholders(container)) {
    const spec = readPullRequestsSpec(element);
    if (!spec) {
      renderPullRequestsMessage(element, INVALID_PLACEHOLDER);
      continue;
    }
    setWidgetBusy(element, false);
    const key = pullRequestsKey(spec);
    const cached = ctx.cache.get(key);
    if (cached) {
      renderPullRequests(element, spec, cached, ctx.now?.() ?? new Date());
      continue;
    }
    const cachedError = ctx.errorCache.get(key);
    if (cachedError) {
      renderPullRequestsMessage(element, cachedError);
      continue;
    }
    const load = ctx.onLoadPullRequests;
    if (!load) {
      ctx.errorCache.set(key, PULL_REQUESTS_UNAVAILABLE);
      renderPullRequestsMessage(element, PULL_REQUESTS_UNAVAILABLE);
      continue;
    }

    renderPullRequestsMessage(element, `Loading pull requests in ${spec.repo}.`, false);
    setWidgetBusy(element, true);
    if (ctx.inFlight.has(key)) {
      continue;
    }
    ctx.inFlight.add(key);
    void load(spec)
      .then((data) => {
        ctx.cache.set(key, data);
        ctx.errorCache.delete(key);
      })
      .catch((error: unknown) => {
        ctx.errorCache.set(key, formatPullRequestsError(error));
      })
      .finally(() => {
        ctx.inFlight.delete(key);
        ctx.onSettled();
      });
  }
}

/** The exporters' pass: loads each list once and paints it. */
export async function loadPullRequestsForExport(
  container: HTMLElement,
  load: PullRequestsLoader | undefined,
  now: Date = new Date()
): Promise<void> {
  const loaded = new Map<string, Promise<PullRequestList>>();
  for (const element of placeholders(container)) {
    const spec = readPullRequestsSpec(element);
    if (!spec) {
      renderPullRequestsMessage(element, INVALID_PLACEHOLDER);
      continue;
    }
    if (!load) {
      renderPullRequestsMessage(element, PULL_REQUESTS_UNAVAILABLE);
      continue;
    }
    const key = pullRequestsKey(spec);
    let request = loaded.get(key);
    if (!request) {
      request = load(spec);
      loaded.set(key, request);
    }
    try {
      renderPullRequests(element, spec, await request, now);
    } catch (error) {
      renderPullRequestsMessage(element, formatPullRequestsError(error));
    }
  }
}

function formatPullRequestsError(error: unknown): string {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return message ? `Unable to load pull requests: ${message}` : "Unable to load pull requests.";
}
