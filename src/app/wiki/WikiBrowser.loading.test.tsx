// AB#1983: the first readable page. The requests behind it go out together,
// the page goes on screen before the tree's lists, and a return visit starts
// from the wiki list and tree kept from the last one.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { WikiHost, WikiHostNavigation } from "../../host/WikiHost";
import { FakeWikiRepositoryClient } from "../../sandbox/FakeWikiRepositoryClient";
import type { WikiSummary } from "../../wiki/WikiPage";
import { readCachedPageTree, readCachedWikis, writeCachedPageTree, writeCachedWikis } from "./navigationCache";
import { WikiBrowser } from "./WikiBrowser";

const SEED = [
  { path: "/Home", content: "# Home\n\nThe front of the wiki." },
  { path: "/A", content: "# A" },
  { path: "/A/B", content: "# B" },
  { path: "/A/B/C", content: "# C" },
  { path: "/A/B/C/D", content: "# D\n\nThe deep page body." },
  { path: "/Images", content: "# Images\n\n![diagram](/.attachments/diagram.png)" },
];

const WIKI: WikiSummary = {
  id: "sandbox-wiki",
  name: "Sandbox.wiki",
  repositoryId: "sandbox-repo",
  repositoryRemoteUrlDeferred: true,
  version: "wikiMaster",
};

/** Records every request, and holds the ones `hold` matches until released. */
class RecordingClient extends FakeWikiRepositoryClient {
  public readonly calls: string[] = [];
  public readonly pageWikiIds: string[] = [];
  private gate?: { promise: Promise<void>; release: () => void };
  public hold: (call: string) => boolean = () => false;
  public wikiList: Promise<WikiSummary[]> | undefined;

  public constructor() {
    super(SEED, { latencyMs: 0, wikis: [WIKI] });
  }

  public closeGate(): void {
    let release = () => {};
    const promise = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.gate = { promise, release };
  }

  public openGate(): void {
    this.gate?.release();
    this.gate = undefined;
  }

  private async record(call: string): Promise<void> {
    this.calls.push(call);
    if (this.gate && this.hold(call)) {
      await this.gate.promise;
    }
  }

  override async getWikis(): Promise<WikiSummary[]> {
    await this.record("wikis");
    return this.wikiList ?? super.getWikis();
  }

  override async getChildPages(wikiId: string, parentPath: string) {
    await this.record(`list ${parentPath}`);
    return super.getChildPages(wikiId, parentPath);
  }

  override async getPage(wikiId: string, path: string) {
    this.pageWikiIds.push(wikiId);
    await this.record(`page ${path}`);
    return super.getPage(wikiId, path);
  }

  override async getRepositoryCloneUrl(): Promise<string | undefined> {
    await this.record("clone url");
    return "https://dev.azure.com/sandbox/Sandbox/_git/Sandbox.wiki";
  }
}

function navigationAt(hash: string): WikiHostNavigation {
  return {
    getHash: () => Promise.resolve(hash),
    setHash: () => Promise.resolve(),
    onHashChanged: () => {},
    setDocumentTitle: () => {},
  };
}

function hostFor(client: RecordingClient, hash: string, extra: Partial<WikiHost> = {}): WikiHost {
  return {
    capabilities: {
      comments: false,
      follow: false,
      workItems: false,
      mentions: false,
      pageTree: true,
      linkedPages: false,
      wikiSelector: false,
      search: false,
      permalinks: false,
      printToPdf: false,
      vsCodeHandoff: false,
    },
    context: { userDisplayName: "Tester", projectName: "PowerWiki", projectId: "p" },
    wikiClient: client,
    dialogs: {
      alert: vi.fn(() => Promise.resolve()),
      confirm: vi.fn(() => Promise.resolve(true)),
      prompt: vi.fn(() => Promise.resolve(undefined)),
    },
    getNavigation: () => Promise.resolve(navigationAt(hash)),
    loadImageObjectUrl: (url: string) => Promise.resolve(url),
    loadImageDataUrl: (url: string) => Promise.resolve(url),
    openExternal: () => {},
    saveExportedFile: () => Promise.resolve(),
    buildPageUrl: () => undefined,
    buildAttachmentUrl: () => undefined,
    ...extra,
  } as unknown as WikiHost;
}

