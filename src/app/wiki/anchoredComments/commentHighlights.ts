// Painting anchored passages with the CSS Custom Highlight API.
//
// `CSS.highlights` paints ranges without touching the DOM, which matters here:
// the preview is sanitized HTML, and wrapping passages in <mark> elements would
// mean re-sanitizing, fighting the renderer's own enhancements, and breaking
// text offsets. Where the API is missing (older browsers, jsdom) nothing is
// painted and the comments still work from the panel.
//
// The styles are the `::highlight(...)` rules in `src/app/styles.css`.

/** Passages with an open thread. */
export const COMMENT_HIGHLIGHT = "pw-comment";
/** The passage of the thread selected in the panel. */
export const ACTIVE_COMMENT_HIGHLIGHT = "pw-comment-active";
/** The selection being commented on while the comment box has focus. */
export const DRAFT_COMMENT_HIGHLIGHT = "pw-comment-draft";

interface HighlightRegistryLike {
  set(name: string, highlight: unknown): unknown;
  delete(name: string): unknown;
}

type HighlightConstructor = new (...ranges: Range[]) => unknown;

function registry(): { highlights: HighlightRegistryLike; Highlight: HighlightConstructor } | undefined {
  const css = (globalThis as { CSS?: { highlights?: HighlightRegistryLike } }).CSS;
  const Highlight = (globalThis as { Highlight?: HighlightConstructor }).Highlight;
  if (!css?.highlights || typeof Highlight !== "function") {
    return undefined;
  }
  return { highlights: css.highlights, Highlight };
}

/** Whether passages can be painted in this browser. */
export function supportsCommentHighlights(): boolean {
  return registry() !== undefined;
}

/** Paints `ranges` under `name`, replacing what it painted before; no ranges clears it. */
export function paintHighlight(name: string, ranges: readonly Range[]): void {
  const api = registry();
  if (!api) {
    return;
  }
  if (ranges.length === 0) {
    api.highlights.delete(name);
    return;
  }
  api.highlights.set(name, new api.Highlight(...ranges));
}

export function clearCommentHighlights(): void {
  for (const name of [COMMENT_HIGHLIGHT, ACTIVE_COMMENT_HIGHLIGHT, DRAFT_COMMENT_HIGHLIGHT]) {
    paintHighlight(name, []);
  }
}
