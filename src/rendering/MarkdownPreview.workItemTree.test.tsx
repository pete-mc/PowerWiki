// A work item tree drawn in the preview opens the native work item form when a
// node is clicked, or focused and activated with Enter or Space. Mermaid runs
// with securityLevel "strict", so its own `click` directives are off and the
// preview wires the nodes itself after each render.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { WorkItemTreeData } from "./workItemTree";

// Stand-in for Mermaid: draws each node the generated source declares as a
// `g.node` with Mermaid 13's `data-id`, which is all the wiring relies on.
// The real renderer's markup is pinned in workItemTreeRender.test.ts.
vi.mock("./renderMermaidDiagrams", () => ({
  MERMAID_SOURCE_ATTR: "data-mermaid-source",
  renderMermaidDiagrams: async (container: HTMLElement) => {
    for (const pre of Array.from(container.querySelectorAll<HTMLElement>("pre.mermaid"))) {
      const ids = [...(pre.textContent ?? "").matchAll(/^ {4}(\w+)[[(]/gm)].map((match) => match[1]);
      pre.className = "mermaid-rendered";
      pre.innerHTML =
        "<svg>" + ids.map((id) => `<g class="node" data-id="${id}"><text>${id}</text></g>`).join("") + "</svg>";
    }
  },
}));

const { MarkdownPreview } = await import("./MarkdownPreview");

const DATA: WorkItemTreeData = {
  rootId: 5,
  links: [{ parent: 5, child: 6 }],
  items: [
    { id: 5, type: "Epic", title: "Power Wiki" },
    { id: 6, type: "Issue", title: "Child" },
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

async function renderTree(onOpenWorkItem = vi.fn()) {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => {
    root!.render(
      <MarkdownPreview
        markdown={"::: workitem-tree 5 depth=1 :::"}
        onLoadWorkItemTree={async () => DATA}
        onOpenWorkItem={onOpenWorkItem}
      />
    );
  });
  await vi.waitFor(() => expect(container!.querySelector('[data-powerwiki-tree-item="6"]')).not.toBeNull());
  return onOpenWorkItem;
}

describe("work item tree in the preview", () => {
  it("opens the work item when a node is clicked", async () => {
    const onOpenWorkItem = await renderTree();
    const label = container!.querySelector('[data-powerwiki-tree-item="6"] text')!;
    act(() => {
      label.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });
    expect(onOpenWorkItem).toHaveBeenCalledWith(6);
  });

  it.each(["Enter", " "])("opens the focused work item on %j", async (key) => {
    const onOpenWorkItem = await renderTree();
    const node = container!.querySelector<SVGGElement>('[data-powerwiki-tree-item="5"]')!;
    expect(node.getAttribute("tabindex")).toBe("0");
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    act(() => {
      node.dispatchEvent(event);
    });
    expect(onOpenWorkItem).toHaveBeenCalledWith(5);
    expect(event.defaultPrevented).toBe(true);
  });

  it("ignores other keys", async () => {
    const onOpenWorkItem = await renderTree();
    const node = container!.querySelector('[data-powerwiki-tree-item="5"]')!;
    act(() => {
      node.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }));
    });
    expect(onOpenWorkItem).not.toHaveBeenCalled();
  });
});
