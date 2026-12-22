// The headings of a rendered page, for "On this page" (AB#1980).
//
// Read from the preview's DOM after it renders, so the slugs are exactly the
// ids markdown-it-anchor gave the headings - the same ones a heading permalink
// and an `&anchor=` deep link use.

export interface OutlineEntry {
  /** The heading's id: the slug a deep link names. */
  readonly slug: string;
  readonly text: string;
  /** 1 for h1 to 4 for h4. */
  readonly level: number;
}

/** "On this page" is offered from this many headings up. */
export const OUTLINE_MIN_HEADINGS = 2;

const OUTLINE_SELECTOR = "h1[id], h2[id], h3[id], h4[id]";

// Headings inside things PowerWiki draws, not the author's sections.
const EXCLUDED_ANCESTORS = ".powerwiki-query-table, .mermaid-rendered, .footnotes";

/** The page's headings, h1 to h4, in document order. */
export function collectPageOutline(container: ParentNode): OutlineEntry[] {
  const entries: OutlineEntry[] = [];
  for (const heading of Array.from(container.querySelectorAll<HTMLElement>(OUTLINE_SELECTOR))) {
    if (heading.closest(EXCLUDED_ANCESTORS)) {
      continue;
    }
    const text = headingText(heading);
    if (!heading.id || !text) {
      continue;
    }
    entries.push({ slug: heading.id, text, level: Number(heading.tagName.slice(1)) });
  }
  return entries;
}

/** True when two outlines list the same headings, so a re-render can keep the old one. */
export function sameOutline(a: readonly OutlineEntry[], b: readonly OutlineEntry[]): boolean {
  return (
    a.length === b.length &&
    a.every((entry, index) => entry.slug === b[index].slug && entry.text === b[index].text && entry.level === b[index].level)
  );
}

/** A heading's text without the `#` permalink PowerWiki puts in it. */
function headingText(heading: HTMLElement): string {
  const copy = heading.cloneNode(true) as HTMLElement;
  copy.querySelectorAll(".powerwiki-heading-anchor").forEach((anchor) => anchor.remove());
  return (copy.textContent ?? "").replace(/\s+/g, " ").trim();
}
