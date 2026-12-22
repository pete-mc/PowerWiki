// Links to pages that do not exist, in the hub.
//
// A deep link to a missing page used to open the wiki's home page and rewrite
// the address to it, so a mistyped or outdated link looked as if it had worked;
// a broken link followed from inside a page replaced the whole wiki, tree and
// all, with "Unable to load wiki". Both now show "Page not found" in the content
// area, as the built-in Azure DevOps Wiki does.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { WikiHost, WikiHostNavigation } from "../../host/WikiHost";
import { FakeWikiRepositoryClient } from "../../sandbox/FakeWikiRepositoryClient";
import { WikiBrowser } from "./WikiBrowser";

const SEED = [
  { path: "/Home", content: "# Home\n\nThe front of the wiki." },
  { path: "/Guides", content: "# Guides\n\nGuides body." },
  { path: "/Guides/Alpha", content: "# Alpha\n\nAlpha page body." },
];

interface Harness {
  readonly host: WikiHost;
  readonly client: FakeWikiRepositoryClient;
  readonly navigation: WikiHostNavigation & { setHash: ReturnType<typeof vi.fn> };
  /** Simulates the user changing the address (Back, or a link in the page). */
  changeHash(hash: string): Promise<void>;
}

function harness(initialHash: string): Harness {
  const client = new FakeWikiRepositoryClient(SEED, { latencyMs: 0 });
  let listener: ((hash: string) => void) | undefined;
  const navigation = {
    getHash: () => Promise.resolve(initialHash),
    setHash: vi.fn(() => Promise.resolve()),
    onHashChanged: (callback: (hash: string) => void) => {
      listener = callback;
    },
    setDocumentTitle: () => {},
  };
  const host = {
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
      embeds: false,
      pullRequests: false,
      vsCodeHandoff: false,
    },
    context: { userDisplayName: "Tester", projectName: "PowerWiki", projectId: "p" },
    wikiClient: client,
    dialogs: {
      alert: vi.fn(() => Promise.resolve()),
      confirm: vi.fn(() => Promise.resolve(true)),
      prompt: vi.fn(() => Promise.resolve(undefined)),
    },
    getNavigation: () => Promise.resolve(navigation),
    loadImageObjectUrl: (url: string) => Promise.resolve(url),
    loadImageDataUrl: (url: string) => Promise.resolve(url),
    openExternal: () => {},
    saveExportedFile: () => Promise.resolve(),
    buildPageUrl: () => undefined,
    buildAttachmentUrl: () => undefined,
  } as unknown as WikiHost;

  return {
    host,
    client,
    navigation,
    async changeHash(hash: string) {
      await act(async () => {
        listener?.(hash);
        await Promise.resolve();
      });
      await settle();
    },
  };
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

async function click(element: Element | null | undefined): Promise<void> {
  expect(element).toBeTruthy();
  await act(async () => {
    (element as HTMLElement).click();
    await Promise.resolve();
  });
  await settle();
}

const notFound = (element: Element) => element.querySelector(".powerwiki-page-not-found");

afterEach(() => {
  if (root) {
    act(() => root!.unmount());
  }
  root = undefined;
  container?.remove();
  container = undefined;
});

describe("a deep link to a page that does not exist", () => {
  it("says the page was not found, naming it, instead of opening the home page", async () => {
    const element = await mount(harness("/Guides/Gone").host);

    expect(notFound(element)?.textContent).toContain("Page not found");
    expect(notFound(element)?.textContent).toContain("/Guides/Gone");
    expect(element.textContent).not.toContain("The front of the wiki.");
  });

  it("keeps the address on the page that was asked for", async () => {
    const { host, navigation } = harness("/Guides/Gone");
    await mount(host);

    const written = navigation.setHash.mock.calls.map(([hash]) => hash);
    expect(written).not.toContain("/Home");
  });

  it("keeps the page tree, so the user can go somewhere else", async () => {
    const element = await mount(harness("/Guides/Gone").host);

    expect(element.querySelectorAll(".wiki-page-tree-link").length).toBeGreaterThan(0);
  });

  it("offers the home page", async () => {
    const element = await mount(harness("/Guides/Gone").host);

    await click(element.querySelector(".powerwiki-page-not-found-home"));

    expect(element.textContent).toContain("The front of the wiki.");
    expect(notFound(element)).toBeNull();
  });

  it("offers to create the page, at the path the link asked for", async () => {
    const { host, client } = harness("/Guides/Gone");
    const element = await mount(host);

    await click(element.querySelector(".powerwiki-page-not-found-create"));

    await expect(client.getPage("sandbox-wiki", "/Guides/Gone")).resolves.toMatchObject({ path: "/Guides/Gone" });
    expect(notFound(element)).toBeNull();
  });

  it("still opens a page that does exist", async () => {
    const element = await mount(harness("/Guides/Alpha").host);

    expect(element.textContent).toContain("Alpha page body.");
    expect(notFound(element)).toBeNull();
  });
});

describe("a link followed to a page that does not exist", () => {
  it("shows Page not found in the content area instead of replacing the whole wiki", async () => {
    const { host, changeHash } = harness("/Home");
    const element = await mount(host);

    await changeHash("/Nowhere");

    expect(notFound(element)?.textContent).toContain("/Nowhere");
    expect(element.textContent).not.toContain("Unable to load wiki");
    expect(element.querySelectorAll(".wiki-page-tree-link").length).toBeGreaterThan(0);
  });

  it("clears once a real page is opened", async () => {
    const { host, changeHash } = harness("/Home");
    const element = await mount(host);
    await changeHash("/Nowhere");

    await changeHash("/Guides");

    expect(element.textContent).toContain("Guides body.");
    expect(notFound(element)).toBeNull();
  });
});
