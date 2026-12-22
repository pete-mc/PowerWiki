import { describe, expect, it } from "vitest";

import { createMarkdownRenderer } from "./createMarkdownRenderer";
import { sanitizeRenderedHtml } from "./sanitizeRenderedHtml";

const md = createMarkdownRenderer();
const ID = "23e3e0e7-ce7f-4999-b313-2009a368c463";
const TREE_ID = "be2a3b00-0fde-4d56-a66e-cc39ecd9d68f";
const TABLE = `:::query-table ${ID}\n:::`;
const DASHBOARD_ID = "6c1b5f3a-2d4e-4f7a-9b8c-0d1e2f3a4b5c";

function render(markdown: string, env: Record<string, unknown> = {}): HTMLElement {
  const element = document.createElement("div");
  element.innerHTML = sanitizeRenderedHtml(md.render(markdown, env));
  return element;
}

function tiles(element: HTMLElement): HTMLElement[] {
  return Array.from(element.querySelectorAll<HTMLElement>(".powerwiki-dashboard-grid > .powerwiki-dashboard-tile"));
}

describe("dashboard grids", () => {
  it("lays widgets and the Markdown between them out as tiles, up to the end marker", () => {
    const element = render(
      [
        "## Sprint",
        "<!-- powerwiki: dashboard columns=3 -->",
        '<!-- powerwiki: tile title="Open bugs" warn=5 alert=10 -->',
        TABLE,
        "",
        "Some **notes**.",
        "",
        "- a list",
        "",
        "<!-- powerwiki: chart type=bar span=2 -->",
        TABLE,
        "",
        TABLE,
        "<!-- powerwiki: end dashboard -->",
        "",
        "After the dashboard.",
      ].join("\n")
    );
    const dashboard = element.querySelector<HTMLElement>("[data-powerwiki-dashboard]")!;
    expect(dashboard.getAttribute("data-powerwiki-dashboard")).toBe("3");
    const all = tiles(element);
    expect(all.map((tile) => tile.className)).toEqual([
      "powerwiki-dashboard-tile powerwiki-dashboard-widget",
      "powerwiki-dashboard-tile powerwiki-dashboard-text",
      "powerwiki-dashboard-tile powerwiki-dashboard-widget",
      "powerwiki-dashboard-tile powerwiki-dashboard-widget",
    ]);
    expect(all[0].querySelector('[data-powerwiki-fallback="tile"] [data-powerwiki-query-tile]')).not.toBeNull();
    // One text tile holds the paragraph and the list together.
    expect(all[1].querySelector("strong")?.textContent).toBe("notes");
    expect(all[1].querySelector("ul li")?.textContent).toBe("a list");
    expect(all[2].getAttribute("data-powerwiki-dashboard-span")).toBe("2");
    expect(all[2].querySelector('[data-powerwiki-fallback="chart"]')).not.toBeNull();
    // A bare query table is a table widget.
    expect(all[3].querySelector(`[data-powerwiki-query-id="${ID}"]`)).not.toBeNull();
    expect(all[3].hasAttribute("data-powerwiki-dashboard-span")).toBe(false);
    // The paragraph after the end marker is outside the grid.
    const after = Array.from(element.children).at(-1)!;
    expect(after.tagName).toBe("P");
    expect(after.textContent).toBe("After the dashboard.");
    expect(element.textContent).not.toContain("powerwiki:");
  });

  it("ends at the next heading of the same level, but not at a deeper one", () => {
    const element = render(
      ["## Sprint", "<!-- powerwiki: dashboard -->", TABLE, "", "### Detail", "", "Inside.", "", "## Next", "", "Outside."].join("\n")
    );
    const dashboard = element.querySelector<HTMLElement>("[data-powerwiki-dashboard]")!;
    expect(dashboard.querySelector("h3")?.textContent).toContain("Detail");
    expect(dashboard.textContent).toContain("Inside.");
    expect(dashboard.querySelector("h2")).toBeNull();
    expect(dashboard.textContent).not.toContain("Outside.");
    expect(element.querySelector(":scope > h2:last-of-type")?.textContent).toContain("Next");
  });

  it("ends at a higher heading too", () => {
    const element = render(["### Sub", "<!-- powerwiki: dashboard -->", TABLE, "", "## Higher", "", "Outside."].join("\n"));
    expect(element.querySelector("[data-powerwiki-dashboard]")?.textContent).not.toContain("Outside.");
  });

  it("with no heading above, runs to the end of the page", () => {
    const element = render(["<!-- powerwiki: dashboard -->", TABLE, "", "## A heading", "", "Still inside."].join("\n"));
    expect(element.querySelector("[data-powerwiki-dashboard]")?.textContent).toContain("Still inside.");
  });

  it("a second dashboard marker ends the first and starts another", () => {
    const element = render(["<!-- powerwiki: dashboard columns=2 -->", TABLE, "<!-- powerwiki: dashboard columns=1 -->", TABLE].join("\n"));
    const dashboards = element.querySelectorAll("[data-powerwiki-dashboard]");
    expect(Array.from(dashboards).map((dashboard) => dashboard.getAttribute("data-powerwiki-dashboard"))).toEqual(["2", "1"]);
  });

  it("keeps a nested list whole in one text tile, and a marker inside a list starts nothing", () => {
    const element = render(
      [
        "<!-- powerwiki: dashboard -->",
        "- one",
        "  - nested",
        "    <!-- powerwiki: dashboard -->",
        "- two",
        "",
        TABLE,
        "<!-- powerwiki: end dashboard -->",
      ].join("\n")
    );
    expect(element.querySelectorAll("[data-powerwiki-dashboard]")).toHaveLength(1);
    const all = tiles(element);
    expect(all).toHaveLength(2);
    expect(all[0].querySelector(":scope > ul > li > ul > li")?.textContent).toContain("nested");
    expect(all[0].querySelector(":scope > ul")?.children).toHaveLength(2);
  });

  it("is not started by a marker in a code block", () => {
    const element = render("```\n<!-- powerwiki: dashboard -->\n```\n\n" + TABLE);
    expect(element.querySelector("[data-powerwiki-dashboard]")).toBeNull();
  });

  it("defaults to two columns and reports bad columns while still drawing the grid", () => {
    expect(render(`<!-- powerwiki: dashboard -->\n${TABLE}`).querySelector("[data-powerwiki-dashboard]")?.getAttribute("data-powerwiki-dashboard")).toBe("2");
    for (const params of ["columns=0", "columns=5", "columns=two", "rows=2"]) {
      const element = render(`<!-- powerwiki: dashboard ${params} -->\n${TABLE}`);
      expect(element.querySelector("[data-powerwiki-dashboard]")?.getAttribute("data-powerwiki-dashboard")).toBe("2");
      expect(element.querySelector(".powerwiki-dashboard-error")?.textContent).toMatch(/^Dashboard: /);
    }
  });

  it("caps a span at the grid's columns", () => {
    const element = render(`<!-- powerwiki: dashboard columns=2 -->\n<!-- powerwiki: table span=4 -->\n${TABLE}`);
    expect(tiles(element)[0].getAttribute("data-powerwiki-dashboard-span")).toBe("2");
  });

  it("reports an invalid span on the widget", () => {
    const element = render(`<!-- powerwiki: dashboard -->\n<!-- powerwiki: tile span=9 -->\n${TABLE}`);
    expect(element.querySelector(".powerwiki-query-fallback-error")?.textContent).toContain("span must be a whole number from 1 to 4");
  });

  it("puts a tree widget from a tree query in a tile", () => {
    const element = render(`<!-- powerwiki: dashboard -->\n<!-- powerwiki: tree layout=list span=2 -->\n:::query-table ${TREE_ID}\n:::`);
    expect(tiles(element)[0].querySelector(`[data-powerwiki-query-tree="${TREE_ID}"]`)).not.toBeNull();
    expect(tiles(element)[0].getAttribute("data-powerwiki-dashboard-span")).toBe("2");
  });
});

