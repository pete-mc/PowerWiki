// Suggested edits (AB#1952): anyone who can comment proposes a change from a
// suggestion-mode editor that never saves the page; it is posted as a comment
// holding a diff. Apply merges it with the page as it is now, shows the result
// for review, saves only when asked, then answers and resolves the thread.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { HeaderMenuAction } from "../HeaderMenuAction";
import type { WikiHost } from "../../host/WikiHost";
import { FakeWikiRepositoryClient } from "../../sandbox/FakeWikiRepositoryClient";
import { composeSuggestionText, parseSuggestion } from "../../wiki/suggestedEdit";
import type { WikiPageBylineProps } from "./WikiPageByline";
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

const ME = "11111111-0000-0000-0000-000000000001";

function harness(options: { readonly userId?: string } = {}) {
  const client = new FakeWikiRepositoryClient([{ path: PATH, content: BASE }], { latencyMs: 0, userId: options.userId });
  let actions: readonly HeaderMenuAction[] = [];
  let byline: WikiPageBylineProps | undefined;
  const navigation = {
    getHash: () => Promise.resolve(PATH),
    setHash: () => Promise.resolve(),
    onHashChanged: () => {},
    setDocumentTitle: () => {},
  };
  const host = {
    capabilities: {
      comments: true,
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
    context: { userDisplayName: "Tester", projectName: "PowerWiki", projectId: "p", userId: options.userId },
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
    actions: () => actions,
    setActions: (next: readonly HeaderMenuAction[]) => (actions = next),
    byline: () => byline,
    setByline: (next: WikiPageBylineProps | undefined) => (byline = next),
  };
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
    root!.render(<WikiBrowser host={h.host} onHeaderMenuActionsChange={h.setActions} onPageBylineChange={h.setByline} />);
  });
  await settle();
  return container;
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

async function suggest(h: ReturnType<typeof harness>, element: HTMLElement, proposed: string, summary: string) {
  await act(async () => {
    h.actions().find((action) => action.id === "suggest-edit")!.onClick();
  });
  await settle();
  expect(element.textContent).toContain("Suggestion mode.");
  await type(element, proposed);
  const input = element.querySelector<HTMLInputElement>('input[aria-label="Summary of the suggestion"]')!;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(input, summary);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click(button(element, "Submit suggestion"));
}

async function pageId(h: ReturnType<typeof harness>): Promise<number> {
  return (await h.client.getPageMeta(WIKI, PATH)).id!;
}

