import type { RefObject } from "react";

import { CommentIcon, EditIcon, MoreIcon, PagesIcon, SearchIcon } from "../wiki/WikiPageIcons";

export interface BottomBarProps {
  /** Scrolled out of the way; it still takes focus, and shows again when it does. */
  readonly hidden: boolean;
  readonly pages?: { readonly open: boolean; readonly onToggle: () => void; readonly buttonRef: RefObject<HTMLButtonElement | null> };
  readonly search?: { readonly open: boolean; readonly onOpen: () => void; readonly buttonRef: RefObject<HTMLButtonElement | null> };
  readonly comments?: { readonly open: boolean; readonly count?: number; readonly onToggle: () => void };
  /** Edit where the page can be edited now; otherwise More, the ⋮ menu. */
  readonly primary?:
    | { readonly kind: "edit"; readonly onClick: () => void }
    | { readonly kind: "more"; readonly open: boolean; readonly onClick: () => void };
}

/**
 * The phone's navigation (AB#1979): Pages, Search, Comments and Edit (or More)
 * within a thumb's reach at the bottom of the frame, in place of the header's
 * buttons. Only what the host can do is shown, so a clone in VS Code gets no
 * Comments and the work item form no Pages.
 */
export function BottomBar({ comments, hidden, pages, primary, search }: BottomBarProps) {
  return (
    <nav aria-label="Wiki" className="powerwiki-bottom-bar" data-hidden={hidden ? "true" : undefined}>
      {pages ? (
        <button
          aria-controls="powerwiki-nav"
          aria-expanded={pages.open}
          className="powerwiki-bottom-bar-button powerwiki-bar-pages"
          onClick={pages.onToggle}
          ref={pages.buttonRef}
          type="button"
        >
          <PagesIcon />
          <span>Pages</span>
        </button>
      ) : null}
      {search ? (
        <button
          aria-expanded={search.open}
          className="powerwiki-bottom-bar-button powerwiki-bar-search"
          onClick={search.onOpen}
          ref={search.buttonRef}
          type="button"
        >
          <SearchIcon />
          <span>Search</span>
        </button>
      ) : null}
      {comments ? (
        <button
          aria-pressed={comments.open}
          className="powerwiki-bottom-bar-button powerwiki-bar-comments"
          onClick={comments.onToggle}
          type="button"
        >
          <CommentIcon />
          <span>Comments</span>
          {comments.count ? (
            <span aria-label={`${comments.count} open`} className="powerwiki-bottom-bar-badge">
              {comments.count}
            </span>
          ) : null}
        </button>
      ) : null}
      {primary?.kind === "edit" ? (
        <button className="powerwiki-bottom-bar-button powerwiki-bar-edit" onClick={primary.onClick} type="button">
          <EditIcon />
          <span>Edit</span>
        </button>
      ) : primary?.kind === "more" ? (
        <button
          aria-expanded={primary.open}
          aria-haspopup="menu"
          className="powerwiki-bottom-bar-button powerwiki-bar-more"
          onClick={primary.onClick}
          type="button"
        >
          <MoreIcon />
          <span>More</span>
        </button>
      ) : null}
    </nav>
  );
}
