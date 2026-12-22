// Word and PDF print a dashboard's tiles in order, one block each, without the
// grid: the tile's count, the pull requests list, the text, the link card.

import { afterEach, describe, expect, it, vi } from "vitest";

import type { PullRequestList } from "../rendering/pullRequests";

vi.mock("../rendering/renderMermaidDiagrams", () => ({
  MERMAID_SOURCE_ATTR: "data-mermaid-source",
  renderMermaidDiagrams: async () => undefined,
}));

const { renderPageToElement } = await import("./renderPageHtml");

const ID = "23e3e0e7-ce7f-4999-b313-2009a368c463";
const DASHBOARD = "6c1b5f3a-2d4e-4f7a-9b8c-0d1e2f3a4b5c";
const PULL_REQUESTS: PullRequestList = {
  repository: "PowerWiki",
  items: [
    {
      id: 42,
      title: "Add dashboards",
      author: "Ada Lovelace",
      createdDate: "2026-12-20T12:00:00Z",
      isDraft: false,
      status: "active",
      review: "approved",
      url: "https://dev.azure.com/org/project/_git/PowerWiki/pullrequest/42",
    },
  ],
};

const PAGE = [
  "## Sprint",
  "<!-- powerwiki: dashboard columns=3 -->",
  '<!-- powerwiki: tile title="Open bugs" alert=3 -->',
  `:::query-table ${ID}`,
  ":::",
  "",
  "Notes between.",
  "",
  '<!-- powerwiki: pullrequests repo="PowerWiki" span=2 -->',
  "[Pull requests](https://dev.azure.com/org/project/_git/PowerWiki/pullrequests)",
  "<!-- powerwiki: end dashboard -->",
  "",
  `https://dev.azure.com/org/project/_dashboards/dashboard/${DASHBOARD}`,
].join("\n");

let element: HTMLElement | undefined;
afterEach(() => element?.remove());

describe("exporting a dashboard", () => {
  it("prints the tiles in order without the grid", async () => {
    const loadQueryTable = vi.fn();
    element = await renderPageToElement(PAGE, {
      currentPath: "/Page",
      themeMode: "light",
      loadQueryTable,
      loadQueryCount: async () => ({ name: "Bugs", count: 4, nativeUrl: "https://dev.azure.com/org/project/_queries/query/x/" }),
      loadPullRequests: async () => PULL_REQUESTS,
    });
    expect(element.querySelector("[data-powerwiki-dashboard], .powerwiki-dashboard-grid")).toBeNull();
    const tiles = Array.from(element.querySelectorAll<HTMLElement>(":scope > .powerwiki-dashboard-tile"));
    expect(tiles).toHaveLength(3);
    expect(tiles[0].querySelector("p.powerwiki-query-tile-figure")?.textContent).toBe("4 Open bugs");
    expect(tiles[0].querySelector("[data-powerwiki-tile-level]")?.getAttribute("data-powerwiki-tile-level")).toBe("alert");
    expect(tiles[1].textContent?.trim()).toBe("Notes between.");
    expect(tiles[2].querySelector(".powerwiki-pull-request a")?.textContent).toBe("Add dashboards");
    expect(tiles[2].querySelector<HTMLElement>(".powerwiki-pull-requests-link")?.hidden).toBe(true);
    // The tile's table is not printed or loaded.
    expect(element.querySelector("[data-powerwiki-fallback-table]")).toBeNull();
    expect(loadQueryTable).not.toHaveBeenCalled();
    expect(element.querySelector(".powerwiki-dashboard-card a")?.getAttribute("href")).toBe(
      `https://dev.azure.com/org/project/_dashboards/dashboard/${DASHBOARD}`
    );
  });

  it("prints the unavailable messages where the host has neither service", async () => {
    element = await renderPageToElement(PAGE, { currentPath: "/Page", themeMode: "light" });
    expect(element.querySelector("[data-powerwiki-query-tile]")?.textContent).toBe("Azure Boards query counts are unavailable here.");
    expect(element.querySelector(".powerwiki-pull-requests-body")?.textContent).toBe("Azure Repos pull requests are unavailable here.");
    expect(element.querySelector(".powerwiki-pull-requests-link a")).not.toBeNull();
  });
});
