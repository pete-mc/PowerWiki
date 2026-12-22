// The list view of a `::: workitem-tree :::`: the same work items the diagram
// draws, as an indented outline that reads on a phone and to a screen reader.
//
// It follows the WAI-ARIA tree view pattern (https://www.w3.org/WAI/ARIA/apg/patterns/treeview/):
// one tab stop, arrow keys to move and to expand or collapse, Enter to open.
// A nested list of disclosure buttons would be simpler, but every work item
// would then be two tab stops (the button and the item) and a 150-item tree
// would be 300 presses of Tab to get past; the tree pattern keeps the whole
// outline one stop and is what Azure Boards' own backlog tree does.
//
// Plain DOM, no React: the preview paints it inside the placeholder like the
// diagram, and MarkdownPreview's delegated click and key handlers call in here.

import {
  normalizeColor,
  otherProjectName,
  QUERY_ROOT_ID,
  stateColor,
  toStateCategory,
  treeHeading,
  type DrawnTreeNode,
  type DrawnWorkItemTree,
} from "./workItemTree";

/** Set on each listed work item, and on each diagram node, once it opens the work item form. */
export const TREE_ITEM_ATTR = "data-powerwiki-tree-item";
export const TREE_ITEM_SELECTOR = `[${TREE_ITEM_ATTR}]`;
const TWISTY_ATTR = "data-powerwiki-tree-twisty";
const TREE_ITEM_ROLE = '[role="treeitem"]';

/**
 * The interactive outline: nested `role="tree"` / `group` lists with one
 * `treeitem` per work item, every level expanded.
 */
export function createTreeList(tree: DrawnWorkItemTree, project: string | undefined, label: string): HTMLUListElement {
  const list = document.createElement("ul");
  list.className = "powerwiki-tree-list";
  list.setAttribute("role", "tree");
  list.setAttribute("aria-label", label);
  if (tree.root) {
    list.appendChild(listItem(tree.root, project, 1, 1, 1));
  }
  // One tab stop: the root, until the reader moves.
  list.querySelector<HTMLElement>(TREE_ITEM_ROLE)?.setAttribute("tabindex", "0");
  return list;
}

function listItem(node: DrawnTreeNode, project: string | undefined, level: number, position: number, size: number): HTMLLIElement {
  const { item } = node;
  const li = document.createElement("li");
  li.className = "powerwiki-tree-list-item";
  li.setAttribute("role", "treeitem");
  li.setAttribute("aria-level", String(level));
  li.setAttribute("aria-posinset", String(position));
  li.setAttribute("aria-setsize", String(size));
  li.setAttribute("tabindex", "-1");
  li.setAttribute(TREE_ITEM_ATTR, String(item.id));

  const row = document.createElement("span");
  row.className = "powerwiki-tree-list-row";
  const hasChildren = node.children.length > 0 || node.more > 0;
  const twisty = document.createElement("span");
  twisty.className = "powerwiki-tree-list-twisty";
  twisty.setAttribute("aria-hidden", "true");
  if (hasChildren) {
    twisty.setAttribute(TWISTY_ATTR, "");
    li.setAttribute("aria-expanded", "true");
  }
  row.appendChild(twisty);

  const type = document.createElement("span");
  type.className = "powerwiki-tree-list-type";
  type.textContent = item.type || "Work item";
  const typeColor = normalizeColor(item.typeColor);
  if (typeColor) {
    type.style.setProperty("--pw-tree-type-color", `#${typeColor}`);
  }
  row.appendChild(type);

  // A query's box (QUERY_ROOT_ID) is not a work item: no id, and parseWorkItemId
  // rejects its 0, so it opens nothing.
  if (item.id !== QUERY_ROOT_ID) {
    const id = document.createElement("span");
    id.className = "powerwiki-tree-list-id";
    id.textContent = `#${item.id}`;
    row.appendChild(id);
  }
  const otherProject = otherProjectName(item, project);
  if (otherProject) {
    const projectName = document.createElement("span");
    projectName.className = "powerwiki-tree-list-project";
    projectName.textContent = otherProject;
    row.appendChild(projectName);
  }

  if (item.title) {
    const title = document.createElement("span");
    title.className = "powerwiki-tree-list-title";
    title.textContent = item.title;
    row.appendChild(title);
  }

  if (item.state) {
    const state = document.createElement("span");
    state.className = "powerwiki-tree-list-state";
    state.textContent = item.state;
    const category = toStateCategory(item.category);
    if (category) {
      state.setAttribute("data-category", category);
    }
    const color = stateColor(item);
    if (color) {
      state.style.setProperty("--pw-tree-state-color", `#${color}`);
    }
    row.appendChild(state);
  }
  li.appendChild(row);

  if (hasChildren) {
    const group = document.createElement("ul");
    group.setAttribute("role", "group");
    const count = node.children.length + (node.more > 0 ? 1 : 0);
    node.children.forEach((child, index) => group.appendChild(listItem(child, project, level + 1, index + 1, count)));
    if (node.more > 0) {
      group.appendChild(moreItem(node.more, level + 1, count));
    }
    li.appendChild(group);
  }
  return li;
}

