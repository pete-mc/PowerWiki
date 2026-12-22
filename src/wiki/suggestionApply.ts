// Applying a suggested edit to the page as it is now.
//
// A suggestion was made against one version of the page; the page may have
// moved on since. Applying it is a three-way merge (`threeWayMerge.ts`): the
// version it was made against is the base, the suggestion one side and the
// current page the other, so edits elsewhere on the page survive and edits to
// the same lines become conflict blocks for the applier to resolve.
//
// The hard part is the base. In order of reliability:
//
// 1. "stored": the suggestion carries the whole proposed page. The diff applied
//    in reverse to it gives back exactly the page it was made against - no
//    service call, no dependence on what history the host keeps.
// 2. "history": a large page's suggestion carries only the diff and the page
//    version. Where the host can read the page at that version, that is the
//    base and the diff applied to it the proposal. A loaded base the diff does
//    not apply to cleanly is not trusted.
// 3. "current": neither is available. The diff is applied to the current page
//    directly, hunk by hunk, matching each hunk's context wherever it has moved
//    to; when it does not fit, the suggestion cannot be applied automatically.
//
// Pure apart from the injected loader; pinned by `suggestionApply.test.ts`.

import { applyPatch, reversePatch, type StructuredPatch } from "diff";

import type { ParsedSuggestion } from "./suggestedEdit";
import { toLf } from "./suggestedEdit";
import { threeWayMerge } from "./threeWayMerge";

export type SuggestionBaseSource = "stored" | "history" | "current";

export interface SuggestionTexts {
  /** The page the suggestion was made against (LF). */
  readonly base: string;
  /** The page as suggested (LF). */
  readonly proposed: string;
  readonly source: SuggestionBaseSource;
}

export type SuggestionApplyPlan =
  /** Merged cleanly: review `merged` against `current`, then save. */
  | { readonly kind: "clean"; readonly merged: string; readonly source: SuggestionBaseSource }
  /** Overlaps a later change: `merged` holds conflict blocks to resolve in the editor. */
  | { readonly kind: "conflict"; readonly merged: string; readonly conflicts: number; readonly source: SuggestionBaseSource }
  /** The page already reads as suggested. */
  | { readonly kind: "unchanged"; readonly source: SuggestionBaseSource };

/** Why a suggestion cannot be applied automatically. */
export class SuggestionApplyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SuggestionApplyError";
  }
}

/** Reads the page as it was at a version; undefined when the host cannot. */
export type LoadPageAtVersion = (version: string) => Promise<string | undefined>;

/** The base and proposed page of a suggestion, from the most reliable source available. */
export async function resolveSuggestionTexts(
  suggestion: ParsedSuggestion,
  current: string,
  loadAtVersion?: LoadPageAtVersion
): Promise<SuggestionTexts> {
  const { meta, patch } = suggestion;

  if (meta.proposed !== undefined) {
    const proposed = toLf(meta.proposed);
    const base = apply(proposed, reversePatch(patch));
    if (base === undefined) {
      throw new SuggestionApplyError(
        "This suggestion's change no longer matches the text stored with it (the comment may have been edited), so it cannot be applied."
      );
    }
    return { base, proposed, source: "stored" };
  }

  if (meta.base && loadAtVersion) {
    let loaded: string | undefined;
    try {
      loaded = await loadAtVersion(meta.base);
    } catch {
      loaded = undefined;
    }
    if (loaded !== undefined) {
      const base = toLf(loaded);
      const proposed = apply(base, patch);
      if (proposed !== undefined) {
        return { base, proposed, source: "history" };
      }
    }
  }

  const base = toLf(current);
  const proposed = apply(base, patch);
  if (proposed === undefined) {
    throw new SuggestionApplyError(
      "The page has changed where this suggestion applies, and the version it was made against could not be loaded to merge with. Make the change by hand, then dismiss the suggestion."
    );
  }
  return { base, proposed, source: "current" };
}

/**
 * Plans applying a suggestion to the current page: a clean merge to review,
 * conflict blocks to resolve, or nothing to do. Never saves.
 *
 * The suggestion is merged as the "Your changes" side and the current page as
 * "Saved by someone else", which is what each is from the applier's chair:
 * the change they are bringing in, and what others have saved since. The
 * result keeps the current page's line endings.
 */
export async function planSuggestionApply(
  suggestion: ParsedSuggestion,
  current: string,
  loadAtVersion?: LoadPageAtVersion
): Promise<SuggestionApplyPlan> {
  const texts = await resolveSuggestionTexts(suggestion, current, loadAtVersion);
  const merged = threeWayMerge(texts.base, texts.proposed, current);
  if (merged.conflicts > 0) {
    return { kind: "conflict", merged: merged.text, conflicts: merged.conflicts, source: texts.source };
  }
  if (toLf(merged.text) === toLf(current)) {
    return { kind: "unchanged", source: texts.source };
  }
  return { kind: "clean", merged: merged.text, source: texts.source };
}

function apply(source: string, patch: StructuredPatch): string | undefined {
  const result = applyPatch(source, patch, { autoConvertLineEndings: false });
  return result === false ? undefined : result;
}
