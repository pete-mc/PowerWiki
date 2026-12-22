// Deep links in the hub: the route a link carries has to reach the page.
//
// Three ways it was lost: a page name with `+` in it was written into the hash
// raw, which the host reads as a space; the heading of a deep link was dropped
// from the address once the page loaded; and a navigation service that took
// longer than the host was willing to wait for it was given up on, so the wiki
// opened its home page and stayed off host navigation for the whole session.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { WikiHost, WikiHostNavigation } from "../../host/WikiHost";
import { FakeWikiRepositoryClient } from "../../sandbox/FakeWikiRepositoryClient";
import { WikiBrowser } from "./WikiBrowser";

const SEED = [
  { path: "/Home", content: "# Home\n\nThe front of the wiki." },
  { path: "/Guides", content: "# Guides\n\nGuides body." },
  { path: "/Guides/Alpha", content: "# Alpha\n\n## Intro\n\nAlpha page body." },
  { path: "/C++ tips", content: "# C++ tips\n\nPlus page body." },
  { path: "/Q&A", content: "# Q&A\n\nAmpersand page body." },
];

type Navigation = WikiHostNavigation & {
  setHash: ReturnType<typeof vi.fn>;
  onHashChanged: ReturnType<typeof vi.fn>;
};

function navigationFor(getHash: () => Promise<string>): Navigation {
  return {
    getHash,
    setHash: vi.fn(() => Promise.resolve()),
    onHashChanged: vi.fn((_callback: (hash: string) => void) => {}),
    setDocumentTitle: () => {},
  };
}

function hostWith(getNavigation: () => Promise<WikiHostNavigation | undefined>): WikiHost {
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
    wikiClient: new FakeWikiRepositoryClient(SEED, { latencyMs: 0 }),
    dialogs: {
      alert: vi.fn(() => Promise.resolve()),
      confirm: vi.fn(() => Promise.resolve(true)),
      prompt: vi.fn(() => Promise.resolve(undefined)),
    },
    getNavigation,
    loadImageObjectUrl: (url: string) => Promise.resolve(url),
    loadImageDataUrl: (url: string) => Promise.resolve(url),
    openExternal: () => {},
    saveExportedFile: () => Promise.resolve(),
    buildPageUrl: () => undefined,
    buildAttachmentUrl: () => undefined,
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

async function settle(ms = 120): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

const written = (navigation: Navigation) => navigation.setHash.mock.calls.map(([hash]) => hash as string);

afterEach(() => {
  if (root) {
    act(() => root!.unmount());
  }
  root = undefined;
  container?.remove();
  container = undefined;
  // With no navigation service the app routes through the document's own hash.
  window.location.hash = "";
});

describe("a page name with characters the hash cannot hold raw", () => {
  it("opens a page with + in its name from its deep link", async () => {
    const navigation = navigationFor(() => Promise.resolve("/C%2B%2B%20tips"));
    const element = await mount(hostWith(() => Promise.resolve(navigation)));

    expect(element.textContent).toContain("Plus page body.");
    expect(element.querySelector(".powerwiki-page-not-found")).toBeNull();
  });

  it("writes + escaped, so the host does not read it as a space", async () => {
    const navigation = navigationFor(() => Promise.resolve("/C%2B%2B%20tips"));
    await mount(hostWith(() => Promise.resolve(navigation)));

    expect(written(navigation)).toContain("/C%2B%2B%20tips");
    expect(written(navigation).some((hash) => hash.includes("+"))).toBe(false);
  });

  it("writes & escaped, so it is not taken for the anchor marker", async () => {
    const navigation = navigationFor(() => Promise.resolve("/Q%26A"));
    const element = await mount(hostWith(() => Promise.resolve(navigation)));

    expect(element.textContent).toContain("Ampersand page body.");
    expect(written(navigation)).toContain("/Q%26A");
  });
});

describe("a deep link to a heading", () => {
  it("keeps the anchor in the address after the page loads", async () => {
    const navigation = navigationFor(() => Promise.resolve("/Guides/Alpha&anchor=intro"));
    const element = await mount(hostWith(() => Promise.resolve(navigation)));

    expect(element.textContent).toContain("Alpha page body.");
    expect(written(navigation)).toContain("/Guides/Alpha&anchor=intro");
  });
});

describe("a host that is slow to hand over navigation", () => {
  it("still opens the deep-linked page when the service arrives after the wiki loaded", async () => {
    const navigation = navigationFor(() => Promise.resolve("/Guides/Alpha"));
    let release: () => void = () => {};
    const arrived = new Promise<void>((resolve) => {
      release = resolve;
    });
    const getNavigation = vi
      .fn<() => Promise<WikiHostNavigation | undefined>>()
      .mockResolvedValueOnce(undefined)
      .mockImplementation(() => arrived.then(() => navigation));
    const element = await mount(hostWith(getNavigation));
    expect(element.textContent).toContain("The front of the wiki.");

    release();
    await settle();

    expect(element.textContent).toContain("Alpha page body.");
    expect(navigation.onHashChanged).toHaveBeenCalled();
    expect(written(navigation)).toContain("/Guides/Alpha");
  });

  it("leaves a page the user has already opened, and writes that one to the address", async () => {
    const navigation = navigationFor(() => Promise.resolve("/Guides/Alpha"));
    let release: () => void = () => {};
    const arrived = new Promise<void>((resolve) => {
      release = resolve;
    });
    const getNavigation = vi
      .fn<() => Promise<WikiHostNavigation | undefined>>()
      .mockResolvedValueOnce(undefined)
      .mockImplementation(() => arrived.then(() => navigation));
    const element = await mount(hostWith(getNavigation));

    const guides = Array.from(element.querySelectorAll<HTMLElement>(".wiki-page-tree-link")).find(
      (link) => link.textContent?.trim() === "Guides"
    );
    expect(guides).toBeTruthy();
    await act(async () => {
      guides!.click();
      await Promise.resolve();
    });
    await settle();
    expect(element.textContent).toContain("Guides body.");

    release();
    await settle();

    expect(element.textContent).toContain("Guides body.");
    expect(element.textContent).not.toContain("Alpha page body.");
    expect(written(navigation)).toContain("/Guides");
  });

  it("loads the wiki when reading the host's hash fails", async () => {
    const navigation = navigationFor(() => Promise.reject(new Error("host gone")));
    const element = await mount(hostWith(() => Promise.resolve(navigation)));

    expect(element.textContent).toContain("The front of the wiki.");
  });

  it("loads the wiki when asking for the service fails", async () => {
    const element = await mount(hostWith(() => Promise.reject(new Error("no service"))));

    expect(element.textContent).toContain("The front of the wiki.");
  });
});