let container: HTMLDivElement | undefined;
let root: Root | undefined;

async function mount(host: WikiHost): Promise<HTMLDivElement> {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(<WikiBrowser host={host} />);
  });
  await settle();
  return container;
}

async function settle(ms = 60): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

const treeLabels = (element: HTMLElement) =>
  Array.from(element.querySelectorAll(".wiki-page-tree-label")).map((label) => label.textContent?.trim());

afterEach(() => {
  if (root) {
    act(() => root!.unmount());
  }
  root = undefined;
  container?.remove();
  container = undefined;
  window.localStorage.clear();
  window.location.hash = "";
});

describe("the first page's requests", () => {
  it("asks for a deep page, its ancestors' lists and the root list at once", async () => {
    const client = new RecordingClient();
    client.closeGate();
    client.hold = (call) => call !== "wikis";
    const element = await mount(hostFor(client, "/A/B/C/D"));

    // Nothing has answered yet, and everything has been asked for.
    expect(client.calls).toEqual(
      expect.arrayContaining(["wikis", "list /A", "list /A/B", "list /A/B/C", "list /", "page /A/B/C/D", "clone url"])
    );
    expect(element.textContent).not.toContain("The deep page body.");

    client.openGate();
    await settle();

    expect(element.textContent).toContain("The deep page body.");
    expect(treeLabels(element)).toEqual(expect.arrayContaining(["A", "B", "C", "D"]));
    // The tree expanding to the page did not ask for the lists again.
    for (const list of ["list /A", "list /A/B", "list /A/B/C"]) {
      expect(client.calls.filter((call) => call === list)).toHaveLength(1);
    }
  });

  it("shows the page before the tree's lists for its ancestors arrive", async () => {
    const client = new RecordingClient();
    client.closeGate();
    client.hold = (call) => call.startsWith("list /A");
    const element = await mount(hostFor(client, "/A/B/C/D"));

    expect(element.textContent).toContain("The deep page body.");

    client.openGate();
    await settle();
    expect(treeLabels(element)).toEqual(expect.arrayContaining(["A", "B", "C", "D"]));
  });

  it("still shows a missing deep link as not found", async () => {
    const client = new RecordingClient();
    const element = await mount(hostFor(client, "/A/Nope"));

    expect(element.querySelector(".powerwiki-page-not-found")).not.toBeNull();
    expect(element.textContent).not.toContain("The front of the wiki.");
  });

  it("builds attachment URLs with the repository URL the wiki list left out", async () => {
    const client = new RecordingClient();
    const buildAttachmentUrl = vi.fn(() => "https://example.invalid/item");
    await mount(hostFor(client, "/Images", { buildAttachmentUrl }));

    expect(buildAttachmentUrl).toHaveBeenCalledWith(
      expect.objectContaining({ repositoryRemoteUrl: "https://dev.azure.com/sandbox/Sandbox/_git/Sandbox.wiki" }),
      "/.attachments/diagram.png"
    );
    expect(client.calls.filter((call) => call === "clone url")).toHaveLength(1);
  });
});

