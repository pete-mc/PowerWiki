// A save that loses a race (someone else saved the page first) merges the two
// edits instead of failing: a clean merge is reviewed before it is saved, and
// overlapping edits become marked conflict blocks that block saving.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { HeaderMenuAction } from "../HeaderMenuAction";
import type { WikiHost } from "../../host/WikiHost";
import { FakeWikiRepositoryClient } from "../../sandbox/FakeWikiRepositoryClient";
import { WikiBrowser } from "./WikiBrowser";

// Monaco does not run under jsdom: the editor is a textarea and the diff two
// <pre>s, which is all this flow needs from them.
vi.mock("./WikiPageEditor", () => ({
  WikiPageEditor: ({ onChange, value }: { onChange: (value: string) => void; value: string }) => (
    <textarea aria-label="Markdown" onChange={(event) => onChange(event.target.value)} value={value} />
  ),
}));
vi.mock("./WikiRichTextEditor", () => ({
  WikiRichTextEditor: ({ value }: { value: string }) => <div className="test-rich-text">{value}</div>,
}));
vi.mock("./MonacoDiffView", () => ({
  MonacoDiffView: ({ modified, original }: { modified: string; original: string }) => (
    <div className="test-diff">
      <pre className="test-diff-original">{original}</pre>
      <pre className="test-diff-modified">{modified}</pre>
    </div>
  ),
}));

const WIKI = "sandbox-wiki";
const PATH = "/Notes";
const BASE = "# Notes\n\nalpha\n\nbeta\n\ngamma\n";

function harness() {
  const client = new FakeWikiRepositoryClient([{ path: PATH, content: BASE }], { latencyMs: 0 });
  let actions: readonly HeaderMenuAction[] = [];
  const navigation = {
    getHash: () => Promise.resolve(PATH),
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
  return { host, client, actions: () => actions, setActions: (next: readonly HeaderMenuAction[]) => (actions = next) };
}

let container: HTMLDivElement | undefined;
let root: Root | undefined;

async function settle(ms = 60): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

async function mount(h: ReturnType<typeof harness>): Promise<HTMLDivElement> {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(<WikiBrowser host={h.host} onHeaderMenuActionsChange={h.setActions} />);
  });
  await settle();
  return container;
}

async function startEditing(h: ReturnType<typeof harness>): Promise<void> {
  await act(async () => {
    h.actions().find((action) => action.id === "edit-page")!.onClick();
  });
  await settle();
}

function editor(element: HTMLElement): HTMLTextAreaElement {
  return element.querySelector<HTMLTextAreaElement>('textarea[aria-label="Markdown"]')!;
}

