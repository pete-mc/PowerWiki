// The small "edit this section" button on each heading of the read view
// (AB#1982). The preview owns its DOM directly, so the buttons are added here
// after each render, like the code blocks' Copy buttons, and clicks are handled
// by the preview's one delegated click handler.
//
// A heading gets a button only if the caller listed its source line: the page's
// sections are worked out from the Markdown (see `pageSections.ts`), and a
// heading that looks like one on screen but is not a section - inside a list,
// or in front matter - is left alone. Only top-level blocks carry a source line.

import { SOURCE_LINE_ATTR } from "./sourceLinePlugin";

export const SECTION_EDIT_CLASS = "powerwiki-section-edit";
export const SECTION_EDIT_SELECTOR = `.${SECTION_EDIT_CLASS}`;
/** The 1-based source line of the heading a button edits. */
export const SECTION_EDIT_LINE_ATTR = "data-powerwiki-section-line";

const PENCIL_SVG =
  '<svg aria-hidden="true" focusable="false" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M10.5 2.5l3 3L6 13H3v-3z"/><path d="M9 4l3 3"/></svg>';

/**
 * Adds a button to each listed heading, and removes every button when `lines`
 * is undefined (the layout widened, or the page cannot be edited). Idempotent:
 * safe to run on every enrichment pass.
 */
export function syncSectionEditButtons(container: HTMLElement, lines: ReadonlySet<number> | undefined): void {
  const headings = Array.from(container.children).filter(
    (element): element is HTMLElement => /^H[1-6]$/.test(element.tagName) && element.hasAttribute(SOURCE_LINE_ATTR)
  );
  for (const heading of headings) {
    const line = Number(heading.getAttribute(SOURCE_LINE_ATTR));
    const existing = Array.from(heading.children).find((child) => child.classList.contains(SECTION_EDIT_CLASS));
    const wanted = Boolean(lines?.has(line));
    if (!wanted) {
      existing?.remove();
      continue;
    }
    if (existing) {
      continue;
    }
    const button = document.createElement("button");
    button.type = "button";
    button.className = SECTION_EDIT_CLASS;
    button.setAttribute(SECTION_EDIT_LINE_ATTR, String(line));
    button.setAttribute("aria-label", `Edit section: ${headingText(heading)}`);
    button.title = "Edit this section";
    button.innerHTML = PENCIL_SVG;
    heading.appendChild(button);
  }
}

/** The line a clicked section button edits, or undefined when the click was elsewhere. */
export function sectionEditLineFromEvent(target: EventTarget | null): number | undefined {
  const button = target instanceof Element ? target.closest<HTMLElement>(SECTION_EDIT_SELECTOR) : null;
  const line = Number(button?.getAttribute(SECTION_EDIT_LINE_ATTR));
  return Number.isInteger(line) && line > 0 ? line : undefined;
}

/** The heading's own words, without the permalink's `#` or a button's text. */
function headingText(heading: HTMLElement): string {
  const copy = heading.cloneNode(true) as HTMLElement;
  for (const extra of Array.from(copy.querySelectorAll(".powerwiki-heading-anchor, button"))) {
    extra.remove();
  }
  return (copy.textContent ?? "").trim();
}
