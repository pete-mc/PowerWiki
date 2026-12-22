// Which clicks in the page view may open a comment thread.
//
// A click on a commented passage opens its thread, but the preview also holds
// widgets with their own click: links, buttons, form controls, the work item
// tree's nodes and list items, and Mermaid diagrams (zoom, pan, clickable
// nodes). Those clicks belong to the widget, even where its text happens to lie
// inside a commented passage, and must never open the comments panel.

/** Elements whose clicks are theirs, not a click on the passage around them. */
const INTERACTIVE_TARGETS = [
  "a",
  "button",
  "input",
  "select",
  "textarea",
  "label",
  "summary",
  '[role="button"]',
  '[role="link"]',
  '[role="treeitem"]',
  '[contenteditable="true"]',
  "[data-powerwiki-tree-item]",
  ".powerwiki-workitem-tree",
  "pre.mermaid-rendered",
  // The layer's own controls.
  ".powerwiki-anchored-compose",
  ".powerwiki-anchored-offer",
  ".powerwiki-anchored-suggest",
].join(", ");

/** True when a click on `target` belongs to a widget rather than to the text. */
export function isInteractiveClickTarget(target: EventTarget | null): boolean {
  if (!target || typeof (target as Element).closest !== "function") {
    // A text node or nothing at all: plain text, so a passage click.
    return false;
  }
  return (target as Element).closest(INTERACTIVE_TARGETS) !== null;
}
