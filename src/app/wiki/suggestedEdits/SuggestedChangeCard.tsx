import { useCallback, useMemo, useState } from "react";

import { suggestionExcerpts, type ParsedSuggestion } from "../../../wiki/suggestedEdit";
import { MonacoDiffView } from "../MonacoDiffView";

interface SuggestedChangeCardProps {
  readonly suggestion: ParsedSuggestion;
  /** Whether the thread is resolved: the change is shown, but not offered again. */
  readonly resolved: boolean;
  /** Applies the change. Omitted where editing is not offered. */
  readonly onApply?: () => Promise<void>;
  /** Dismisses the suggestion. Omitted where editing is not offered. */
  readonly onDismiss?: () => Promise<void>;
}

/**
 * The "Suggested change" card at the top of a suggestion thread: the summary,
 * the changed lines side by side (before on the left, as suggested on the
 * right), and Apply / Dismiss for whoever can edit the page.
 *
 * Only the changed stretches and their context are compared, not the whole
 * page: the card sits in a narrow drawer, and Apply shows the full result for
 * review before anything is saved.
 */
export function SuggestedChangeCard({ onApply, onDismiss, resolved, suggestion }: SuggestedChangeCardProps) {
  const [busy, setBusy] = useState(false);
  const [diffError, setDiffError] = useState<string>();
  const excerpts = useMemo(() => suggestionExcerpts(suggestion.patch), [suggestion.patch]);
  const lineCount = Math.max(excerpts.before.split("\n").length, excerpts.after.split("\n").length);

  const handleDiffError = useCallback((error: unknown) => {
    setDiffError(error instanceof Error ? error.message : "Unable to show the change.");
  }, []);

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
      </div>
      {diffError ? (
        <pre className="powerwiki-suggestion-card-fallback">{suggestion.diff}</pre>
      ) : (
        <MonacoDiffView
          className="powerwiki-suggestion-card-diff"
          label="Page text compared with the suggested change"
          modified={excerpts.after}
          onError={handleDiffError}
          original={excerpts.before}
          // Tall enough for the change, up to a point; the editor scrolls beyond it.
          style={{ height: `${Math.min(18, Math.max(4, lineCount + 1)) * 19 + 8}px` }}
        />
      )}
      {!resolved && (onApply || onDismiss) ? (
        <div className="powerwiki-suggestion-card-actions">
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
        </div>
      ) : null}
    </section>
  );
}
