// The "Show table" / "Show chart" / "Show tree" switch on a query table drawn
// as a chart or tree (queryFallbackMarker.ts writes the wrapper). The wrapper
// holds the chart or tree and an empty slot for the table; the table is only
// loaded once the reader asks for it, or when a tree marker sits on a query
// that is not a tree query, where the message and the table show together.
// The choice belongs to this render of the page and is never stored.

import { QUERY_FALLBACK_ATTR, QUERY_FALLBACK_SELECTOR, QUERY_FALLBACK_TABLE_ATTR, QUERY_TABLE_ATTR } from "./adoWorkItemsPlugin";
import { QUERY_TREE_FLAT_ATTR } from "./queryTreeRender";

/** On the wrapper: "table" once the reader switched to the table; absent for the chart or tree. */
const VIEW_ATTR = "data-powerwiki-fallback-view";
/** On the header's switch: the view it shows, "table" or "visual". */
export const FALLBACK_TOGGLE_ATTR = "data-powerwiki-fallback-toggle";
const TOGGLE_SELECTOR = `[${FALLBACK_TOGGLE_ATTR}]`;
const SLOT_SELECTOR = `:scope > [${QUERY_FALLBACK_TABLE_ATTR}]`;

interface FallbackParts {
  readonly wrapper: HTMLElement;
  readonly kind: string;
  readonly visual: HTMLElement;
  readonly slot: HTMLElement;
  readonly showTable: boolean;
  readonly showVisual: boolean;
  readonly flat: boolean;
}

function fallbacks(container: HTMLElement): FallbackParts[] {
  const parts: FallbackParts[] = [];
  for (const wrapper of Array.from(container.querySelectorAll<HTMLElement>(QUERY_FALLBACK_SELECTOR))) {
    const slot = wrapper.querySelector<HTMLElement>(SLOT_SELECTOR);
    const visual = Array.from(wrapper.children).find((child) => child !== slot) as HTMLElement | undefined;
    if (!slot || !visual) {
      continue;
    }
    const flat = visual.hasAttribute(QUERY_TREE_FLAT_ATTR);
    const tableChosen = wrapper.getAttribute(VIEW_ATTR) === "table";
    parts.push({
      wrapper,
      kind: wrapper.getAttribute(QUERY_FALLBACK_ATTR) ?? "",
      visual,
      slot,
      flat,
      showTable: flat || tableChosen,
      showVisual: flat || !tableChosen,
    });
  }
  return parts;
}

/**
 * Shows the chart or tree, the table, or both, and turns the table slot into a
 * query table placeholder once it is shown. Run before the query table pass so
 * a newly shown table starts loading in the same pass.
 */
export function syncQueryFallbacks(container: HTMLElement): void {
  for (const { visual, slot, showTable, showVisual } of fallbacks(container)) {
    visual.hidden = !showVisual;
    slot.hidden = !showTable;
    if (showTable && !slot.hasAttribute(QUERY_TABLE_ATTR)) {
      slot.setAttribute(QUERY_TABLE_ATTR, slot.getAttribute(QUERY_FALLBACK_TABLE_ATTR) ?? "");
    }
  }
}

/**
 * Puts the switch in the header of whichever is shown, once it has a header
 * (a loading or error message has none). Run after the other passes, which
 * repaint those headers.
 */
export function addQueryFallbackToggles(container: HTMLElement): void {
  for (const { kind, visual, slot, showTable, flat } of fallbacks(container)) {
    if (flat) {
      continue;
    }
    const shown = showTable ? slot : visual;
    const header = shown.querySelector<HTMLElement>(":scope > .powerwiki-query-table-header");
    if (!header || header.querySelector(TOGGLE_SELECTOR)) {
      continue;
    }
    const button = document.createElement("button");
    button.type = "button";
    button.className = "powerwiki-tree-view-toggle powerwiki-fallback-toggle";
    button.setAttribute(FALLBACK_TOGGLE_ATTR, showTable ? "visual" : "table");
    button.textContent = showTable ? (kind === "tree" ? "Show tree" : "Show chart") : "Show table";
    header.appendChild(button);
  }
}

/**
 * The header's switch: records the reader's choice on the wrapper and returns
 * it, for the caller to repaint. Undefined when the target is not a switch.
 */
export function switchQueryFallbackView(target: EventTarget | null): HTMLElement | undefined {
  const button = target instanceof Element ? target.closest<HTMLElement>(TOGGLE_SELECTOR) : null;
  const wrapper = button?.closest<HTMLElement>(QUERY_FALLBACK_SELECTOR);
  if (!button || !wrapper) {
    return undefined;
  }
  if (button.getAttribute(FALLBACK_TOGGLE_ATTR) === "table") {
    wrapper.setAttribute(VIEW_ATTR, "table");
  } else {
    wrapper.removeAttribute(VIEW_ATTR);
  }
  return wrapper;
}

/** For Word and PDF: the chart or tree only, or the table too where a tree query was not a tree. */
export function prepareQueryFallbacksForExport(container: HTMLElement): void {
  syncQueryFallbacks(container);
  for (const { slot, showTable } of fallbacks(container)) {
    if (!showTable) {
      slot.remove();
    }
  }
}

export { TOGGLE_SELECTOR as FALLBACK_TOGGLE_SELECTOR };
