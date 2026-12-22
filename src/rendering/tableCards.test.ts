// Rendering fixtures for the phone card view of wide tables (AB#1980). The
// pass marks the rendered table up and never changes its cells, so the stored
// Markdown and the wide layout are untouched.

import { describe, expect, it } from "vitest";

import { createMarkdownRenderer } from "./createMarkdownRenderer";
import { sanitizeRenderedHtml } from "./sanitizeRenderedHtml";
import {
  prepareTableCards,
  switchTableView,
  TABLE_CARD_EMPTY_ATTR,
  TABLE_CARD_LABEL_ATTR,
  TABLE_VIEW_ATTR,
  TABLE_VIEW_TOGGLE_SELECTOR,
} from "./tableCards";

const md = createMarkdownRenderer();

function render(markdown: string, narrow = true): HTMLElement {
  const container = document.createElement("div");
  container.innerHTML = sanitizeRenderedHtml(md.render(markdown));
  prepareTableCards(container, narrow);
  return container;
}

const WIDE = `| Name | Owner | State | Due |
| --- | --- | --- | --- |
| Alpha | Ana | Active | Monday |
| Bravo | | Closed | |
`;

function labels(row: HTMLTableRowElement): (string | null)[] {
  return Array.from(row.cells).map((cell) => cell.getAttribute(TABLE_CARD_LABEL_ATTR));
}

describe("prepareTableCards", () => {
  it("labels each cell with its column's header and shows the table as cards", () => {
    const container = render(WIDE);
    const table = container.querySelector("table")!;
    expect(table.getAttribute(TABLE_VIEW_ATTR)).toBe("cards");
    for (const row of Array.from(table.tBodies[0].rows)) {
      expect(labels(row)).toEqual(["Name", "Owner", "State", "Due"]);
    }
    // The header row itself is not labelled.
    expect(table.tHead!.querySelector(`[${TABLE_CARD_LABEL_ATTR}]`)).toBeNull();
  });

  it("marks empty cells so a card can leave them out, and keeps their place", () => {
    const table = render(WIDE).querySelector("table")!;
    const bravo = table.tBodies[0].rows[1];
    expect(Array.from(bravo.cells).map((cell) => cell.hasAttribute(TABLE_CARD_EMPTY_ATTR))).toEqual([false, true, false, true]);
    expect(bravo.cells).toHaveLength(4);
  });

  it("keeps inline Markdown in cells, and labels from a header's text", () => {
    const table = render(`| **Name** | [Link](https://example.com) | \`Code\` | Notes |
| --- | --- | --- | --- |
| **bold** | [site](https://example.com) | \`x = 1\` | ![](https://example.com/a.png) |
`).querySelector("table")!;
    const row = table.tBodies[0].rows[0];
    expect(labels(row)).toEqual(["Name", "Link", "Code", "Notes"]);
    expect(row.cells[0].innerHTML).toBe("<strong>bold</strong>");
    expect(row.cells[1].querySelector("a")?.getAttribute("href")).toBe("https://example.com");
    expect(row.cells[2].querySelector("code")?.textContent).toBe("x = 1");
    // An image is content, not an empty cell.
    expect(row.cells[3].hasAttribute(TABLE_CARD_EMPTY_ATTR)).toBe(false);
    // Nothing was added to a cell's text: anchored comments read it.
    expect(row.textContent?.replace(/\s+/g, "")).toBe("boldsitex=1");
  });

  it("maps GFM's colspan-less rows by position, short rows included", () => {
    const table = render(`| A | B | C | D | E |
| - | - | - | - | - |
| 1 | 2 |
`).querySelector("table")!;
    const row = table.tBodies[0].rows[0];
    // markdown-it pads a short row with empty cells.
    expect(labels(row)).toEqual(["A", "B", "C", "D", "E"]);
    expect(row.cells[4].hasAttribute(TABLE_CARD_EMPTY_ATTR)).toBe(true);
  });

  it("leaves alignment on the cells, so switching back shows the table as written", () => {
    const table = render(`| Left | Centre | Right | More |
| :--- | :----: | ----: | --- |
| a | b | 1 | x |
`).querySelector("table")!;
    const cells = table.tBodies[0].rows[0].cells;
    expect(cells[1].getAttribute("style")).toBe("text-align:center");
    expect(cells[2].getAttribute("style")).toBe("text-align:right");
  });

  it("leaves a table of three columns or fewer as a table", () => {
    const container = render("| A | B | C |\n| - | - | - |\n| 1 | 2 | 3 |\n");
    expect(container.querySelector("table")!.getAttribute(TABLE_VIEW_ATTR)).not.toBe("cards");
    expect(container.querySelector(TABLE_VIEW_TOGGLE_SELECTOR)).toBeNull();
  });

  it("does nothing outside the narrow layout", () => {
    const container = render(WIDE, false);
    expect(container.querySelector("table")!.hasAttribute(TABLE_VIEW_ATTR)).toBe(false);
    expect(container.querySelector(`[${TABLE_CARD_LABEL_ATTR}]`)).toBeNull();
    expect(container.querySelector(TABLE_VIEW_TOGGLE_SELECTOR)).toBeNull();
  });

  it("skips a raw HTML table with merged cells", () => {
    const container = render(
      "<table><thead><tr><th>A</th><th>B</th><th>C</th><th>D</th></tr></thead>" +
        '<tbody><tr><td colspan="2">1</td><td>3</td><td>4</td></tr></tbody></table>'
    );
    expect(container.querySelector("table")!.hasAttribute(TABLE_VIEW_ATTR)).toBe(false);
  });

  it("skips query tables, which scroll inside themselves", () => {
    const container = document.createElement("div");
    container.innerHTML =
      '<div class="powerwiki-query-table"><table><thead><tr><th>A</th><th>B</th><th>C</th><th>D</th></tr></thead>' +
      "<tbody><tr><td>1</td><td>2</td><td>3</td><td>4</td></tr></tbody></table></div>";
    prepareTableCards(container, true);
    expect(container.querySelector("table")!.hasAttribute(TABLE_VIEW_ATTR)).toBe(false);
  });

  it("is idempotent, and a table switched back stays a table", () => {
    const container = render(WIDE);
    const table = container.querySelector("table")!;
    const toggle = container.querySelector<HTMLButtonElement>(TABLE_VIEW_TOGGLE_SELECTOR)!;
    expect(toggle.textContent).toBe("Show as table");
    expect(toggle.getAttribute("aria-pressed")).toBe("true");

    expect(switchTableView(toggle)).toBe(table);
    expect(table.getAttribute(TABLE_VIEW_ATTR)).toBe("table");
    expect(toggle.textContent).toBe("Show as cards");
    expect(toggle.getAttribute("aria-pressed")).toBe("false");

    prepareTableCards(container, true);
    expect(container.querySelectorAll(TABLE_VIEW_TOGGLE_SELECTOR)).toHaveLength(1);
    expect(table.getAttribute(TABLE_VIEW_ATTR)).toBe("table");

    switchTableView(toggle);
    expect(table.getAttribute(TABLE_VIEW_ATTR)).toBe("cards");
  });
});
