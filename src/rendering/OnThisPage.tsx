import { useEffect, useRef, useState } from "react";

import { OUTLINE_MIN_HEADINGS, type OutlineEntry } from "./pageOutline";

interface OnThisPageProps {
  readonly entries: readonly OutlineEntry[];
  /** Scrolls to a heading and puts it in the address. */
  readonly onJump: (slug: string) => void;
}

/**
 * "On this page": a button above a page that opens its headings in a sheet,
 * for jumping to a section on a phone. Not offered for a page with fewer than
 * {@link OUTLINE_MIN_HEADINGS} headings.
 */
export function OnThisPage({ entries, onJump }: OnThisPageProps) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);

  useEffect(() => {
    if (!open) {
      return;
    }
    listRef.current?.querySelector<HTMLElement>("button")?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
        buttonRef.current?.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open]);

  if (entries.length < OUTLINE_MIN_HEADINGS) {
    return null;
  }

  const topLevel = Math.min(...entries.map((entry) => entry.level));

  return (
    <div className="powerwiki-outline">
      <button
        aria-expanded={open}
        aria-haspopup="dialog"
        className="powerwiki-outline-button"
        onClick={() => setOpen((value) => !value)}
        ref={buttonRef}
        type="button"
      >
        On this page
      </button>
      {open ? (
        <>
          <div className="powerwiki-outline-scrim" onClick={() => setOpen(false)} />
          <div aria-label="On this page" aria-modal="true" className="powerwiki-outline-sheet" role="dialog">
            <div className="powerwiki-outline-sheet-header">
              <h2>On this page</h2>
              <button aria-label="Close" className="powerwiki-outline-close" onClick={() => setOpen(false)} type="button">
                &times;
              </button>
            </div>
            <ul ref={listRef}>
              {entries.map((entry) => (
                <li key={entry.slug} style={{ paddingLeft: `${(entry.level - topLevel) * 16}px` }}>
                  <button
                    className="powerwiki-outline-item"
                    data-outline-level={entry.level}
                    onClick={() => {
                      setOpen(false);
                      onJump(entry.slug);
                    }}
                    type="button"
                  >
                    {entry.text}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </>
      ) : null}
    </div>
  );
}
