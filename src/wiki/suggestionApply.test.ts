import { describe, expect, it, vi } from "vitest";

import { OURS_MARKER, THEIRS_MARKER } from "./conflictMarkers";
import { composeSuggestionText, parseSuggestion, type ParsedSuggestion } from "./suggestedEdit";
import { SuggestionApplyError, planSuggestionApply, resolveSuggestionTexts } from "./suggestionApply";

const BASE = ["# Guide", "", "Alpha line.", "", "Beta line.", "", "Gamma line.", "", "Delta line.", ""].join("\n");
const PROPOSED = BASE.replace("Beta line.", "Beta line, improved.");

function suggestion(options: { stored?: boolean; base?: string; proposed?: string; version?: string } = {}): ParsedSuggestion {
  const base = options.base ?? BASE;
  const proposed = options.proposed ?? PROPOSED;
  const text = composeSuggestionText({ summary: "Improve beta", base, baseVersion: options.version, proposed });
  const parsed = parseSuggestion(text)!;
  if (options.stored === false) {
    return { ...parsed, meta: { v: 1, ...(options.version ? { base: options.version } : {}) } };
  }
  return parsed;
}

describe("reconstructing the base of a suggestion", () => {
  it("reverses the diff onto the stored proposal", async () => {
    const texts = await resolveSuggestionTexts(suggestion(), "anything");
    expect(texts).toEqual({ base: BASE, proposed: PROPOSED, source: "stored" });
  });

  it("refuses a stored proposal the diff does not match", async () => {
    const parsed = suggestion();
    const tampered = { ...parsed, meta: { ...parsed.meta, proposed: "something else entirely\n" } };
    await expect(resolveSuggestionTexts(tampered, BASE)).rejects.toBeInstanceOf(SuggestionApplyError);
  });

  it("loads the base from history when no proposal is stored", async () => {
    const load = vi.fn(async () => BASE.replace(/\n/g, "\r\n"));
    const texts = await resolveSuggestionTexts(suggestion({ stored: false, version: "c0ffee" }), "unrelated", load);
    expect(load).toHaveBeenCalledWith("c0ffee");
    expect(texts).toEqual({ base: BASE, proposed: PROPOSED, source: "history" });
  });

  it("does not trust a loaded base the diff does not apply to, and falls back to the current page", async () => {
    const current = `Intro added later.\n\n${BASE}`;
    const texts = await resolveSuggestionTexts(
      suggestion({ stored: false, version: "c0ffee" }),
      current,
      async () => "a different page\n"
    );
    expect(texts.source).toBe("current");
    expect(texts.proposed).toBe(`Intro added later.\n\n${PROPOSED}`);
  });

  it("falls back to the current page when history fails", async () => {
    const texts = await resolveSuggestionTexts(suggestion({ stored: false, version: "c0ffee" }), BASE, async () => {
      throw new Error("404");
    });
    expect(texts.source).toBe("current");
  });

  it("cannot apply without a base when the changed lines have gone", async () => {
    const current = BASE.replace("Beta line.", "Beta was rewritten.");
    await expect(resolveSuggestionTexts(suggestion({ stored: false }), current)).rejects.toThrow(/changed where this suggestion applies/);
  });
});

describe("planning to apply a suggestion", () => {
  it("merges cleanly with a later change elsewhere on the page", async () => {
    const current = BASE.replace("Delta line.", "Delta line, edited later.");
    const plan = await planSuggestionApply(suggestion(), current);
    expect(plan).toEqual({
      kind: "clean",
      merged: BASE.replace("Beta line.", "Beta line, improved.").replace("Delta line.", "Delta line, edited later."),
      source: "stored",
    });
  });

  it("keeps the current page's CRLF line endings", async () => {
    const current = BASE.replace(/\n/g, "\r\n");
    const plan = await planSuggestionApply(suggestion(), current);
    expect(plan.kind).toBe("clean");
    expect(plan.kind === "clean" && plan.merged).toBe(PROPOSED.replace(/\n/g, "\r\n"));
  });

  it("marks a conflict when the same lines changed since", async () => {
    const current = BASE.replace("Beta line.", "Beta line, reworded elsewhere.");
    const plan = await planSuggestionApply(suggestion(), current);
    expect(plan.kind).toBe("conflict");
    if (plan.kind === "conflict") {
      expect(plan.conflicts).toBe(1);
      expect(plan.merged).toContain(`${OURS_MARKER}\nBeta line, improved.\n=======\nBeta line, reworded elsewhere.\n${THEIRS_MARKER}`);
    }
  });

  it("reports nothing to do when the page already reads as suggested", async () => {
    expect(await planSuggestionApply(suggestion(), PROPOSED)).toEqual({ kind: "unchanged", source: "stored" });
  });
});