describe("suggested edits", () => {
  it("are offered in the page menu only where comments are", async () => {
    const h = harness();
    await mount(h);
    expect(h.actions().some((action) => action.id === "suggest-edit")).toBe(true);
  });

  it("post a comment with the diff, never save the page, and show a card with Apply and Dismiss", async () => {
    const h = harness();
    const element = await mount(h);
    const save = vi.spyOn(h.client, "savePage");

    await suggest(h, element, BASE.replace("beta", "beta, improved"), "Improve beta");

    expect(save).not.toHaveBeenCalled();
    expect((await h.client.getPage(WIKI, PATH)).content).toBe(BASE);
    const [comment] = await h.client.listComments(WIKI, await pageId(h));
    expect(comment.text).toContain("**Suggested edit:** Improve beta");
    expect(comment.text).toContain("```diff\n");
    expect(comment.text).toContain("-beta\n+beta, improved");
    expect(comment.text).toMatch(/\[pw-suggestion\]: # "[A-Za-z0-9_-]+"/);
    expect(comment.text).toMatch(/\[pw-anchor\]: # "[A-Za-z0-9_-]+"/);
    expect(parseSuggestion(comment.text)?.meta.proposed).toBe(BASE.replace("beta", "beta, improved"));

    expect(editor(element)).toBeNull();
    const card = element.querySelector(".powerwiki-suggestion-card")!;
    expect(card).not.toBeNull();
    expect(card.textContent).toContain("Improve beta");
    // The compact diff in the card: the old line, then the new one.
    expect(card.querySelector(".powerwiki-compact-diff-line.is-removed")!.textContent).toBe("beta");
    expect(card.querySelector(".powerwiki-compact-diff-line.is-added")!.textContent).toBe("beta, improved");
    expect(card.querySelector(".powerwiki-compact-diff-line.is-added mark")!.textContent).toBe(", improved");
    expect(button(card as HTMLElement, "Apply")).toBeTruthy();
    expect(button(card as HTMLElement, "Dismiss")).toBeTruthy();
    expect(element.querySelector(".powerwiki-comment-thread")!.textContent).not.toContain("pw-suggestion");
  });

  it("refuse a suggestion that changes nothing", async () => {
    const h = harness();
    const element = await mount(h);
    await act(async () => {
      h.actions().find((action) => action.id === "suggest-edit")!.onClick();
    });
    await settle();
    expect(button(element, "Submit suggestion").disabled).toBe(true);
  });

  it("apply by merging with a later change, reviewing, saving, then replying Applied and resolving", async () => {
    const h = harness();
    const element = await mount(h);
    await suggest(h, element, BASE.replace("beta", "beta, improved"), "Improve beta");
    // Someone changes another line after the suggestion was made.
    await h.client.saveAsSomeoneElse(PATH, BASE.replace("gamma", "gamma, edited later"));
    const save = vi.spyOn(h.client, "savePage");

    await click(button(element.querySelector(".powerwiki-suggestion-card") as HTMLElement, "Apply"));

    const merged = "# Notes\n\nalpha\n\nbeta, improved\n\ngamma, edited later\n";
    const dialog = element.querySelector(".wiki-merge-review-dialog")!;
    expect(dialog.textContent).toContain("Apply suggestion");
    expect(dialog.querySelector(".test-diff-modified")!.textContent).toBe(merged);
    expect(save).not.toHaveBeenCalled();

    await click(button(element, "Save page"));

    expect(save).toHaveBeenCalledTimes(1);
    expect((await h.client.getPage(WIKI, PATH)).content).toBe(merged);
    const comments = await h.client.listComments(WIKI, await pageId(h));
    const root = comments.find((comment) => !comment.parentId)!;
    expect(root.state).toBe("resolved");
    expect(comments.find((comment) => comment.parentId === root.id)?.text).toBe("Applied");
  });

  it("still reply Applied when Save is pressed before the page's details have reloaded", async () => {
    // Apply refreshes the open page, which reloads its id and comments. On
    // Azure DevOps that reload can take longer than the review takes to
    // appear; a Save in that window must still answer the thread (AB#1981).
    const h = harness();
    const element = await mount(h);
    await suggest(h, element, BASE.replace("beta", "beta, improved"), "Improve beta");

    const id = await pageId(h);
    let release: (() => void) | undefined;
    const getPageMeta = h.client.getPageMeta.bind(h.client);
    vi.spyOn(h.client, "getPageMeta").mockImplementation(async (wikiId, path) => {
      await new Promise<void>((resolve) => (release = resolve));
      return getPageMeta(wikiId, path);
    });

    await click(button(element.querySelector(".powerwiki-suggestion-card") as HTMLElement, "Apply"));
    expect(element.querySelector(".wiki-merge-review-dialog")).not.toBeNull();
    expect(release).toBeDefined();
    await click(button(element, "Save page"));

    const comments = await h.client.listComments(WIKI, id);
    const root = comments.find((comment) => !comment.parentId)!;
    expect(comments.find((comment) => comment.parentId === root.id)?.text).toBe("Applied");
    expect(root.state).toBe("resolved");
    await act(async () => release?.());
  });

  it("apply with marked conflicts when the same lines changed since", async () => {
    const h = harness();
    const element = await mount(h);
    await suggest(h, element, BASE.replace("beta", "beta, improved"), "Improve beta");
    await h.client.saveAsSomeoneElse(PATH, BASE.replace("beta", "beta, reworded"));

    await click(button(element.querySelector(".powerwiki-suggestion-card") as HTMLElement, "Apply"));

    expect(element.querySelector(".wiki-merge-review-dialog")).toBeNull();
    expect(editor(element).value).toContain("<<<<<<< Your changes\nbeta, improved\n=======\nbeta, reworded\n");
    expect(element.textContent).toContain("The page has changed since this suggestion was made");
    expect(button(element, "Save").disabled).toBe(true);
  });

  it("dismiss with a reason, replying and resolving without touching the page", async () => {
    const h = harness();
    (h.host.dialogs.prompt as ReturnType<typeof vi.fn>).mockResolvedValue("Out of scope");
    const element = await mount(h);
    await suggest(h, element, BASE.replace("beta", "beta, improved"), "Improve beta");
    const save = vi.spyOn(h.client, "savePage");

    await click(button(element.querySelector(".powerwiki-suggestion-card") as HTMLElement, "Dismiss"));

    expect(save).not.toHaveBeenCalled();
    const comments = await h.client.listComments(WIKI, await pageId(h));
    const root = comments.find((comment) => !comment.parentId)!;
    expect(root.state).toBe("resolved");
    expect(comments.find((comment) => comment.parentId === root.id)?.text).toBe("Dismissed: Out of scope");
  });

  describe("when the suggestion is someone else's", () => {
    const suggestionText = composeSuggestionText({
      base: BASE,
      proposed: BASE.replace("beta", "beta, improved"),
      summary: "Their change",
    });

    async function openComments(h: ReturnType<typeof harness>) {
      await act(async () => h.byline()!.onToggleComments!());
      await settle();
    }

    it("dismissing answers it and shows it settled, without resolving what only its author can", async () => {
      const h = harness({ userId: ME });
      (h.host.dialogs.prompt as ReturnType<typeof vi.fn>).mockResolvedValue("");
      await h.client.commentAsSomeoneElse(PATH, suggestionText);
      const setState = vi.spyOn(h.client, "setCommentState");
      const element = await mount(h);
      await openComments(h);

      const card = () => element.querySelector<HTMLElement>(".powerwiki-suggestion-card")!;
      expect(() => button(element, "Resolve")).toThrow();
      await click(button(card(), "Dismiss"));

      expect(setState).not.toHaveBeenCalled();
      const comments = await h.client.listComments(WIKI, await pageId(h));
      const root = comments.find((comment) => !comment.parentId)!;
      expect(root.state).toBe("active");
      expect(comments.find((comment) => comment.parentId === root.id)?.text).toBe("Dismissed");

      // Settled all the same: under Resolved, labelled, nothing left to apply.
      const resolvedGroup = element.querySelector(".powerwiki-comment-group-resolved")!;
      expect(resolvedGroup.contains(card())).toBe(true);
      expect(card().querySelector(".powerwiki-suggestion-card-outcome")!.textContent).toBe("Dismissed");
      expect(() => button(card(), "Apply")).toThrow();
      expect(element.querySelector('[role="alert"]')).toBeNull();
      expect(h.byline()!.commentCount).toBe(0);
    });

    it("dismissing by its author still resolves it", async () => {
      const h = harness({ userId: ME });
      (h.host.dialogs.prompt as ReturnType<typeof vi.fn>).mockResolvedValue("");
      const element = await mount(h);
      await suggest(h, element, BASE.replace("beta", "beta, improved"), "Mine");

      await click(button(element.querySelector(".powerwiki-suggestion-card") as HTMLElement, "Dismiss"));
      const comments = await h.client.listComments(WIKI, await pageId(h));
      expect(comments.find((comment) => !comment.parentId)!.state).toBe("resolved");
    });
  });

  describe("resolving threads", () => {
    async function openComments(h: ReturnType<typeof harness>) {
      await act(async () => h.byline()!.onToggleComments!());
      await settle();
    }

    function thread(element: HTMLElement, text: string): HTMLElement {
      return [...element.querySelectorAll<HTMLElement>(".powerwiki-comment-thread")].find((candidate) =>
        candidate.textContent?.includes(text)
      )!;
    }

    it("offers Resolve only on the user's own threads", async () => {
      const h = harness({ userId: ME });
      await h.client.addComment(WIKI, await pageId(h), "My comment");
      await h.client.commentAsSomeoneElse(PATH, "Their comment");
      const element = await mount(h);
      await openComments(h);

      expect(button(thread(element, "My comment"), "Resolve")).toBeTruthy();
      expect(() => button(thread(element, "Their comment"), "Resolve")).toThrow();
    });

    it("says on the thread when a resolve is refused, and keeps Resolve elsewhere", async () => {
      const h = harness({ userId: ME });
      await h.client.addComment(WIKI, await pageId(h), "First of mine");
      await h.client.addComment(WIKI, await pageId(h), "Second of mine");
      vi.spyOn(h.client, "setCommentState").mockRejectedValueOnce(new Error("VS403664: refused"));
      const element = await mount(h);
      await openComments(h);

      await click(button(thread(element, "First of mine"), "Resolve"));

      expect(thread(element, "First of mine").querySelector('[role="alert"]')!.textContent).toContain("VS403664: refused");
      expect(thread(element, "Second of mine").querySelector('[role="alert"]')).toBeNull();
      expect(element.textContent).not.toContain("cannot be resolved here");
      expect(button(thread(element, "Second of mine"), "Resolve")).toBeTruthy();

      await click(button(thread(element, "Second of mine"), "Resolve"));
      const comments = await h.client.listComments(WIKI, await pageId(h));
      expect(comments.find((comment) => comment.text === "Second of mine")!.state).toBe("resolved");
    });
  });
});