describe("query tile and table markers", () => {
  it("writes a tile's options as attributes, outside a dashboard too", () => {
    const element = render(`<!-- powerwiki: tile title="Open bugs" warn=5 alert=10 -->\n${TABLE}`);
    const tile = element.querySelector<HTMLElement>('[data-powerwiki-fallback="tile"] [data-powerwiki-query-tile]')!;
    expect(tile.getAttribute("data-powerwiki-query-tile")).toBe(ID);
    expect(tile.getAttribute("data-powerwiki-tile-title")).toBe("Open bugs");
    expect(tile.getAttribute("data-powerwiki-tile-warn")).toBe("5");
    expect(tile.getAttribute("data-powerwiki-tile-alert")).toBe("10");
    expect(element.querySelector<HTMLElement>("[data-powerwiki-fallback-table]")?.hidden).toBe(true);
  });

  it("leaves the table as it is for a table marker", () => {
    const element = render(`<!-- powerwiki: table -->\n${TABLE}`);
    expect(element.querySelector("[data-powerwiki-fallback]")).toBeNull();
    expect(element.querySelector(`[data-powerwiki-query-id="${ID}"]`)).not.toBeNull();
  });

  it.each([
    ['<!-- powerwiki: tile warn=many -->', "warn must be a whole number"],
    ['<!-- powerwiki: tile warn=10 alert=5 -->', "alert must be at least warn"],
    ['<!-- powerwiki: tile colour=red -->', 'Unknown parameter "colour"'],
    ['<!-- powerwiki: table extra -->', 'Unexpected "extra"'],
  ])("reports %s", (marker, message) => {
    const element = render(`${marker}\n${TABLE}`);
    expect(element.querySelector(".powerwiki-query-fallback-error")?.textContent).toContain(message);
  });
});

