import { afterEach, describe, expect, it } from "vitest";

import { buildDrawnTree, MAX_TREE_CHILDREN, type WorkItemTreeData, type WorkItemTreeSpec } from "./workItemTree";
import { createExportTreeList, createTreeList, handleTreeListClick, handleTreeListKey, TREE_ITEM_ATTR } from "./workItemTreeList";

const SPEC: WorkItemTreeSpec = { rootId: 1, depth: 3, types: [], hideDone: false };

// 1 Epic ─┬─ 2 Feature ─── 4 Story
//         └─ 3 Feature (other project)
const DATA: WorkItemTreeData = {
  rootId: 1,
  project: "PowerWiki",
  links: [
    { parent: 1, child: 2 },
    { parent: 1, child: 3 },
    { parent: 2, child: 4 },
  ],
  items: [
    { id: 1, type: "Epic", title: "Power <b>Wiki</b>", state: "Active", category: "InProgress", color: "007ACC", typeColor: "ff7b00", project: "PowerWiki" },
    { id: 2, type: "Feature", title: "Trees", state: "New", category: "Proposed", typeColor: "773b93", project: "PowerWiki" },
    { id: 3, type: "Feature", title: "Elsewhere", state: "Removed", category: "Removed", color: "nonsense", project: "Other" },
    { id: 4, type: "User Story", title: "Story", state: "Closed", category: "Completed", color: "339933", project: "PowerWiki" },
  ],
};

let mounted: HTMLElement | undefined;
afterEach(() => {
  mounted?.remove();
  mounted = undefined;
});

function mount(data = DATA, spec = SPEC): HTMLUListElement {
  const list = createTreeList(buildDrawnTree(spec, data), data.project, "Work item tree: Epic 1");
  mounted = document.createElement("div");
  mounted.appendChild(list);
  document.body.appendChild(mounted);
  return list;
}

const itemOf = (list: HTMLElement, id: number) => list.querySelector<HTMLElement>(`[${TREE_ITEM_ATTR}="${id}"]`)!;

describe("createTreeList", () => {
  it("nests the work items as a WAI-ARIA tree with one tab stop", () => {
    const list = mount();
    expect(list.getAttribute("role")).toBe("tree");
    expect(list.getAttribute("aria-label")).toBe("Work item tree: Epic 1");

    const root = itemOf(list, 1);
    expect(root.getAttribute("role")).toBe("treeitem");
    expect(root.getAttribute("aria-level")).toBe("1");
    expect(root.getAttribute("aria-expanded")).toBe("true");
    expect(root.getAttribute("tabindex")).toBe("0");

    const story = itemOf(list, 4);
    expect(story.getAttribute("aria-level")).toBe("3");
    expect(story.hasAttribute("aria-expanded")).toBe(false);
    expect(story.getAttribute("tabindex")).toBe("-1");
    expect(story.parentElement?.getAttribute("role")).toBe("group");
    expect(story.parentElement?.closest("[role=treeitem]")).toBe(itemOf(list, 2));
    expect(itemOf(list, 3).getAttribute("aria-posinset")).toBe("2");
    expect(itemOf(list, 3).getAttribute("aria-setsize")).toBe("2");
    expect(list.querySelectorAll('[tabindex="0"]')).toHaveLength(1);
  });

  it("shows type, id, title as text and the state as a chip in the state colour", () => {
    const root = itemOf(mount(), 1);
    const row = root.querySelector(".powerwiki-tree-list-row")!;
    expect(row.querySelector(".powerwiki-tree-list-type")?.textContent).toBe("Epic");
    expect(row.querySelector<HTMLElement>(".powerwiki-tree-list-type")!.style.getPropertyValue("--pw-tree-type-color")).toBe("#ff7b00");
    expect(row.querySelector(".powerwiki-tree-list-id")?.textContent).toBe("#1");
    // Titles are text, never markup.
    expect(row.querySelector(".powerwiki-tree-list-title")?.textContent).toBe("Power <b>Wiki</b>");
    expect(row.querySelector("b")).toBeNull();
    const state = row.querySelector<HTMLElement>(".powerwiki-tree-list-state")!;
    expect(state.textContent).toBe("Active");
    expect(state.getAttribute("data-category")).toBe("InProgress");
    expect(state.style.getPropertyValue("--pw-tree-state-color")).toBe("#007acc");
  });

  it("falls back to the category colour, labels other projects, and leaves out an unknown type colour", () => {
    const list = mount();
    const other = itemOf(list, 3);
    expect(other.querySelector<HTMLElement>(".powerwiki-tree-list-state")!.style.getPropertyValue("--pw-tree-state-color")).toBe("#7a7a7a");
    expect(other.querySelector(".powerwiki-tree-list-project")?.textContent).toBe("Other");
    expect(other.querySelector<HTMLElement>(".powerwiki-tree-list-type")!.style.getPropertyValue("--pw-tree-type-color")).toBe("");
    expect(itemOf(list, 2).querySelector(".powerwiki-tree-list-project")).toBeNull();
  });

  it("lists the same capped items as the diagram, with '+N more'", () => {
    const children = Array.from({ length: MAX_TREE_CHILDREN + 3 }, (_, index) => index + 2);
    const data: WorkItemTreeData = {
      rootId: 1,
      links: children.map((child) => ({ parent: 1, child })),
      items: [{ id: 1, type: "Epic" }, ...children.map((id) => ({ id, type: "Issue", title: `Issue ${id}` }))],
    };
    const list = mount(data);
    expect(list.querySelectorAll(`[${TREE_ITEM_ATTR}]`)).toHaveLength(MAX_TREE_CHILDREN + 1);
    const more = list.querySelector<HTMLElement>(".powerwiki-tree-list-more")!;
    expect(more.textContent).toBe("+3 more");
    expect(more.getAttribute("role")).toBe("treeitem");
    expect(more.getAttribute("aria-disabled")).toBe("true");
    expect(more.hasAttribute(TREE_ITEM_ATTR)).toBe(false);
    expect(more.getAttribute("aria-setsize")).toBe(String(MAX_TREE_CHILDREN + 1));
  });
});