describe("a return visit", () => {
  const KEY = "org/project";

  it("opens the page from the kept wiki list before the fresh one answers", async () => {
    writeCachedWikis(KEY, [WIKI]);
    const client = new RecordingClient();
    client.wikiList = new Promise(() => {});
    const element = await mount(hostFor(client, "/A/B/C/D", { navigationCacheKey: KEY }));

    expect(element.textContent).toContain("The deep page body.");
  });

  it("does not reload the page when the fresh wiki list differs only in detail", async () => {
    writeCachedWikis(KEY, [WIKI]);
    const client = new RecordingClient();
    let answer: (wikis: WikiSummary[]) => void = () => {};
    client.wikiList = new Promise((resolve) => {
      answer = resolve;
    });
    const element = await mount(hostFor(client, "/A/B/C/D", { navigationCacheKey: KEY }));
    expect(element.textContent).toContain("The deep page body.");

    await act(async () => {
      answer([{ ...WIKI, version: "main" }]);
    });
    await settle();

    expect(element.textContent).toContain("The deep page body.");
    expect(client.calls.filter((call) => call === "page /A/B/C/D")).toHaveLength(1);
    expect(readCachedWikis(KEY)?.[0]?.version).toBe("main");
  });

  it("waits for the fresh list when the route names a wiki the kept list lacks", async () => {
    writeCachedWikis(KEY, [WIKI]);
    const client = new RecordingClient();
    const second: WikiSummary = { id: "second", name: "Second.wiki" };
    client.wikiList = Promise.resolve([WIKI, second]);
    const element = await mount(hostFor(client, "/wikis/Second.wiki/Home", { navigationCacheKey: KEY }));

    // The fake answers every wiki from the same pages; what matters is that
    // the route's wiki was chosen, not the first one in the kept list.
    expect(element.textContent).toContain("The front of the wiki.");
    expect(client.pageWikiIds).toEqual(["second"]);
  });

  it("guesses the home page from the kept tree and keeps the fresh tree for next time", async () => {
    writeCachedPageTree(KEY, WIKI.id, {
      pages: [{ id: 1, isParentPage: false, order: 0, path: "/Home" }],
      loadedPaths: ["/"],
    });
    const client = new RecordingClient();
    client.closeGate();
    client.hold = (call) => call === "list /";
    const element = await mount(hostFor(client, "", { navigationCacheKey: KEY }));

    // The home page was asked for while the root list was still out.
    expect(client.calls).toEqual(expect.arrayContaining(["list /", "page /Home"]));
    client.openGate();
    await settle();
    // The tree is written after a pause, so expanding a branch writes once.
    await settle(700);

    expect(element.textContent).toContain("The front of the wiki.");
    expect(readCachedPageTree(KEY, WIKI.id)?.pages.map((page) => page.path)).toEqual(
      expect.arrayContaining(["/Home", "/A", "/Images"])
    );
  });

  // The hub's timing: the navigation service, which alone holds the route,
  // answers after the kept wiki list and tree are already on screen, and the
  // fresh wiki list later still. The kept tree points at a home page; the
  // route must win over it.
  it("opens the route's page, not the kept home page, when navigation answers late", async () => {
    writeCachedWikis(KEY, [WIKI]);
    writeCachedPageTree(KEY, WIKI.id, {
      pages: [{ id: 1, isParentPage: false, order: 0, path: "/Home" }],
      loadedPaths: ["/"],
    });
    const client = new RecordingClient();
    let answerWikis: (wikis: WikiSummary[]) => void = () => {};
    client.wikiList = new Promise((resolve) => {
      answerWikis = resolve;
    });
    let answerNavigation: (navigation: WikiHostNavigation) => void = () => {};
    const navigation = new Promise<WikiHostNavigation>((resolve) => {
      answerNavigation = resolve;
    });
    const element = await mount(hostFor(client, "", { navigationCacheKey: KEY, getNavigation: () => navigation }));

    expect(client.calls.some((call) => call.startsWith("page "))).toBe(false);
    await act(async () => {
      answerNavigation(navigationAt("/A/B/C/D"));
    });
    await settle();
    expect(element.textContent).toContain("The deep page body.");

    await act(async () => {
      answerWikis([WIKI]);
    });
    await settle();

    expect(element.textContent).toContain("The deep page body.");
    expect(client.calls).not.toContain("page /Home");
  });

  it("survives a kept entry that is not valid", async () => {
    window.localStorage.setItem(`powerwiki:navigation:v1:${KEY}:wikis`, "{not json");
    window.localStorage.setItem(`powerwiki:navigation:v1:${KEY}:tree:${WIKI.id}`, JSON.stringify({ savedAt: Date.now(), value: { pages: "x" } }));
    const client = new RecordingClient();
    const element = await mount(hostFor(client, "/A/B/C/D", { navigationCacheKey: KEY }));

    expect(element.textContent).toContain("The deep page body.");
  });
});
