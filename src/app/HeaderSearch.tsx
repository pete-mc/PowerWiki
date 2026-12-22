import { useEffect, useRef, useState, type RefObject } from "react";

import { CloseIcon, SearchIcon } from "./wiki/WikiPageIcons";

interface HeaderSearchProps {
  readonly query: string;
  readonly onQueryChange: (query: string) => void;
  /**
   * An icon button that opens the field over the header, instead of a box that
   * takes width from the page title. For narrow windows.
   */
  readonly compact: boolean;
  /**
   * On a phone the bottom bar's Search button opens the field (AB#1979), so the
   * header has no search icon of its own: the overlay's open state is then
   * owned by whoever renders the button, and focus goes back to it on close.
   */
  readonly opener?: {
    readonly expanded: boolean;
    readonly onExpandedChange: (expanded: boolean) => void;
    readonly buttonRef: RefObject<HTMLButtonElement | null>;
  };
}

/**
 * "Search all pages" in the header. Results render in the content area, so the
 * query is owned above and handed in; this only decides how the field looks.
 */
export function HeaderSearch({ compact, onQueryChange, opener, query }: HeaderSearchProps) {
  const [ownExpanded, setOwnExpanded] = useState(false);
  const ownToggleRef = useRef<HTMLButtonElement>(null);
  const expanded = opener ? opener.expanded : ownExpanded;
  const setExpanded = opener ? opener.onExpandedChange : setOwnExpanded;
  const toggleRef = opener ? opener.buttonRef : ownToggleRef;
  const overlayRef = useRef<HTMLDivElement>(null);
  const previousQuery = useRef(query);

  // Choosing a result clears the query from outside; the overlay has done its
  // job then, so put it away rather than leave an empty field over the title.
  useEffect(() => {
    const had = previousQuery.current;
    previousQuery.current = query;
    if (compact && expanded && had && !query && !overlayRef.current?.contains(document.activeElement)) {
      setExpanded(false);
    }
  }, [compact, expanded, query, setExpanded]);

  const collapse = () => {
    onQueryChange("");
    setExpanded(false);
    // After the overlay unmounts, so focus has somewhere to land.
    window.setTimeout(() => toggleRef.current?.focus(), 0);
  };

  const input = (
    <input
      aria-label="Search all pages"
      autoFocus={compact}
      className="powerwiki-header-search-input"
      onChange={(event) => onQueryChange(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          if (compact) {
            collapse();
          } else {
            onQueryChange("");
          }
        }
      }}
      placeholder="Search all pages…"
      type="search"
      value={query}
    />
  );

  if (!compact) {
    return (
      <div className="powerwiki-header-search">
        {input}
        {query ? (
          <button aria-label="Clear search" className="powerwiki-header-search-clear" onClick={() => onQueryChange("")} type="button">
            ×
          </button>
        ) : null}
      </div>
    );
  }

  return (
    <>
      {opener ? null : (
      <button
        aria-expanded={expanded}
        aria-label="Search all pages"
        className="powerwiki-header-icon-button powerwiki-header-search-toggle"
        onClick={() => setExpanded(true)}
        ref={toggleRef}
        type="button"
      >
        <SearchIcon />
      </button>
      )}
      {expanded ? (
        <div className="powerwiki-header-search-overlay" ref={overlayRef} role="search">
          <div className="powerwiki-header-search">{input}</div>
          <button
            aria-label="Close search"
            className="powerwiki-header-icon-button"
            onClick={collapse}
            type="button"
          >
            <CloseIcon />
          </button>
        </div>
      ) : null}
    </>
  );
}