describe("list tree keyboard", () => {
  function press(key: string): boolean {
    return handleTreeListKey(key, document.activeElement);
  }

  it("moves with the arrow keys, Home and End, through visible items only", () => {
    const list = mount();
    itemOf(list, 1).focus();
    expect(press("ArrowDown")).toBe(true);
    expect(document.activeElement).toBe(itemOf(list, 2));
    expect(itemOf(list, 2).getAttribute("tabindex")).toBe("0");
    expect(itemOf(list, 1).getAttribute("tabindex")).toBe("-1");
    press("ArrowDown");
    expect(document.activeElement).toBe(itemOf(list, 4));
    press("End");
    expect(document.activeElement).toBe(itemOf(list, 3));
    press("ArrowUp");
    expect(document.activeElement).toBe(itemOf(list, 4));
    press("Home");
    expect(document.activeElement).toBe(itemOf(list, 1));
    // Up from the first item stays put.
    press("ArrowUp");
    expect(document.activeElement).toBe(itemOf(list, 1));
  });

  it("collapses with Left, moves to the parent with Left again, and expands then enters with Right", () => {
    const list = mount();
    const feature = itemOf(list, 2);
    feature.focus();
    press("ArrowLeft");
    expect(feature.getAttribute("aria-expanded")).toBe("false");
    expect(feature.querySelector<HTMLElement>("[role=group]")!.hidden).toBe(true);
    expect(document.activeElement).toBe(feature);
    // The collapsed story is skipped.
    press("ArrowDown");
    expect(document.activeElement).toBe(itemOf(list, 3));
    press("ArrowUp");
    press("ArrowRight");
    expect(feature.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(feature);
    press("ArrowRight");
    expect(document.activeElement).toBe(itemOf(list, 4));
    press("ArrowLeft");
    expect(document.activeElement).toBe(feature);
  });

  it("leaves Enter, Space and other keys to the caller", () => {
    const list = mount();
    itemOf(list, 1).focus();
    expect(press("Enter")).toBe(false);
    expect(press(" ")).toBe(false);
    expect(press("a")).toBe(false);
    expect(handleTreeListKey("ArrowDown", document.body)).toBe(false);
  });

  it("toggles a level from its arrow", () => {
    const list = mount();
    const twisty = itemOf(list, 2).querySelector(".powerwiki-tree-list-twisty")!;
    expect(handleTreeListClick(twisty)).toBe(true);
    expect(itemOf(list, 2).getAttribute("aria-expanded")).toBe("false");
    expect(handleTreeListClick(twisty)).toBe(true);
    expect(itemOf(list, 2).getAttribute("aria-expanded")).toBe("true");
    // A leaf's spacer and the rest of a row are not toggles.
    expect(handleTreeListClick(itemOf(list, 4).querySelector(".powerwiki-tree-list-twisty"))).toBe(false);
    expect(handleTreeListClick(itemOf(list, 2).querySelector(".powerwiki-tree-list-title"))).toBe(false);
  });
});

describe("createExportTreeList", () => {
  it("is a plain nested bullet list of type, id, title and state", () => {
    const list = createExportTreeList(buildDrawnTree(SPEC, DATA), DATA.project);
    expect(list.querySelector("[role], [tabindex], [style]")).toBeNull();
    const items = Array.from(list.querySelectorAll("li")).map((li) => li.firstChild?.textContent + (li.childNodes[1]?.textContent ?? ""));
    expect(items).toEqual([
      "Epic #1 Power <b>Wiki</b> (Active)",
      "Feature #2 Trees (New)",
      "User Story #4 Story (Closed)",
      "Feature #3 · Other Elsewhere (Removed)",
    ]);
    expect(list.querySelector("ul ul ul li")?.textContent).toBe("User Story #4 Story (Closed)");
  });
});