describe("pull requests widgets", () => {
  const LINK = "[Pull requests](https://dev.azure.com/org/project/_git/PowerWiki/pullrequests)";

  it("wraps the link on the next line, which stays as the fallback", () => {
    const element = render(`<!-- powerwiki: pullrequests repo="Power Wiki" status=completed top=5 -->\n${LINK}\n\nAfter`);
    const widget = element.querySelector<HTMLElement>("[data-powerwiki-pull-requests]")!;
    expect(widget.getAttribute("data-powerwiki-pull-requests")).toBe("Power Wiki");
    expect(widget.getAttribute("data-powerwiki-pull-requests-status")).toBe("completed");
    expect(widget.getAttribute("data-powerwiki-pull-requests-top")).toBe("5");
    expect(widget.querySelector(".powerwiki-pull-requests-body")?.textContent).toBe("Loading pull requests.");
    const fallback = widget.querySelector("p.powerwiki-pull-requests-link a")!;
    expect(fallback.getAttribute("href")).toBe("https://dev.azure.com/org/project/_git/PowerWiki/pullrequests");
    expect(element.querySelector(":scope > p:last-child")?.textContent).toBe("After");
    expect(element.textContent).not.toContain("powerwiki:");
  });

  it("defaults to active and ten", () => {
    const widget = render(`<!-- powerwiki: pullrequests repo=PowerWiki -->\n${LINK}`).querySelector("[data-powerwiki-pull-requests]")!;
    expect(widget.getAttribute("data-powerwiki-pull-requests-status")).toBe("active");
    expect(widget.getAttribute("data-powerwiki-pull-requests-top")).toBe("10");
  });

  it("does not take a paragraph after a blank line, but still makes the widget", () => {
    const element = render(`<!-- powerwiki: pullrequests repo=PowerWiki -->\n\n${LINK}`);
    const widget = element.querySelector("[data-powerwiki-pull-requests]")!;
    expect(widget.querySelector(".powerwiki-pull-requests-link")).toBeNull();
    expect(element.querySelector(":scope > p a")).not.toBeNull();
  });

  it.each([
    ["<!-- powerwiki: pullrequests -->", 'Name the repository: repo="Name".'],
    ["<!-- powerwiki: pullrequests repo=X status=open -->", 'Unknown status "open"'],
    ["<!-- powerwiki: pullrequests repo=X top=99 -->", "top must be a whole number from 1 to 50"],
    ['<!-- powerwiki: pullrequests repo="a/b" -->', "is not a repository name"],
  ])("reports %s and keeps the link", (marker, message) => {
    const element = render(`${marker}\n${LINK}`);
    const widget = element.querySelector(".powerwiki-pull-requests.powerwiki-query-table-error")!;
    expect(widget.textContent).toContain(`Pull requests: `);
    expect(widget.textContent).toContain(message);
    expect(widget.hasAttribute("data-powerwiki-pull-requests")).toBe(false);
    expect(widget.querySelector("a")).not.toBeNull();
  });

  it("is one tile in a dashboard, with its span", () => {
    const element = render(`<!-- powerwiki: dashboard columns=3 -->\n<!-- powerwiki: pullrequests repo=PowerWiki span=2 -->\n${LINK}\n\nText`);
    const all = tiles(element);
    expect(all).toHaveLength(2);
    expect(all[0].getAttribute("data-powerwiki-dashboard-span")).toBe("2");
    expect(all[0].querySelector("[data-powerwiki-pull-requests] .powerwiki-pull-requests-link")).not.toBeNull();
    expect(all[1].textContent?.trim()).toBe("Text");
  });
});

