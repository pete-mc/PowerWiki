// A dashboard in the live preview: tiles count their query, pull requests
// widgets list a repository's pull requests, and a host without either says
// so in place, keeping the grid.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { PullRequestList, PullRequestsSpec } from "./pullRequests";
import type { QueryCountData } from "./queryTile";

vi.mock("./renderMermaidDiagrams", () => ({
  MERMAID_SOURCE_ATTR: "data-mermaid-source",
  renderMermaidDiagrams: async () => undefined,
}));

const { MarkdownPreview } = await import("./MarkdownPreview");

const ID = "23e3e0e7-ce7f-4999-b313-2009a368c463";
const LINK = "[Pull requests](https://dev.azure.com/org/project/_git/PowerWiki/pullrequests)";
const PAGE = [
  "<!-- powerwiki: dashboard columns=2 -->",
  '<!-- powerwiki: tile title="Open bugs" warn=5 alert=10 -->',
  `:::query-table ${ID}`,
  ":::",
  "",
  '<!-- powerwiki: pullrequests repo="PowerWiki" top=2 -->',
  LINK,
  "<!-- powerwiki: end dashboard -->",
].join("\n");

const PULL_REQUESTS: PullRequestList = {
  repository: "PowerWiki",
  nativeUrl: "https://dev.azure.com/org/project/_git/PowerWiki/pullrequests?_a=active",
  items: [
    {
      id: 42,
      title: "Add dashboards",
      author: "Ada Lovelace",
      createdDate: new Date(Date.now() - 2 * 3_600_000).toISOString(),
      isDraft: false,
      status: "active",
      review: "approved",
      url: "https://dev.azure.com/org/project/_git/PowerWiki/pullrequest/42",
    },
    {
      id: 41,
      title: "Work in progress",
      author: "Grace Hopper",
      createdDate: new Date(Date.now() - 3 * 86_400_000).toISOString(),
      isDraft: true,
      status: "active",
      review: "none",
    },
  ],
};

let container: HTMLDivElement | undefined;
let root: Root | undefined;

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  container = undefined;
  root = undefined;
});

function renderPreview(
  markdown: string,
  loaders: {
    onLoadQueryCount?: (id: string) => Promise<QueryCountData>;
    onLoadPullRequests?: (spec: PullRequestsSpec) => Promise<PullRequestList>;
  }
): HTMLDivElement {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => {
    root!.render(<MarkdownPreview markdown={markdown} {...loaders} />);
  });
  return container;
}

describe("a dashboard in the preview", () => {
  it("draws the tile's count at its threshold, linking to the query, and lists the pull requests", async () => {
    const onLoadQueryCount = vi.fn(async () => ({
      name: "Bugs query",
      count: 7,
      nativeUrl: `https://dev.azure.com/org/project/_queries/query/${ID}/`,
    }));
    const onLoadPullRequests = vi.fn(async () => PULL_REQUESTS);
    const view = renderPreview(PAGE, { onLoadQueryCount, onLoadPullRequests });

    const tile = view.querySelector<HTMLElement>("[data-powerwiki-query-tile]")!;
    await vi.waitFor(() => expect(tile.querySelector(".powerwiki-query-tile-count")?.textContent).toBe("7"));
    expect(onLoadQueryCount).toHaveBeenCalledWith(ID);
    expect(tile.getAttribute("data-powerwiki-tile-level")).toBe("warn");
    expect(tile.querySelector(".powerwiki-query-tile-title")?.textContent).toBe("Open bugs");
    const link = tile.querySelector<HTMLAnchorElement>("a.powerwiki-query-tile-body")!;
    expect(link.getAttribute("href")).toBe(`https://dev.azure.com/org/project/_queries/query/${ID}/`);
    expect(link.target).toBe("_blank");
    // The table behind the tile is never loaded.
    expect(view.querySelector("[data-powerwiki-query-id]")).toBeNull();

    const widget = view.querySelector<HTMLElement>("[data-powerwiki-pull-requests]")!;
    await vi.waitFor(() => expect(widget.querySelectorAll(".powerwiki-pull-request")).toHaveLength(2));
    expect(onLoadPullRequests).toHaveBeenCalledWith({ repo: "PowerWiki", status: "active", top: 2 });
    const rows = Array.from(widget.querySelectorAll(".powerwiki-pull-request"));
    expect(rows[0].querySelector("a")?.getAttribute("href")).toBe("https://dev.azure.com/org/project/_git/PowerWiki/pullrequest/42");
    expect(rows[0].querySelector(".powerwiki-pull-request-meta")?.textContent).toBe("!42 · Ada Lovelace · 2 hours ago");
    expect(rows[0].querySelector(".powerwiki-pull-request-state")?.textContent).toBe("Approved");
    expect(rows[1].querySelector(".powerwiki-pull-request-state")?.textContent).toBe("Draft");
    expect(rows[1].querySelector("a")).toBeNull();
    expect(widget.querySelector(".powerwiki-query-table-header strong")?.textContent).toBe("Pull requests: PowerWiki");
    expect(widget.querySelector<HTMLElement>(".powerwiki-pull-requests-link")?.hidden).toBe(true);
  });

  it("says where Boards and Repos are unavailable, keeping the grid and the link", () => {
    const view = renderPreview(PAGE, {});
    expect(view.querySelectorAll(".powerwiki-dashboard-tile")).toHaveLength(2);
    expect(view.querySelector("[data-powerwiki-query-tile]")?.textContent).toBe("Azure Boards query counts are unavailable here.");
    const widget = view.querySelector<HTMLElement>("[data-powerwiki-pull-requests]")!;
    expect(widget.querySelector(".powerwiki-pull-requests-body")?.textContent).toBe("Azure Repos pull requests are unavailable here.");
    expect(widget.querySelector<HTMLElement>(".powerwiki-pull-requests-link")?.hidden).toBe(false);
  });

  it("shows a load failure in the widget", async () => {
    const view = renderPreview(PAGE, {
      onLoadQueryCount: async () => {
        throw new Error("TF401243: The query does not exist.");
      },
      onLoadPullRequests: async () => {
        throw new Error("TF401019: The Git repository does not exist.");
      },
    });
    await vi.waitFor(() =>
      expect(view.querySelector("[data-powerwiki-query-tile]")?.textContent).toBe(
        "Unable to count the query: TF401243: The query does not exist."
      )
    );
    await vi.waitFor(() =>
      expect(view.querySelector(".powerwiki-pull-requests-body")?.textContent).toBe(
        "Unable to load pull requests: TF401019: The Git repository does not exist."
      )
    );
  });

  it("rejects tile attributes planted in raw HTML", () => {
    const view = renderPreview(`<div data-powerwiki-query-tile="not-a-query" data-powerwiki-tile-warn="x"></div>`, {
      onLoadQueryCount: vi.fn(),
    });
    expect(view.querySelector("[data-powerwiki-query-tile]")?.textContent).toBe("Query tile: the tile's parameters are not valid.");
  });
});
