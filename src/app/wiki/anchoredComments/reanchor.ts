// Finding an anchored comment's passage again in the page as it is now.
//
// Pure: it works on the page's rendered text (whitespace collapsed, see
// `previewTextModel.ts`) and never touches the DOM, so every rule here is
// pinned by fixtures in `reanchor.test.ts`. In order:
//
//   1. the exact quote with its prefix and suffix around it;
//   2. the exact quote when it occurs once - or, when it occurs several times,
//      the occurrence whose surroundings and heading section fit best;
//   3. an approximate match within the same heading section (bounded edit
//      distance), for a passage that was lightly edited;
//   4. otherwise the comment is *detached*: it is listed, but not highlighted.
//
// A whole-block anchor (a table, code block or diagram) is matched by block
// instead: the same source line or the same leading text, in the same section.

import type { CommentAnchor } from "../../../wiki/commentAnchor";

export interface PageHeading {
  readonly slug: string;
  /** Offset in the page text where the heading starts. */
  readonly start: number;
}

export interface PageBlock {
  /** 1-based source line the block starts on. */
  readonly line: number;
  /** Offsets of the block's text in the page text (end exclusive). */
  readonly start: number;
  readonly end: number;
  /** Whether a selection inside it anchors to the whole block. */
  readonly whole: boolean;
}

/** The rendered page, as text, with where its headings and blocks are. */
export interface PageTextModel {
  readonly text: string;
  /** In document order. */
  readonly headings: readonly PageHeading[];
  /** Top-level blocks, in document order. */
  readonly blocks: readonly PageBlock[];
}

export type AnchorResolution =
  | {
      readonly status: "anchored";
      readonly start: number;
      readonly end: number;
      readonly method: "context" | "unique" | "best" | "fuzzy" | "block";
      /** Set when the anchor is a whole block. */
      readonly block?: number;
    }
  | { readonly status: "detached" };

const DETACHED: AnchorResolution = { status: "detached" };
/** Edit-distance budget, as a share of the quote's length. */
const FUZZY_RATIO = 0.25;
/** Longest stretch of text searched approximately. */
const MAX_FUZZY_REGION = 20_000;
/** Longest quote compared in full; longer ones are matched by their two ends. */
const MAX_FUZZY_PATTERN = 256;
const FUZZY_END_LENGTH = 96;

export function resolveAnchor(anchor: CommentAnchor, page: PageTextModel): AnchorResolution {
  if (anchor.block !== undefined) {
    return resolveBlock(anchor, page);
  }
  const exact = anchor.exact;
  if (!exact) {
    return DETACHED;
  }

  const section = headingSection(anchor.heading, page);
  const occurrences = findAll(page.text, exact);

  if (occurrences.length > 0) {
    const prefix = anchor.prefix ?? "";
    const suffix = anchor.suffix ?? "";
    const withContext = occurrences.filter(
      (start) =>
        (!prefix || page.text.slice(Math.max(0, start - prefix.length), start) === prefix) &&
        (!suffix || page.text.slice(start + exact.length, start + exact.length + suffix.length) === suffix)
    );
    if ((prefix || suffix) && withContext.length > 0) {
      const start = preferInSection(withContext, section);
      return { status: "anchored", start, end: start + exact.length, method: "context" };
    }
    if (occurrences.length === 1) {
      return { status: "anchored", start: occurrences[0], end: occurrences[0] + exact.length, method: "unique" };
    }

    let best = occurrences[0];
    let bestScore = -1;
    for (const start of occurrences) {
      const score = contextScore(page.text, start, exact.length, prefix, suffix) +
        (section && start >= section.start && start < section.end ? MAX_FUZZY_PATTERN : 0);
      if (score > bestScore) {
        best = start;
        bestScore = score;
      }
    }
    return { status: "anchored", start: best, end: best + exact.length, method: "best" };
  }

  // The quote is no longer there verbatim. Look for something close to it, but
  // only near where it was: across a whole page a short quote fuzzy-matches
  // almost anything.
  if (!section) {
    return DETACHED;
  }
  const region = page.text.slice(section.start, Math.min(section.end, section.start + MAX_FUZZY_REGION));
  const match = fuzzyFind(region, exact);
  if (!match) {
    return DETACHED;
  }
  return { status: "anchored", start: section.start + match.start, end: section.start + match.end, method: "fuzzy" };
}

/**
 * The stretch of text under the anchor's heading, up to the next heading. With
 * no heading recorded it is the text before the first heading; a heading that
 * no longer exists has no section.
 */
export function headingSection(
  slug: string | undefined,
  page: PageTextModel
): { start: number; end: number } | undefined {
  const { headings, text } = page;
  if (!slug) {
    return { start: 0, end: headings[0]?.start ?? text.length };
  }
  const index = headings.findIndex((heading) => heading.slug === slug);
  if (index < 0) {
    return undefined;
  }
  return { start: headings[index].start, end: headings[index + 1]?.start ?? text.length };
}

/** The slug of the nearest heading at or before `offset`, if any. */
export function headingAt(offset: number, page: PageTextModel): string | undefined {
  let slug: string | undefined;
  for (const heading of page.headings) {
    if (heading.start > offset) {
      break;
    }
    slug = heading.slug;
  }
  return slug;
}