/** "+N more": focusable so arrow keys reach it, but it opens nothing. */
function moreItem(more: number, level: number, size: number): HTMLLIElement {
  const li = document.createElement("li");
  li.className = "powerwiki-tree-list-item powerwiki-tree-list-more";
  li.setAttribute("role", "treeitem");
  li.setAttribute("aria-level", String(level));
  li.setAttribute("aria-posinset", String(size));
  li.setAttribute("aria-setsize", String(size));
  li.setAttribute("aria-disabled", "true");
  li.setAttribute("tabindex", "-1");
  const row = document.createElement("span");
  row.className = "powerwiki-tree-list-row";
  const twisty = document.createElement("span");
  twisty.className = "powerwiki-tree-list-twisty";
  twisty.setAttribute("aria-hidden", "true");
  row.appendChild(twisty);
  row.appendChild(document.createTextNode(`+${more} more`));
  li.appendChild(row);
  return li;
}

/**
 * The static outline the Word and PDF exports print: a plain nested bullet
 * list of type, id, title and state, with no tab stops or colours.
 */
export function createExportTreeList(tree: DrawnWorkItemTree, project: string | undefined): HTMLUListElement {
  const list = document.createElement("ul");
  list.className = "powerwiki-tree-export-list";
  if (tree.root) {
    list.appendChild(exportItem(tree.root, project));
  }
  return list;
}

function exportItem(node: DrawnTreeNode, project: string | undefined): HTMLLIElement {
  const li = document.createElement("li");
  const heading = document.createElement("strong");
  heading.textContent = treeHeading(node.item, project);
  li.appendChild(heading);
  const text = [node.item.title ? ` ${node.item.title}` : "", node.item.state ? ` (${node.item.state})` : ""].join("");
  if (text) {
    li.appendChild(document.createTextNode(text));
  }
  if (node.children.length > 0 || node.more > 0) {
    const group = document.createElement("ul");
    for (const child of node.children) {
      group.appendChild(exportItem(child, project));
    }
    if (node.more > 0) {
      const more = document.createElement("li");
      more.textContent = `+${node.more} more`;
      group.appendChild(more);
    }
    li.appendChild(group);
  }
  return li;
}

/** Expands or collapses a list item; does nothing for an item without children. */
export function setTreeItemExpanded(item: HTMLElement, expanded: boolean): void {
  if (!item.hasAttribute("aria-expanded")) {
    return;
  }
  item.setAttribute("aria-expanded", String(expanded));
  const group = groupOf(item);
  if (group) {
    group.hidden = !expanded;
  }
}

/**
 * A click on an item's expand/collapse arrow. Returns true when it handled
 * the click, so the caller does not also open the work item.
 */
export function handleTreeListClick(target: EventTarget | null): boolean {
  const twisty = target instanceof Element ? target.closest(`[${TWISTY_ATTR}]`) : null;
  const item = twisty?.closest<HTMLElement>(TREE_ITEM_ROLE);
  if (!item) {
    return false;
  }
  setTreeItemExpanded(item, item.getAttribute("aria-expanded") !== "true");
  focusItem(item);
  return true;
}

/**
 * Arrow keys, Home and End inside a list tree, per the WAI-ARIA tree view
 * pattern. Returns true when the key was handled. Enter and Space are left to
 * the caller, which opens the focused work item as it does for diagram nodes.
 */
export function handleTreeListKey(key: string, target: EventTarget | null): boolean {
  const item = target instanceof HTMLElement && target.matches(TREE_ITEM_ROLE) ? target : null;
  const tree = item?.closest<HTMLElement>('[role="tree"]');
  if (!item || !tree) {
    return false;
  }

  const visible = visibleItems(tree);
  const index = visible.indexOf(item);
  const expanded = item.getAttribute("aria-expanded");
  switch (key) {
    case "ArrowDown":
      focusItem(visible[index + 1]);
      return true;
    case "ArrowUp":
      focusItem(visible[index - 1]);
      return true;
    case "Home":
      focusItem(visible[0]);
      return true;
    case "End":
      focusItem(visible[visible.length - 1]);
      return true;
    case "ArrowRight":
      if (expanded === "false") {
        setTreeItemExpanded(item, true);
      } else if (expanded === "true") {
        focusItem(groupOf(item)?.querySelector<HTMLElement>(TREE_ITEM_ROLE) ?? undefined);
      }
      return true;
    case "ArrowLeft":
      if (expanded === "true") {
        setTreeItemExpanded(item, false);
      } else {
        focusItem(item.parentElement?.closest<HTMLElement>(TREE_ITEM_ROLE) ?? undefined);
      }
      return true;
    default:
      return false;
  }
}

function groupOf(item: HTMLElement): HTMLElement | undefined {
  return Array.from(item.children).find((child): child is HTMLElement => child.getAttribute("role") === "group");
}

/** Items not inside a collapsed group, in reading order. */
function visibleItems(tree: HTMLElement): HTMLElement[] {
  return Array.from(tree.querySelectorAll<HTMLElement>(TREE_ITEM_ROLE)).filter(
    (item) => !item.parentElement?.closest('[role="group"][hidden]')
  );
}

/** Moves the single tab stop to `item` and focuses it. */
function focusItem(item: HTMLElement | undefined): void {
  const tree = item?.closest('[role="tree"]');
  if (!item || !tree) {
    return;
  }
  for (const other of Array.from(tree.querySelectorAll<HTMLElement>(`${TREE_ITEM_ROLE}[tabindex="0"]`))) {
    other.setAttribute("tabindex", "-1");
  }
  item.setAttribute("tabindex", "0");
  item.focus();
}
