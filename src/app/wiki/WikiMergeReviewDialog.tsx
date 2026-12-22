import { useCallback, useEffect, useState } from "react";

import { MonacoDiffView } from "./MonacoDiffView";

interface WikiMergeReviewDialogProps {
  readonly pageTitle: string;
  /** The page as it is stored now, saved by someone else. */
  readonly latestContent: string;
  /** Their change and the user's edit combined. */
  readonly mergedContent: string;
  readonly saving: boolean;
  /** Heading; defaults to the save-conflict wording. */
  readonly title?: string;
  /** What is being reviewed; defaults to the save-conflict wording. */
  readonly intro?: string;
  /** The save button's label; defaults to "Save merged". */
  readonly saveLabel?: string;
  readonly onSaveMerged: () => void;
  /** Closes the review and leaves the merged text in the editor. */
  readonly onBackToEditing: () => void;
}

/**
 * Shown when a save lost a race but the two edits merged cleanly, and when a
 * suggested edit merged cleanly with the page as it is now.
 *
 * Nothing is saved until the user has seen what the merge produced: the diff
 * is the stored version (left) against the merged text (right), so the right
 * side's changes are exactly what "Save merged" would write.
 */
export function WikiMergeReviewDialog({
  latestContent,
  mergedContent,
  onBackToEditing,
  onSaveMerged,
  intro,
  pageTitle,
  saveLabel = "Save merged",
  saving,
  title = "Merge changes",
}: WikiMergeReviewDialogProps) {
  const [error, setError] = useState<string>();

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !saving) {
        onBackToEditing();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onBackToEditing, saving]);

  const handleDiffError = useCallback((diffError: unknown) => {
    setError(diffError instanceof Error ? diffError.message : "Unable to show the comparison.");
  }, []);

  return (
    <div className="wiki-export-overlay" role="dialog" aria-modal="true" aria-labelledby="wiki-merge-review-title">
      <div className="wiki-history-dialog wiki-merge-review-dialog">
        <div className="wiki-export-header">
          <h2 id="wiki-merge-review-title">{title} — {pageTitle}</h2>
        </div>
        <p className="wiki-merge-review-intro">
          {intro ??
            "Someone else saved this page while you were editing. Their changes and yours do not overlap, so they " +
              "have been combined. Review the result: the left side is the page as it is saved now, the right side " +
              "is what will be saved."}
        </p>
        {error ? <p className="wiki-export-error" role="alert">{error}</p> : null}
        <MonacoDiffView
          className="wiki-history-diff wiki-merge-review-diff"
          label="Saved version compared with the merged result"
          modified={mergedContent}
          onError={handleDiffError}
          original={latestContent}
        />
        <div className="wiki-merge-review-actions">
          <button disabled={saving} onClick={onBackToEditing} type="button">
            Back to editing
          </button>
          <button className="wiki-export-primary" disabled={saving} onClick={onSaveMerged} type="button">
            {saving ? "Saving…" : saveLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
