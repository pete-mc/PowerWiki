// Three-way merge of a page's Markdown, for a save that lost a race.
//
// When a save is rejected because someone else saved the page first, there are
// three versions: the one the editor opened (base), the edit (ours) and what is
// stored now (theirs). Edits to different lines combine; edits to the same
// lines become a conflict block the user resolves by hand. This module is pure
// text in, text out, so it is pinned by fixtures (threeWayMerge.test.ts) and
// knows nothing about hosts, ETags or the editor.
//
// The line-level diff3 is node-diff3's. Two things are handled here because a
// line-based merge gets them wrong on its own:
//
// - Line endings. A page saved from Windows may be CRLF and the same page edited
//   in the browser LF; compared raw, every line differs and the whole page
//   conflicts. All three are merged as LF and the result written back with the
//   stored version's line ending, so the merge does not rewrite the file's EOLs.
// - The final newline. Split on "\n", "a\n" ends in an empty line and "a" does
//   not, so adding or dropping a trailing newline looks like an edit of the last
//   line and collides with a real edit there. It is merged as its own flag.

import { diff3Merge } from "node-diff3";

import { OURS_MARKER, SEPARATOR_MARKER, THEIRS_MARKER } from "./conflictMarkers";

export interface ThreeWayMergeResult {
  /** The merged page, with conflict blocks where both sides changed the same lines. */
  readonly text: string;
  /** How many conflict blocks `text` contains; zero for a clean merge. */
  readonly conflicts: number;
}

interface SplitText {
  readonly lines: string[];
  readonly trailingNewline: boolean;
}

function split(text: string): SplitText {
  const normalized = text.replace(/\r\n/g, "\n");
  if (normalized === "") {
    return { lines: [], trailingNewline: false };
  }
  const trailingNewline = normalized.endsWith("\n");
  const body = trailingNewline ? normalized.slice(0, -1) : normalized;
  return { lines: body.split("\n"), trailingNewline };
}

/** The line ending to write: the stored version's, else the edit's, else LF. */
function lineEnding(...candidates: string[]): "\n" | "\r\n" {
  for (const text of candidates) {
    const lf = (text.match(/\n/g) ?? []).length;
    if (lf > 0) {
      const crlf = (text.match(/\r\n/g) ?? []).length;
      return crlf * 2 > lf ? "\r\n" : "\n";
    }
  }
  return "\n";
}

/** A two-sided boolean merge: whichever side changed it wins; theirs on a tie. */
function mergeFlag(base: boolean, ours: boolean, theirs: boolean): boolean {
  return ours !== base ? ours : theirs;
}

/**
 * Merges `ours` and `theirs`, both edited from `base`.
 *
 * A clean merge has `conflicts === 0`. Otherwise every block both sides
 * changed is written as:
 *
 *     <<<<<<< Your changes
 *     ...ours...
 *     =======
 *     ...theirs...
 *     >>>>>>> Saved by someone else
 *
 * Identical changes on both sides are not a conflict.
 */
export function threeWayMerge(base: string, ours: string, theirs: string): ThreeWayMergeResult {
  const baseSplit = split(base);
  const oursSplit = split(ours);
  const theirsSplit = split(theirs);

  const regions = diff3Merge<string>(oursSplit.lines, baseSplit.lines, theirsSplit.lines, {
    excludeFalseConflicts: true,
  });

  const merged: string[] = [];
  let conflicts = 0;
  for (const region of regions) {
    if (region.ok) {
      merged.push(...region.ok);
    } else {
      conflicts += 1;
      merged.push(OURS_MARKER, ...region.conflict.a, SEPARATOR_MARKER, ...region.conflict.b, THEIRS_MARKER);
    }
  }

  // A conflict block is written as lines, so the page must end with a newline
  // after the closing marker even when neither side did.
  const lastIsMarker = merged.length > 0 && merged[merged.length - 1] === THEIRS_MARKER;
  const trailingNewline =
    lastIsMarker || mergeFlag(baseSplit.trailingNewline, oursSplit.trailingNewline, theirsSplit.trailingNewline);
  const eol = lineEnding(theirs, ours, base);
  const body = merged.join(eol);
  const text = merged.length === 0 ? "" : trailingNewline ? body + eol : body;

  return { text, conflicts };
}
