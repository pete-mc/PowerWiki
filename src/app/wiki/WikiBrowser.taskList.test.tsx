// Ticking a task list item in the page view saves the page — through the same
// savePage the editor uses, and never over a newer version.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { WikiHost } from "../../host/WikiHost";
import { FakeWikiRepositoryClient } from "../../sandbox/FakeWikiRepositoryClient";
import { WikiBrowser } from "./WikiBrowser";

const WIKI = "sandbox-wiki";
const CONTENT = "# Plan\n\n- [ ] Write it\n- [x] Test it\n";

function harness(content = CONTENT): { host: WikiHost; client: FakeWikiRepositoryClient } {
  const client = new FakeWikiRepositoryClient([{ path: "/Plan", content }], { latencyMs: 0 });
  const navigation = {
    getHash: () => Promise.resolve("/Plan"),
    setHash: () => Promise.resolve(),
    onHashChanged: () => {},
    setDocumentTitle: () => {},
  };
  const host = {
    capabilities: {
      comments: false,
      follow: false,
      workItems: false,
      mentions: false,
      pageTree: false,
      linkedPages: false,
      linkedWorkItems: false,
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
  return { host, client };
}

let container: HTMLDivElement | undefined;
let root: Root | undefined;

async function settle(ms = 80): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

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

function boxes(element: HTMLElement): HTMLInputElement[] {
  return [...element.querySelectorAll<HTMLInputElement>(".markdown-preview input.task-list-item-checkbox")];
}

async function tick(box: HTMLInputElement): Promise<void> {
  await act(async () => {
    box.click();
  });
  await settle();
}

afterEach(() => {
  if (root) {
    act(() => root!.unmount());
  }
  root = undefined;
  container?.remove();
  container = undefined;
});

describe("ticking a task list item in the page view", () => {
  it("saves the page with only that item changed, and shows the saved state", async () => {
    const { host, client } = harness();
    const save = vi.spyOn(client, "savePage");
    const element = await mount(host);

    expect(boxes(element).map((box) => box.disabled)).toEqual([false, false]);
    await tick(boxes(element)[0]);

    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][1]).toMatchObject({ path: "/Plan", version: "sandbox-1" });
    expect((await client.getPage(WIKI, "/Plan")).content).toBe("# Plan\n\n- [x] Write it\n- [x] Test it\n");
    expect(boxes(element).map((box) => box.checked)).toEqual([true, true]);
    expect(boxes(element).every((box) => !box.disabled)).toBe(true);
  });

  it("changes only the tick, leaving a one-line query table for the editor's save to convert", async () => {
    // Saving from the editor converts "::: query-table <id> :::" to the form the
    // built-in wiki reads (AB#1985); a tick is a one-character change and stays one.
    const page = "# Plan\r\n\r\n::: query-table abc123 :::\r\n\r\n- [ ] Write it\r\n";
    const { host, client } = harness(page);
    const element = await mount(host);

    await tick(boxes(element)[0]);

    expect((await client.getPage(WIKI, "/Plan")).content).toBe(page.replace("- [ ]", "- [x]"));
  });

  it("can untick an item", async () => {
    const { host, client } = harness();
    const element = await mount(host);

    await tick(boxes(element)[1]);

    expect((await client.getPage(WIKI, "/Plan")).content).toBe("# Plan\n\n- [ ] Write it\n- [ ] Test it\n");
  });

  it("reloads and says so, rather than overwriting, when the page changed since it was shown", async () => {
    const { host, client } = harness();
    const element = await mount(host);
    // Someone else saves first.
    await client.savePage(WIKI, { path: "/Plan", content: "# Plan\n\n- [ ] Write it\n- [x] Test it\n- [ ] Ship it\n" });
    const save = vi.spyOn(client, "savePage");

    await tick(boxes(element)[0]);

    expect(save).not.toHaveBeenCalled();
    expect(element.querySelector(".wiki-task-list-notice")?.textContent).toContain("changed elsewhere");
    expect(boxes(element)).toHaveLength(3);
    expect(boxes(element)[0].checked).toBe(false);
  });

  it("treats a rejected save as a conflict when the page has moved on", async () => {
    const { host, client } = harness();
    const element = await mount(host);
    // The service rejects the If-Match because a save landed in between.
    vi.spyOn(client, "savePage").mockImplementationOnce(async () => {
      await FakeWikiRepositoryClient.prototype.savePage.call(client, WIKI, {
        path: "/Plan",
        content: "# Plan\n\nRewritten.\n",
      });
      throw new Error("412 Precondition Failed");
    });

    await tick(boxes(element)[0]);

    expect(element.querySelector(".wiki-task-list-notice")?.textContent).toContain("changed elsewhere");
    expect(element.textContent).toContain("Rewritten.");
    expect((await client.getPage(WIKI, "/Plan")).content).toBe("# Plan\n\nRewritten.\n");
  });

  it("reports a failed save and puts the checkbox back", async () => {
    const { host, client } = harness();
    const element = await mount(host);
    vi.spyOn(client, "savePage").mockRejectedValueOnce(new Error("You do not have permission to edit this page."));

    await tick(boxes(element)[0]);

    expect(element.querySelector(".wiki-task-list-notice")?.textContent).toContain("permission");
    expect(boxes(element)[0].checked).toBe(false);
    expect((await client.getPage(WIKI, "/Plan")).content).toBe(CONTENT);
  });
});
