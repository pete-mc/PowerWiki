// Wide Markdown tables read as cards on a phone (AB#1980).
//
// In the narrow layout a table with more than a few columns, or one that does
// not fit, shows one card per row with each header label beside its value. The
// change is presentation only: the table element, its cells and their inline
// Markdown are left exactly as rendered, and the stored Markdown is never
// touched. This pass only marks the table up - a label on each cell and a
// toggle above it - and the stylesheet draws the cards, scoped to the narrow
// layout, so the wide layout (and export, which never runs this) is unchanged.
//
// The label goes in an attribute the stylesheet shows with `::before`, not in a
// text node: anchored comments and section editing read the cells' text, which
// must stay the text the author wrote.
//
// Query tables are not Markdown tables: they are built by the preview, sit in
// `.powerwiki-query-table`, and keep scrolling inside themselves.

/** On each body cell: its column's header text, shown beside the value in a card. */
export const TABLE_CARD_LABEL_ATTR = "data-pw-label";

/** On each body cell with nothing in it, which a card leaves out. */
export const TABLE_CARD_EMPTY_ATTR = "data-pw-empty";

/** On the table: "cards" or "table" once it qualifies, "no" once measured and found to fit. */
export const TABLE_VIEW_ATTR = "data-pw-view";

/** On the toggle button above a carded table. */
export const TABLE_VIEW_TOGGLE_ATTR = "data-pw-table-toggle";

export const TABLE_VIEW_TOGGLE_SELECTOR = `[${TABLE_VIEW_TOGGLE_ATTR}]`;

/** More columns than this read better as cards on a phone. */
export const CARD_MIN_COLUMNS = 4;

const SHOW_TABLE = "Show as table";
const SHOW_CARDS = "Show as cards";

export type TableView = "cards" | "table";

/** The header label of each column, or undefined when the table can't be carded. */
export function tableColumnLabels(table: HTMLTableElement): string[] | undefined {
  // One header row, no merged cells: GFM never writes either, and a raw HTML
  // table that spans cells has no single label for a value.
  const headRows = table.tHead ? Array.from(table.tHead.rows) : [];
  if (headRows.length !== 1 || table.tBodies.length === 0) {
    return undefined;
  }
  const headers = Array.from(headRows[0].cells);
  if (headers.length === 0 || Array.from(table.querySelectorAll("th, td")).some(spansCells)) {
    return undefined;
  }
  return headers.map((cell) => cellText(cell));
}

/** True when a table is wide enough to read better as cards. */
export function isWideTable(table: HTMLTableElement, columnCount: number): boolean {
  if (columnCount >= CARD_MIN_COLUMNS) {
    return true;
  }
  // A table is its own scroller (display: block; overflow: auto).
  return table.clientWidth > 0 && table.scrollWidth > table.clientWidth + 1;
}

/**
 * Marks every wide Markdown table in the container up for the card view and
 * shows it as cards. Only in the narrow layout; idempotent, and a table the
 * reader switched back to a table stays one across re-renders.
 */
export function prepareTableCards(container: HTMLElement, narrow: boolean): void {
  if (!narrow) {
    return;
  }
  for (const table of Array.from(container.querySelectorAll<HTMLTableElement>("table"))) {
    if (table.hasAttribute(TABLE_VIEW_ATTR) || table.closest(".powerwiki-query-table")) {
      continue;
    }
    const labels = tableColumnLabels(table);
    if (!labels) {
      continue;
    }
    if (!isWideTable(table, labels.length)) {
      // Fits: remember that, unless it was not laid out (a hidden panel).
      if (table.clientWidth > 0) {
        table.setAttribute(TABLE_VIEW_ATTR, "no");
      }
      continue;
    }
    labelCells(table, labels);
    insertToggle(table);
    setTableView(table, "cards");
  }
}

/** Switches a carded table between cards and a table, from its toggle. */
export function switchTableView(target: EventTarget | null): HTMLTableElement | undefined {
  const toggle = target instanceof Element ? target.closest<HTMLElement>(TABLE_VIEW_TOGGLE_SELECTOR) : null;
  const table = toggle?.parentElement?.nextElementSibling;
  if (!(table instanceof HTMLTableElement) || !table.hasAttribute(TABLE_VIEW_ATTR)) {
    return undefined;
  }
  setTableView(table, table.getAttribute(TABLE_VIEW_ATTR) === "cards" ? "table" : "cards");
  return table;
}

export function setTableView(table: HTMLTableElement, view: TableView): void {
  table.setAttribute(TABLE_VIEW_ATTR, view);
  const toggle = table.previousElementSibling?.querySelector<HTMLButtonElement>(TABLE_VIEW_TOGGLE_SELECTOR);
  if (toggle) {
    toggle.textContent = view === "cards" ? SHOW_TABLE : SHOW_CARDS;
    toggle.setAttribute("aria-pressed", String(view === "cards"));
  }
}

function labelCells(table: HTMLTableElement, labels: readonly string[]): void {
  for (const body of Array.from(table.tBodies)) {
    for (const row of Array.from(body.rows)) {
      Array.from(row.cells).forEach((cell, index) => {
        const label = labels[index] ?? "";
        if (label) {
          cell.setAttribute(TABLE_CARD_LABEL_ATTR, label);
        }
        if (isEmptyCell(cell)) {
          cell.setAttribute(TABLE_CARD_EMPTY_ATTR, "");
        }
      });
    }
  }
}

function insertToggle(table: HTMLTableElement): void {
  const bar = document.createElement("div");
  bar.className = "powerwiki-table-view-bar";
  const button = document.createElement("button");
  button.type = "button";
  button.className = "powerwiki-table-view-toggle";
  button.setAttribute(TABLE_VIEW_TOGGLE_ATTR, "");
  bar.appendChild(button);
  table.before(bar);
}

function spansCells(cell: Element): boolean {
  return Number(cell.getAttribute("colspan") ?? "1") > 1 || Number(cell.getAttribute("rowspan") ?? "1") > 1;
}

/** A cell's text, whitespace collapsed. */
function cellText(cell: Element): string {
  return (cell.textContent ?? "").replace(/\s+/g, " ").trim();
}

function isEmptyCell(cell: Element): boolean {
  return cellText(cell) === "" && !cell.querySelector("img, svg, input, iframe, video");
}