async function type(element: HTMLElement, value: string): Promise<void> {
  const textarea = editor(element);
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    setter.call(textarea, value);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function button(element: HTMLElement, label: string): HTMLButtonElement {
  const found = [...element.querySelectorAll<HTMLButtonElement>("button")].find(
    (candidate) => candidate.textContent?.trim() === label
  );
  if (!found) {
    throw new Error(`No "${label}" button`);
  }
  return found;
}

async function click(target: HTMLElement): Promise<void> {
  await act(async () => {
    target.click();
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
  window.localStorage.clear();
});

describe("saving a page someone else saved first", () => {
  it("merges edits to different lines, shows the result, and saves it only when asked", async () => {
    const h = harness();
    const element = await mount(h);
    await startEditing(h);
    await type(element, BASE.replace("alpha", "ALPHA (mine)"));
    await h.client.saveAsSomeoneElse(PATH, BASE.replace("gamma", "GAMMA (theirs)"));
    const save = vi.spyOn(h.client, "savePage");

    await click(button(element, "Save"));

    // One refused save, nothing written: the review is open.
    expect(save).toHaveBeenCalledTimes(1);
    expect((await h.client.getPage(WIKI, PATH)).content).toBe(BASE.replace("gamma", "GAMMA (theirs)"));
    const dialog = element.querySelector(".wiki-merge-review-dialog")!;
    expect(dialog).not.toBeNull();
    expect(dialog.querySelector(".test-diff-original")!.textContent).toBe(BASE.replace("gamma", "GAMMA (theirs)"));
    const merged = "# Notes\n\nALPHA (mine)\n\nbeta\n\nGAMMA (theirs)\n";
    expect(dialog.querySelector(".test-diff-modified")!.textContent).toBe(merged);

    await click(button(element, "Save merged"));

    expect(save).toHaveBeenCalledTimes(2);
    expect((await h.client.getPage(WIKI, PATH)).content).toBe(merged);
    expect(element.querySelector(".wiki-merge-review-dialog")).toBeNull();
    expect(editor(element)).toBeNull();
    expect(element.querySelector(".markdown-preview")!.textContent).toContain("ALPHA (mine)");
    expect(element.querySelector(".markdown-preview")!.textContent).toContain("GAMMA (theirs)");
  });

  it("goes back to editing with the merged text, and saves it against the new version", async () => {
    const h = harness();
    const element = await mount(h);
    await startEditing(h);
    await type(element, BASE.replace("alpha", "mine"));
    await h.client.saveAsSomeoneElse(PATH, BASE.replace("gamma", "theirs"));

    await click(button(element, "Save"));
    await click(button(element, "Back to editing"));

    expect(element.querySelector(".wiki-merge-review-dialog")).toBeNull();
    expect(editor(element).value).toBe("# Notes\n\nmine\n\nbeta\n\ntheirs\n");

    await type(element, "# Notes\n\nmine, edited again\n\nbeta\n\ntheirs\n");
    await click(button(element, "Save"));

    expect((await h.client.getPage(WIKI, PATH)).content).toBe("# Notes\n\nmine, edited again\n\nbeta\n\ntheirs\n");
  });

  it("marks overlapping edits as conflicts and blocks saving until they are resolved", async () => {
    const h = harness();
    const element = await mount(h);
    await startEditing(h);
    await type(element, BASE.replace("beta", "beta (mine)"));
    await h.client.saveAsSomeoneElse(PATH, BASE.replace("beta", "beta (theirs)"));

    await click(button(element, "Save"));

    expect(element.querySelector(".wiki-merge-review-dialog")).toBeNull();
    expect(editor(element).value).toBe(
      "# Notes\n\nalpha\n\n<<<<<<< Your changes\nbeta (mine)\n=======\nbeta (theirs)\n>>>>>>> Saved by someone else\n\ngamma\n"
    );
    expect(element.querySelector(".wiki-editor-conflict-notice")?.textContent).toContain("overlaps yours");
    expect(button(element, "Save").disabled).toBe(true);
    const richText = element.querySelector<HTMLOptionElement>('select[aria-label="Edit mode"] option[value="richText"]');
    expect(richText?.disabled).toBe(true);
    // Stored page untouched.
    expect((await h.client.getPage(WIKI, PATH)).content).toBe(BASE.replace("beta", "beta (theirs)"));

    // Resolve: keep both lines, drop the markers. The save uses the new version.
    await type(element, "# Notes\n\nalpha\n\nbeta (mine)\nbeta (theirs)\n\ngamma\n");
    expect(element.querySelector(".wiki-editor-conflict-notice")).toBeNull();
    await click(button(element, "Save"));

    expect((await h.client.getPage(WIKI, PATH)).content).toBe("# Notes\n\nalpha\n\nbeta (mine)\nbeta (theirs)\n\ngamma\n");
    expect(editor(element)).toBeNull();
  });

  it("switches from rich text to the Markdown editor when conflicts are marked", async () => {
    const h = harness();
    const element = await mount(h);
    await startEditing(h);
    await type(element, BASE.replace("beta", "mine"));
    const select = element.querySelector<HTMLSelectElement>('select[aria-label="Edit mode"]')!;
    await act(async () => {
      select.value = "richText";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(element.querySelector(".test-rich-text")).not.toBeNull();
    await h.client.saveAsSomeoneElse(PATH, BASE.replace("beta", "theirs"));

    await click(button(element, "Save"));

    expect(select.value).toBe("code");
    expect(element.querySelector(".test-rich-text")).toBeNull();
    expect(editor(element).value).toContain("<<<<<<< Your changes");
  });

  it("keeps saving blocked while a marker from the merge is left behind", async () => {
    const h = harness();
    const element = await mount(h);
    await startEditing(h);
    await type(element, BASE.replace("beta", "mine"));
    await h.client.saveAsSomeoneElse(PATH, BASE.replace("beta", "theirs"));
    await click(button(element, "Save"));
    const save = vi.spyOn(h.client, "savePage");

    // Half-resolved: the opening marker and separator are gone, the closing one is not.
    await type(element, "# Notes\n\nalpha\n\nmine\n>>>>>>> Saved by someone else\n\ngamma\n");

    expect(element.querySelector(".wiki-editor-conflict-notice")).not.toBeNull();
    expect(button(element, "Save").disabled).toBe(true);
    expect(save).not.toHaveBeenCalled();
  });

  it("still saves a page that documents the markers in a code block", async () => {
    const h = harness();
    const element = await mount(h);
    await startEditing(h);
    const documented = `${BASE}\n\`\`\`text\n<<<<<<< Your changes\n=======\n>>>>>>> Saved by someone else\n\`\`\`\n`;
    await type(element, documented);
    await click(button(element, "Save"));
    expect((await h.client.getPage(WIKI, PATH)).content).toBe(documented);

    await startEditing(h);
    await type(element, documented.replace("alpha", "alpha, edited"));
    expect(element.querySelector(".wiki-editor-conflict-notice")).toBeNull();
    await click(button(element, "Save"));
    expect((await h.client.getPage(WIKI, PATH)).content).toBe(documented.replace("alpha", "alpha, edited"));
  });

  it("closes the editor without saving when the other save already made the same change", async () => {
    const h = harness();
    const element = await mount(h);
    await startEditing(h);
    await type(element, BASE.replace("alpha", "same"));
    await h.client.saveAsSomeoneElse(PATH, BASE.replace("alpha", "same"));
    const save = vi.spyOn(h.client, "savePage");

    await click(button(element, "Save"));

    expect(save).toHaveBeenCalledTimes(1);
    expect(editor(element)).toBeNull();
    expect(element.querySelector(".wiki-task-list-notice")?.textContent).toContain("same changes");
  });

  it("reports other save failures as before", async () => {
    const h = harness();
    const element = await mount(h);
    await startEditing(h);
    await type(element, BASE.replace("alpha", "mine"));
    vi.spyOn(h.client, "savePage").mockRejectedValueOnce(new Error("You do not have permission to edit this page."));

    await click(button(element, "Save"));

    expect(element.querySelector(".wiki-editor-error")?.textContent).toContain("permission");
    expect(element.querySelector(".wiki-merge-review-dialog")).toBeNull();
  });

  it("keeps the version the edit started from with the autosaved draft", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const h = harness();
      const element = await mount(h);
      await startEditing(h);
      await type(element, BASE.replace("alpha", "mine"));
      await act(async () => {
        vi.advanceTimersByTime(1000);
      });

      const stored = JSON.parse(window.localStorage.getItem(`powerwiki:draft:${WIKI}::${PATH}`)!);
      expect(stored.base).toEqual({ content: BASE, version: "sandbox-1" });
    } finally {
      vi.useRealTimers();
    }
  });
});
