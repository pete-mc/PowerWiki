// The rendered page as text, and the way back from that text to the DOM.
//
// Anchored comments are matched against what the reader sees, not against the
// Markdown source: a selection is made in the rendered preview, so the quote is
// rendered text. This walks the preview once, collapses whitespace the way a
// reader perceives it, and remembers which text node and offset every character
// came from, so a matched stretch can become a DOM `Range` for the CSS Custom
// Highlight API without the (sanitized) preview DOM being touched.

import { MAX_CONTEXT, MAX_EXACT, type CommentAnchor } from "../../../wiki/commentAnchor";
import { SOURCE_LINE_ATTR } from "../../../rendering/sourceLinePlugin";
import { headingAt, type PageBlock, type PageHeading, type PageTextModel } from "./reanchor";

interface TextSegment {
  readonly node: Text;
  /** Index in the page text of the segment's first character. */
  readonly start: number;
  /** For each page-text character from this node, its offset within the node. */
  readonly offsets: readonly number[];
}

export interface PreviewTextIndex extends PageTextModel {
  readonly segments: readonly TextSegment[];
  readonly blockElements: ReadonlyMap<number, Element>;
}

/** What a selection becomes: an anchor, and the stretch of page text it covers. */
export interface SelectionAnchor {
  readonly anchor: CommentAnchor;
  readonly start: number;
  readonly end: number;
  /** "Diagram" or "Table" for a whole-block anchor. */
  readonly label?: string;
}

// Subtrees that are not part of the reading text: diagram drawings, controls
// PowerWiki adds, and the `#` heading permalink.
const SKIPPED_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "BUTTON", "TEXTAREA", "SELECT", "svg", "SVG"]);
const SKIPPED_SELECTOR = ".powerwiki-heading-anchor, .powerwiki-mermaid-tools, [aria-hidden='true']";
const HEADING = /^H[1-6]$/;

export function buildPreviewTextIndex(root: Element): PreviewTextIndex {
  let text = "";
  let lastWasSpace = true;
  const segments: TextSegment[] = [];
  const headings: PageHeading[] = [];
  const blocks: PageBlock[] = [];
  const blockElements = new Map<number, Element>();

  const visit = (node: Node, insideBlock: boolean) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const value = (node as Text).data;
      const offsets: number[] = [];
      const start = text.length;
      let chunk = "";
      for (let i = 0; i < value.length; i += 1) {
        const char = value[i];
        if (/\s/.test(char)) {
          if (lastWasSpace) continue;
          chunk += " ";
          lastWasSpace = true;
        } else {
          chunk += char;
          lastWasSpace = false;
        }
        offsets.push(i);
      }
      if (offsets.length > 0) {
        text += chunk;
        segments.push({ node: node as Text, start, offsets });
      }
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) {
      return;
    }
    const element = node as Element;
    if (SKIPPED_TAGS.has(element.tagName) || element.matches(SKIPPED_SELECTOR)) {
      return;
    }
    if (HEADING.test(element.tagName) && element.id) {
      headings.push({ slug: element.id, start: text.length });
    }
    const line = insideBlock ? undefined : Number(element.getAttribute(SOURCE_LINE_ATTR) ?? NaN);
    const isBlock = line !== undefined && Number.isInteger(line) && line > 0;
    const blockStart = text.length;
    for (const child of Array.from(element.childNodes)) {
      visit(child, insideBlock || isBlock);
    }
    if (isBlock) {
      blocks.push({ line: line!, start: blockStart, end: text.length, whole: isWholeBlock(element) });
      blockElements.set(line!, element);
    }
  };

  for (const child of Array.from(root.childNodes)) {
    visit(child, false);
  }
  return { text, headings, blocks, segments, blockElements };
}

/** A DOM range over page-text offsets [start, end), or undefined if they map to nothing. */
export function rangeForOffsets(index: PreviewTextIndex, start: number, end: number): Range | undefined {
  if (end <= start) {
    return undefined;
  }
  const first = segmentAt(index, start);
  const last = segmentAt(index, end - 1);
  if (!first || !last) {
    return undefined;
  }
  const range = document.createRange();
  range.setStart(first.node, first.offsets[start - first.start]);
  range.setEnd(last.node, last.offsets[end - 1 - last.start] + 1);
  return range;
}

