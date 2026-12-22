import { useMemo, useState } from "react";

import { suggestionExcerpts, type ParsedSuggestion } from "../../../wiki/suggestedEdit";
import type { SuggestionOutcome } from "../anchoredComments/commentThreads";
import { CompactDiffView } from "./CompactDiffView";
import { SuggestionFullDiffDialog } from "./SuggestionFullDiffDialog";

interface SuggestedChangeCardProps {
  readonly suggestion: ParsedSuggestion;
  /** Whether the thread is resolved: the change is shown, but not offered again. */
  readonly resolved: boolean;
  /** Set once someone has applied or dismissed it, from their reply. */
  readonly outcome?: SuggestionOutcome;
  /** Applies the change. Omitted where editing is not offered. */
  readonly onApply?: () => Promise<void>;
  /** Dismisses the suggestion. Omitted where editing is not offered. */
  readonly onDismiss?: () => Promise<void>;
}

/**
 * The "Suggested change" card at the top of a suggestion thread: the summary,
 * the change as a compact unified diff, a way to open it in a full-size diff,
 * and Apply / Dismiss for whoever can edit the page.
 *
 * The card sits in a narrow drawer, so it shows only the changed lines and two
 * lines of context as plain text that wraps, rather than an editor with gutters
 * that scrolls inside itself. Apply shows the full result for review before
 * anything is saved.
 */
export function SuggestedChangeCard({ onApply, onDismiss, outcome, resolved, suggestion }: SuggestedChangeCardProps) {
  const [busy, setBusy] = useState(false);
  const [fullDiffOpen, setFullDiffOpen] = useState(false);
  const excerpts = useMemo(() => suggestionExcerpts(suggestion.patch), [suggestion.patch]);

  const run = async (action?: () => Promise<void>) => {
    if (!action || busy) {
      return;
    }
    setBusy(true);
    try {
      await action();
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label="Suggested change" className="powerwiki-suggestion-card">
      <div className="powerwiki-suggestion-card-head">
        <span className="powerwiki-suggestion-card-label">Suggested change</span>
        {suggestion.summary ? <span className="powerwiki-suggestion-card-summary">{suggestion.summary}</span> : null}
        {outcome ? (
          <span className={`powerwiki-suggestion-card-outcome is-${outcome}`}>
            {outcome === "applied" ? "Applied" : "Dismissed"}
          </span>
        ) : null}
      </div>
      <CompactDiffView label="Page text compared with the suggested change" patch={suggestion.patch} />
      <div className="powerwiki-suggestion-card-actions">
        <button
          className="powerwiki-comment-action powerwiki-suggestion-card-full"
          onClick={() => setFullDiffOpen(true)}
          type="button"
        >
          View full diff
        </button>
        <span className="powerwiki-suggestion-card-spacer" />
        {!resolved && !outcome && (onApply || onDismiss) ? (
          <>
          {onDismiss ? (
            <button className="powerwiki-comment-action" disabled={busy} onClick={() => void run(onDismiss)} type="button">
              Dismiss
            </button>
          ) : null}
          {onApply ? (
            <button className="powerwiki-comments-submit" disabled={busy} onClick={() => void run(onApply)} type="button">
              Apply
            </button>
          ) : null}
          </>
        ) : null}
      </div>
      {fullDiffOpen ? (
        <SuggestionFullDiffDialog
          after={excerpts.after}
          before={excerpts.before}
          diff={suggestion.diff}
          onClose={() => setFullDiffOpen(false)}
          summary={suggestion.summary || undefined}
        />
      ) : null}
    </section>
  );
}
