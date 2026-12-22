import { describe, expect, it } from "vitest";

import { isInteractiveClickTarget } from "./passageClick";

function render(html: string): HTMLElement {
  const root = document.createElement("div");
  root.innerHTML = html;
  return root;
}

describe("isInteractiveClickTarget", () => {
  it("treats plain passage text as a passage click", () => {
    const root = render("<p>In production, <strong>the deployment</strong> runs nightly.</p>");
    expect(isInteractiveClickTarget(root.querySelector("p"))).toBe(false);
    expect(isInteractiveClickTarget(root.querySelector("strong"))).toBe(false);
    expect(isInteractiveClickTarget(root.querySelector("p")!.firstChild)).toBe(false);
    expect(isInteractiveClickTarget(null)).toBe(false);
  });

  it("leaves links, buttons and form controls to themselves", () => {
    const root = render(
      '<p><a href="#x"><span>link</span></a> <button>go</button> <input type="checkbox"> <span role="button">chip</span></p>'
    );
    expect(isInteractiveClickTarget(root.querySelector("a span"))).toBe(true);
    expect(isInteractiveClickTarget(root.querySelector("button"))).toBe(true);
    expect(isInteractiveClickTarget(root.querySelector("input"))).toBe(true);
    expect(isInteractiveClickTarget(root.querySelector('[role="button"]'))).toBe(true);
  });

  it("leaves the work item tree's list items and diagram nodes to the tree", () => {
    const root = render(
      [
        '<div class="powerwiki-workitem-tree">',
        '<ul role="tree"><li role="treeitem" data-powerwiki-tree-item="5" tabindex="0">',
        '<span class="powerwiki-tree-list-title">Power Wiki</span></li></ul>',
        '<button class="powerwiki-tree-view-toggle">Show diagram</button>',
        "</div>",
      ].join("")
    );
    expect(isInteractiveClickTarget(root.querySelector(".powerwiki-tree-list-title"))).toBe(true);
    expect(isInteractiveClickTarget(root.querySelector('[role="treeitem"]'))).toBe(true);
    expect(isInteractiveClickTarget(root.querySelector(".powerwiki-workitem-tree"))).toBe(true);
  });

  it("leaves rendered Mermaid diagrams to the diagram", () => {
    const root = render('<pre class="mermaid-rendered"><svg><g class="node"><text>Box</text></g></svg></pre>');
    expect(isInteractiveClickTarget(root.querySelector("text"))).toBe(true);
  });
});
