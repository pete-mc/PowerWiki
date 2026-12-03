interface WikiPageNotFoundProps {
  /** The page path that was asked for, decoded (`/Guides/Old name`). */
  readonly path: string;
  /** Opens the wiki's home page; omitted when the wiki has none. */
  readonly onGoHome?: () => void;
  /** Creates a page at `path`; omitted when this host cannot create pages. */
  readonly onCreate?: () => void;
}

/**
 * What the content area shows when a link - a deep link, a bookmark, or a link
 * inside another page - points at a page that does not exist.
 *
 * It used to show something else entirely, and either was misleading: a deep
 * link opened the wiki's home page and rewrote the address to it, so a mistyped
 * or outdated link looked like it had worked; a broken link clicked inside a
 * page replaced the whole wiki, tree included, with "Unable to load wiki". The
 * built-in Azure DevOps Wiki says "Page does not exist" and offers to create it,
 * and this does the same, keeping the tree and the address so the user can see
 * what was asked for and go somewhere else.
 */
export function WikiPageNotFound({ path, onGoHome, onCreate }: WikiPageNotFoundProps) {
  return (
    <section className="powerwiki-panel powerwiki-page-not-found" role="status">
      <h2>Page not found</h2>
      <p>
        There is no page at <code className="powerwiki-page-not-found-path">{path}</code>. It may have been
        renamed, moved or deleted, or the link may be mistyped.
      </p>
      {onCreate || onGoHome ? (
        <p className="powerwiki-page-not-found-actions">
          {onCreate ? (
            <button className="powerwiki-page-not-found-create" onClick={onCreate} type="button">
              Create this page
            </button>
          ) : null}
          {onGoHome ? (
            <button className="powerwiki-page-not-found-home" onClick={onGoHome} type="button">
              Go to the home page
            </button>
          ) : null}
        </p>
      ) : null}
    </section>
  );
}