describe("dashboard link cards", () => {
  const URL = `https://dev.azure.com/org/My%20Project/_dashboards/dashboard/${DASHBOARD_ID}`;

  it("turns a bare dashboard URL alone on its line into a card", () => {
    const card = render(`${URL}\n`).querySelector<HTMLElement>(".powerwiki-dashboard-card")!;
    expect(card.getAttribute("data-powerwiki-dashboard-link")).toBe(DASHBOARD_ID);
    expect(card.querySelector(".powerwiki-dashboard-card-title")?.textContent).toBe("My Project dashboard");
    const open = card.querySelector("a.powerwiki-dashboard-card-open")!;
    expect(open.textContent).toBe("Open dashboard");
    expect(open.getAttribute("href")).toBe(URL);
    expect(open.getAttribute("target")).toBe("_blank");
  });

  it("uses a link's own text as the title, and rebuilds the URL without its query or fragment", () => {
    const card = render(`[Sprint health](${URL}?a=1#top)`).querySelector(".powerwiki-dashboard-card")!;
    expect(card.querySelector(".powerwiki-dashboard-card-title")?.textContent).toBe("Sprint health");
    expect(card.querySelector("a")?.getAttribute("href")).toBe(URL);
  });

  it("reads the visualstudio.com form", () => {
    const card = render(`https://contoso.visualstudio.com/Proj/_dashboards/dashboard/${DASHBOARD_ID}`).querySelector(".powerwiki-dashboard-card a")!;
    expect(card.getAttribute("href")).toBe(`https://contoso.visualstudio.com/Proj/_dashboards/dashboard/${DASHBOARD_ID}`);
  });

  it("resolves a relative link against the project, and leaves it a link where there is no project", () => {
    const markdown = `[Team](/_dashboards/dashboard/${DASHBOARD_ID})`;
    const card = render(markdown, { dashboardProjectUrl: "https://dev.azure.com/org/Proj/" }).querySelector(".powerwiki-dashboard-card a")!;
    expect(card.getAttribute("href")).toBe(`https://dev.azure.com/org/Proj/_dashboards/dashboard/${DASHBOARD_ID}`);
    const plain = render(markdown);
    expect(plain.querySelector(".powerwiki-dashboard-card")).toBeNull();
    expect(plain.querySelector("p a")).not.toBeNull();
  });

  it.each([
    [`See ${URL} for more.`],
    [`${URL} and ${URL}`],
    [`- ${URL.replace("dashboard/", "dashboard/x")}`],
    [`https://evil.example/org/p/_dashboards/dashboard/${DASHBOARD_ID}`],
    [`http://dev.azure.com/org/p/_dashboards/dashboard/${DASHBOARD_ID}`],
    [`https://dev.azure.com/org/p/_dashboards/dashboard/not-a-guid`],
    ["`" + URL + "`"],
  ])("leaves %s alone", (markdown) => {
    expect(render(markdown).querySelector(".powerwiki-dashboard-card")).toBeNull();
  });
});

describe("dashboard sanitising", () => {
  it("escapes marker values into attributes and text", () => {
    const element = render(
      [
        '<!-- powerwiki: dashboard columns=2 -->',
        `<!-- powerwiki: tile title='"><img src=x onerror=alert(1)>' -->`,
        TABLE,
        "",
        `<!-- powerwiki: pullrequests repo='x" onmouseover="alert(1)' -->`,
        "[link](https://example.com)",
        "",
        `[<img src=x onerror=alert(1)>](https://dev.azure.com/o/p/_dashboards/dashboard/${DASHBOARD_ID})`,
      ].join("\n")
    );
    expect(element.querySelector("img")).toBeNull();
    expect(element.querySelector("[onerror], [onmouseover]")).toBeNull();
    expect(element.querySelector("[data-powerwiki-query-tile]")?.getAttribute("data-powerwiki-tile-title")).toBe(
      '"><img src=x onerror=alert(1)>'
    );
    const pullRequests = element.querySelector("[data-powerwiki-pull-requests]");
    expect(pullRequests?.getAttribute("data-powerwiki-pull-requests")).toBe('x" onmouseover="alert(1)');
  });

  it("does not let a dashboard link card carry a script URL", () => {
    const element = render("[x](javascript:alert(1)/_dashboards/dashboard/" + DASHBOARD_ID + ")");
    expect(element.querySelector(".powerwiki-dashboard-card")).toBeNull();
    expect(element.querySelector("a[href^='javascript']")).toBeNull();
  });
});
