import { useCallback, useEffect, useRef, useState } from "react";

import { useLayoutMode } from "../../layout/layoutMode";
import { MonacoDiffView } from "../MonacoDiffView";

interface SuggestionFullDiffDialogProps {
  readonly before: string;
  readonly after: string;
  /** Shown as the dialog's raw fallback if the editor cannot load. */
  readonly diff: string;
  readonly summary?: string;
  readonly onClose: () => void;
}

/**
 * A suggestion's change in a large Monaco diff: side by side where there is
 * room, inline in a narrow window. Opened from the card's "View full diff".
 */
export function SuggestionFullDiffDialog({ after, before, diff, onClose, summary }: SuggestionFullDiffDialogProps) {
  const [error, setError] = useState<string>();
  const closeRef = useRef<HTMLButtonElement>(null);
  const layoutMode = useLayoutMode();

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      opener?.focus?.();
    };
  }, [onClose]);

  const handleError = useCallback((diffError: unknown) => {
    setError(diffError instanceof Error ? diffError.message : "Unable to show the change.");
  }, []);

  return (
    <div className="wiki-export-overlay" role="dialog" aria-modal="true" aria-labelledby="powerwiki-suggestion-diff-title">
      <div className="wiki-history-dialog powerwiki-suggestion-diff-dialog">
        <div className="wiki-export-header">
          <h2 id="powerwiki-suggestion-diff-title">Suggested change{summary ? ` — ${summary}` : ""}</h2>
          <button className="powerwiki-suggestion-diff-close" onClick={onClose} ref={closeRef} type="button">
            Close
          </button>
        </div>
        {error ? (
          <pre className="powerwiki-suggestion-card-fallback">{diff}</pre>
        ) : (
          <MonacoDiffView
            className="wiki-history-diff powerwiki-suggestion-diff-editor"
            label="Page text compared with the suggested change"
            modified={after}
            onError={handleError}
            original={before}
            sideBySide={layoutMode !== "narrow"}
          />
        )}
      </div>
    </div>
  );
}
