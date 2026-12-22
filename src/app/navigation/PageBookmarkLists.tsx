import { normalizePagePath, pageTitle, parentPagePath } from "../../wiki/wikiPathEncoding";
import { PageIcon, StarIcon } from "../wiki/WikiPageIcons";

interface PageBookmarkListsProps {
  readonly recent: readonly string[];
  readonly favourites: readonly string[];
  readonly activePath?: string;
  readonly onOpen: (pagePath: string) => void;
}

/**
 * Favourites and Recent pages, at the top of the phone's Pages sheet
 * (AB#1979): the two lists someone reaches for most, before the whole tree.
 * The page on screen is left out of Recent, which would only offer to go
 * where they already are.
 */
export function PageBookmarkLists({ activePath, favourites, onOpen, recent }: PageBookmarkListsProps) {
  const active = activePath ? normalizePagePath(activePath) : undefined;
  const recentOthers = recent.filter((path) => path !== active);
  return (
    <>
      <section aria-labelledby="powerwiki-favourites-heading" className="powerwiki-bookmarks powerwiki-bookmarks-favourites">
        <h2 id="powerwiki-favourites-heading">Favourites</h2>
        {favourites.length > 0 ? (
          <PageLinkList activePath={active} icon="star" onOpen={onOpen} paths={favourites} />
        ) : (
          <p className="powerwiki-bookmarks-empty">Add a page from its ⋮ menu to keep it here.</p>
        )}
      </section>
      <section aria-labelledby="powerwiki-recent-heading" className="powerwiki-bookmarks powerwiki-bookmarks-recent">
        <h2 id="powerwiki-recent-heading">Recent</h2>
        {recentOthers.length > 0 ? (
          <PageLinkList activePath={active} icon="page" onOpen={onOpen} paths={recentOthers} />
        ) : (
          <p className="powerwiki-bookmarks-empty">Pages you open appear here.</p>
        )}
      </section>
    </>
  );
}

interface PageLinkListProps {
  readonly paths: readonly string[];
  readonly activePath?: string;
  readonly icon: "page" | "star";
  readonly onOpen: (pagePath: string) => void;
}

/** A flat list of pages, each with where it lives below its name. */
export function PageLinkList({ activePath, icon, onOpen, paths }: PageLinkListProps) {
  return (
    <ul className="powerwiki-page-links">
      {paths.map((path) => {
        const parent = parentPagePath(path);
        return (
          <li key={path}>
            <button
              aria-current={path === activePath ? "page" : undefined}
              className="powerwiki-sheet-link"
              onClick={() => onOpen(path)}
              type="button"
            >
              {icon === "star" ? <StarIcon className="powerwiki-sheet-link-icon filled" /> : <PageIcon className="powerwiki-sheet-link-icon" />}
              <span className="powerwiki-sheet-link-text">
                <span className="powerwiki-sheet-link-title">{pageTitle(path)}</span>
                {parent !== "/" ? <span className="powerwiki-sheet-link-where">{parent.slice(1).split("/").join(" / ")}</span> : null}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