function resolveBlock(anchor: CommentAnchor, page: PageTextModel): AnchorResolution {
  const section = headingSection(anchor.heading, page);
  const inSection = (block: PageBlock) => !section || (block.start >= section.start && block.start <= section.end);
  const candidates = page.blocks.filter((block) => block.whole);
  const lead = anchor.exact;
  const startsWithLead = (block: PageBlock) =>
    lead.length > 0 && page.text.slice(block.start, block.end).startsWith(lead);

  const anchored = (block: PageBlock): AnchorResolution => ({
    status: "anchored",
    start: block.start,
    end: block.end,
    method: "block",
    block: block.line,
  });

  const sameLine = candidates.find((block) => block.line === anchor.block);
  if (sameLine && (startsWithLead(sameLine) || (!lead && section && inSection(sameLine)))) {
    return anchored(sameLine);
  }
  const sameText = candidates.filter(startsWithLead);
  if (sameText.length > 0) {
    return anchored(sameText.find(inSection) ?? sameText[0]);
  }
  // Text changed (a table edited, a diagram redrawn): the block on the same
  // line, under the same heading, is still the best guess.
  if (sameLine && section && inSection(sameLine)) {
    return anchored(sameLine);
  }
  return DETACHED;
}

function findAll(text: string, needle: string): number[] {
  const found: number[] = [];
  let index = text.indexOf(needle);
  while (index >= 0) {
    found.push(index);
    index = text.indexOf(needle, index + 1);
  }
  return found;
}

function preferInSection(starts: readonly number[], section: { start: number; end: number } | undefined): number {
  return (section && starts.find((start) => start >= section.start && start < section.end)) ?? starts[0];
}

/** How many characters of prefix and suffix agree, counting outwards from the quote. */
function contextScore(text: string, start: number, length: number, prefix: string, suffix: string): number {
  let score = 0;
  for (let i = 1; i <= prefix.length && start - i >= 0; i += 1) {
    if (text[start - i] !== prefix[prefix.length - i]) break;
    score += 1;
  }
  const after = start + length;
  for (let i = 0; i < suffix.length && after + i < text.length; i += 1) {
    if (text[after + i] !== suffix[i]) break;
    score += 1;
  }
  return score;
}

/**
 * The best approximate occurrence of `pattern` in `text` within the edit
 * budget, or undefined. A long pattern is located by its two ends.
 */
export function fuzzyFind(text: string, pattern: string): { start: number; end: number } | undefined {
  if (pattern.length <= MAX_FUZZY_PATTERN) {
    return approximateSubstring(text, pattern);
  }
  const head = approximateSubstring(text, pattern.slice(0, FUZZY_END_LENGTH));
  if (!head) {
    return undefined;
  }
  const tailPattern = pattern.slice(-FUZZY_END_LENGTH);
  const searchFrom = head.end;
  const tail = approximateSubstring(text.slice(searchFrom), tailPattern);
  if (!tail) {
    return undefined;
  }
  const end = searchFrom + tail.end;
  const span = end - head.start;
  if (span < pattern.length * 0.5 || span > pattern.length * 1.5) {
    return undefined;
  }
  return { start: head.start, end };
}

/**
 * Sellers' algorithm: the substring of `text` with the smallest edit distance
 * to `pattern`, if that distance is within budget. Two passes: forwards to
 * find where the best match ends, backwards from there to find where it starts.
 */
function approximateSubstring(text: string, pattern: string): { start: number; end: number } | undefined {
  const budget = Math.max(1, Math.floor(pattern.length * FUZZY_RATIO));
  const forward = bestEnd(text, pattern);
  if (!forward || forward.distance > budget) {
    return undefined;
  }
  const end = forward.end;
  const windowStart = Math.max(0, end - pattern.length - budget);
  const reversedText = reverse(text.slice(windowStart, end));
  const backward = bestEnd(reversedText, reverse(pattern));
  if (!backward) {
    return undefined;
  }
  const start = end - backward.end;
  return start < end ? { start, end } : undefined;
}

function bestEnd(text: string, pattern: string): { end: number; distance: number } | undefined {
  const m = pattern.length;
  if (m === 0 || text.length === 0) {
    return undefined;
  }
  let column = new Array<number>(m + 1);
  let next = new Array<number>(m + 1);
  for (let i = 0; i <= m; i += 1) column[i] = i;

  let best: { end: number; distance: number } | undefined;
  for (let j = 1; j <= text.length; j += 1) {
    next[0] = 0;
    const char = text[j - 1];
    for (let i = 1; i <= m; i += 1) {
      const cost = pattern[i - 1] === char ? 0 : 1;
      next[i] = Math.min(column[i - 1] + cost, column[i] + 1, next[i - 1] + 1);
    }
    if (!best || next[m] < best.distance) {
      best = { end: j, distance: next[m] };
    }
    [column, next] = [next, column];
  }
  return best;
}

function reverse(value: string): string {
  // By UTF-16 unit, like every offset here; both sides reverse the same way.
  return value.split("").reverse().join("");
}
