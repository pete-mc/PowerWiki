// The compact, read-only view of a suggestion's change shown in the comments
// drawer: its hunks as a unified diff, with word-level highlights inside each
// changed line pair.
//
// Pure data in, data out - the card renders the result as React elements, so
// nothing from a comment ever reaches innerHTML. Pinned by
// `compactDiff.test.ts`.

import { diffWordsWithSpace, type StructuredPatch } from "diff";

export type CompactDiffLineKind = "added" | "context" | "removed";

/** A run of a line's text, `changed` when it differs from the paired line. */
export interface CompactDiffSegment {
  readonly text: string;
  readonly changed: boolean;
}

export interface CompactDiffLine {
  readonly kind: CompactDiffLineKind;
  readonly segments: readonly CompactDiffSegment[];
}

export interface CompactDiffHunk {
  readonly lines: readonly CompactDiffLine[];
}

/**
 * Beyond this many characters in a line pair the word diff is skipped and the
 * lines are shown whole: jsdiff's word diff is quadratic in the worst case, and
 * a highlight that dense would not help anyone read it.
 */
export const MAX_WORD_DIFF_CHARS = 4000;

/** The patch's hunks, each line classified and changed pairs word-diffed. */
export function compactDiffHunks(patch: StructuredPatch): CompactDiffHunk[] {
  return patch.hunks.map((hunk) => ({ lines: classifyHunk(hunk.lines) }));
}

function classifyHunk(rawLines: readonly string[]): CompactDiffLine[] {
  const lines: CompactDiffLine[] = [];
  let removed: string[] = [];
  let added: string[] = [];

  const flush = () => {
    const pairs = Math.min(removed.length, added.length);
    const removedLines: CompactDiffLine[] = [];
    const addedLines: CompactDiffLine[] = [];
    removed.forEach((text, index) => {
      removedLines.push({
        kind: "removed",
        segments: index < pairs ? wordSegments(text, added[index]).before : whole(text),
      });
    });
    added.forEach((text, index) => {
      addedLines.push({
        kind: "added",
        segments: index < pairs ? wordSegments(removed[index], text).after : whole(text),
      });
    });
    // Unified-diff order: the old lines of a change, then the new ones.
    lines.push(...removedLines, ...addedLines);
    removed = [];
    added = [];
  };

  for (const raw of rawLines) {
    const marker = raw[0];
    const text = raw.slice(1);
    if (marker === "-") {
      // A removal after an addition starts a new change.
      if (added.length > 0) {
        flush();
      }
      removed.push(text);
    } else if (marker === "+") {
      added.push(text);
    } else if (marker === "\\") {
      // "\ No newline at end of file": metadata, not text.
      continue;
    } else {
      flush();
      lines.push({ kind: "context", segments: whole(text) });
    }
  }
  flush();
  return lines;
}

function whole(text: string): CompactDiffSegment[] {
  return [{ changed: false, text }];
}

/**
 * The two sides of a changed line pair, split into runs that are shared and
 * runs that differ. A pair with nothing in common is left whole: a fully
 * highlighted line says no more than the line tint does.
 */
export function wordSegments(
  before: string,
  after: string
): { readonly before: CompactDiffSegment[]; readonly after: CompactDiffSegment[] } {
  if (before.length + after.length > MAX_WORD_DIFF_CHARS) {
    return { after: whole(after), before: whole(before) };
  }
  const changes = diffWordsWithSpace(before, after);
  if (!changes.some((change) => !change.added && !change.removed && change.value.trim().length > 0)) {
    return { after: whole(after), before: whole(before) };
  }
  const beforeSegments: CompactDiffSegment[] = [];
  const afterSegments: CompactDiffSegment[] = [];
  for (const change of changes) {
    if (change.added) {
      push(afterSegments, change.value, true);
    } else if (change.removed) {
      push(beforeSegments, change.value, true);
    } else {
      push(beforeSegments, change.value, false);
      push(afterSegments, change.value, false);
    }
  }
  return { after: afterSegments, before: beforeSegments };
}

/** Appends a run, merging it into the previous one when both are the same kind. */
function push(segments: CompactDiffSegment[], text: string, changed: boolean) {
  if (!text) {
    return;
  }
  const last = segments.at(-1);
  if (last && last.changed === changed) {
    segments[segments.length - 1] = { changed, text: last.text + text };
  } else {
    segments.push({ changed, text });
  }
}
