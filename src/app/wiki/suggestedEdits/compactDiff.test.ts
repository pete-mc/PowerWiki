import { describe, expect, it } from "vitest";

import { createSuggestionDiff, parseSuggestionDiff } from "../../../wiki/suggestedEdit";
import { MAX_WORD_DIFF_CHARS, compactDiffHunks, wordSegments } from "./compactDiff";

function hunksFor(before: string, after: string) {
  const patch = parseSuggestionDiff(createSuggestionDiff(before, after));
  if (!patch) {
    throw new Error("no change");
  }
  return compactDiffHunks(patch);
}

function plain(line: { segments: readonly { text: string }[] }): string {
  return line.segments.map((segment) => segment.text).join("");
}

describe("compactDiffHunks", () => {
  it("keeps only the hunks, each with its two lines of context", () => {
    const lines = Array.from({ length: 30 }, (_, index) => `line ${index + 1}`);
    const changed = [...lines];
    changed[4] = "line five";
    changed[24] = "line twenty-five";

    const hunks = hunksFor(lines.join("\n"), changed.join("\n"));

    expect(hunks).toHaveLength(2);
    expect(hunks[0].lines.map((line) => line.kind)).toEqual([
      "context",
      "context",
      "removed",
      "added",
      "context",
      "context",
    ]);
    expect(hunks[0].lines.map(plain)).toEqual(["line 3", "line 4", "line 5", "line five", "line 6", "line 7"]);
    expect(hunks[1].lines.map(plain)).toContain("line twenty-five");
  });

  it("highlights only the words that changed within a line pair", () => {
    const [hunk] = hunksFor("Install with npm install powerwiki today", "Install with npm install --save-dev powerwiki today");
    const added = hunk.lines.find((line) => line.kind === "added")!;
    const removed = hunk.lines.find((line) => line.kind === "removed")!;

    expect(added.segments.filter((segment) => segment.changed).map((segment) => segment.text.trim())).toEqual(["--save-dev"]);
    expect(removed.segments.every((segment) => !segment.changed)).toBe(true);
    expect(plain(added)).toBe("Install with npm install --save-dev powerwiki today");
  });

  it("pairs removed and added lines in order, and leaves the unpaired ones whole", () => {
    const [hunk] = hunksFor("a one\nb two\n", "a uno\nb two, too\nc three\n");
    const kinds = hunk.lines.map((line) => line.kind);

    expect(kinds).toEqual(["removed", "removed", "added", "added", "added"]);
    const lastAdded = hunk.lines.at(-1)!;
    expect(plain(lastAdded)).toBe("c three");
    expect(lastAdded.segments).toEqual([{ changed: false, text: "c three" }]);
  });

  it("keeps markup as text, untouched", () => {
    const [hunk] = hunksFor("<b>bold</b> & co\n", '<script>alert("x")</script> & co\n');
    const added = hunk.lines.find((line) => line.kind === "added")!;

    expect(plain(added)).toBe('<script>alert("x")</script> & co');
  });

  it("drops the no-newline marker", () => {
    const hunks = hunksFor("one\ntwo", "one\nthree");
    for (const line of hunks.flatMap((hunk) => hunk.lines)) {
      expect(plain(line)).not.toContain("No newline");
    }
  });
});

describe("wordSegments", () => {
  it("leaves a pair with nothing in common whole", () => {
    const result = wordSegments("alpha beta", "gamma delta");

    expect(result.before).toEqual([{ changed: false, text: "alpha beta" }]);
    expect(result.after).toEqual([{ changed: false, text: "gamma delta" }]);
  });

  it("does not word-diff very long lines, and keeps all their text", () => {
    const long = "word ".repeat(MAX_WORD_DIFF_CHARS);
    const result = wordSegments(long, `${long}more`);

    expect(result.after).toEqual([{ changed: false, text: `${long}more` }]);
  });

  it("finds a small change in a long line", () => {
    const long = "a fairly long line of prose ".repeat(20);
    const result = wordSegments(`${long}end`, `${long}finish`);

    expect(result.after.filter((segment) => segment.changed).map((segment) => segment.text)).toEqual(["finish"]);
    expect(result.after.map((segment) => segment.text).join("")).toBe(`${long}finish`);
  });
});