/** A DOM range over a whole block, for a block anchor whose block has no text (a diagram). */
export function rangeForBlock(index: PreviewTextIndex, line: number): Range | undefined {
  const element = index.blockElements.get(line);
  if (!element) {
    return undefined;
  }
  const range = document.createRange();
  range.selectNodeContents(element);
  return range;
}

/** The page-text offset of a DOM point (as from caretPositionFromPoint), if it is in the text. */
export function offsetForPoint(index: PreviewTextIndex, node: Node, offset: number): number | undefined {
  const segment = index.segments.find((candidate) => candidate.node === node);
  if (!segment) {
    return undefined;
  }
  const within = segment.offsets.findIndex((value) => value >= offset);
  return segment.start + (within < 0 ? segment.offsets.length : within);
}

/** The block element (if any) holding a DOM node, keyed by its source line. */
function wholeBlockOf(index: PreviewTextIndex, node: Node): { line: number; element: Element } | undefined {
  for (const [line, element] of index.blockElements) {
    if (element.contains(node)) {
      const block = index.blocks.find((candidate) => candidate.line === line);
      return block?.whole ? { line, element } : undefined;
    }
  }
  return undefined;
}

/**
 * Turns a selection in the preview into an anchor, or undefined when it holds
 * no page text. A selection that starts inside a table or diagram anchors to
 * that whole block.
 */
export function anchorFromRange(index: PreviewTextIndex, range: Range, commit?: string): SelectionAnchor | undefined {
  const block = wholeBlockOf(index, range.startContainer);
  if (block) {
    const pageBlock = index.blocks.find((candidate) => candidate.line === block.line)!;
    const exact = index.text.slice(pageBlock.start, pageBlock.end).trim().slice(0, 120);
    return {
      anchor: {
        v: 1,
        exact,
        heading: headingAt(pageBlock.start, index),
        commit,
        block: block.line,
      },
      start: pageBlock.start,
      end: pageBlock.end,
      label: block.element.tagName === "TABLE" || block.element.querySelector("table") ? "Table" : "Diagram",
    };
  }

  let start: number | undefined;
  let end: number | undefined;
  for (const segment of index.segments) {
    if (!range.intersectsNode(segment.node)) {
      continue;
    }
    const segmentEnd = segment.start + segment.offsets.length;
    const from = segment.node === range.startContainer
      ? offsetForPoint(index, segment.node, range.startOffset) ?? segment.start
      : segment.start;
    const to = segment.node === range.endContainer
      ? offsetForPoint(index, segment.node, range.endOffset) ?? segmentEnd
      : segmentEnd;
    if (to <= from) {
      continue;
    }
    start ??= from;
    end = to;
  }
  if (start === undefined || end === undefined) {
    return undefined;
  }
  while (start < end && index.text[start] === " ") start += 1;
  while (end > start && index.text[end - 1] === " ") end -= 1;
  if (end <= start) {
    return undefined;
  }
  end = Math.min(end, start + MAX_EXACT);

  return {
    anchor: {
      v: 1,
      exact: index.text.slice(start, end),
      prefix: index.text.slice(Math.max(0, start - MAX_CONTEXT), start) || undefined,
      suffix: index.text.slice(end, end + MAX_CONTEXT) || undefined,
      heading: headingAt(start, index),
      commit,
    },
    start,
    end,
  };
}

function segmentAt(index: PreviewTextIndex, offset: number): TextSegment | undefined {
  const { segments } = index;
  let low = 0;
  let high = segments.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const segment = segments[mid];
    if (offset < segment.start) {
      high = mid - 1;
    } else if (offset >= segment.start + segment.offsets.length) {
      low = mid + 1;
    } else {
      return segment;
    }
  }
  return undefined;
}

function isWholeBlock(element: Element): boolean {
  return (
    element.tagName === "TABLE" ||
    element.classList.contains("mermaid") ||
    element.classList.contains("mermaid-rendered") ||
    element.querySelector(":scope > table, pre.mermaid, .mermaid-rendered") !== null
  );
}
