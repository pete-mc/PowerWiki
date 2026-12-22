import { useEffect, useMemo, useState } from "react";

import { breadcrumbForPath, collapseBreadcrumb, type BreadcrumbItem } from "./breadcrumb";

interface PageBreadcrumbProps {
  readonly pagePath: string;
  readonly onOpen: (pagePath: string) => void;
  /** A narrow screen: a long trail becomes "… / parent / page", and "…" shows the rest. */
  readonly collapse: boolean;
}

/**
 * Where the page sits in the wiki, above its title (AB#1979). Each page above
 * it opens on a tap, through the same navigation as the tree, so Back moves
 * between wiki pages as before. A top-level page has no trail to show.
 */
export function PageBreadcrumb({ collapse, onOpen, pagePath }: PageBreadcrumbProps) {
  const crumbs = useMemo(() => breadcrumbForPath(pagePath), [pagePath]);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => setExpanded(false), [pagePath]);

  if (crumbs.length < 2) {
    return null;
  }
  const items: readonly BreadcrumbItem[] =
    collapse && !expanded ? collapseBreadcrumb(crumbs) : crumbs.map((crumb) => ({ kind: "crumb", ...crumb }));
  const last = crumbs.length - 1;

  return (
    <nav aria-label="Breadcrumb" className="powerwiki-breadcrumb">
      <ol>
        {items.map((item) =>
          item.kind === "ellipsis" ? (
            <li key="ellipsis">
              <button
                aria-label={`Show ${item.hidden.length === 1 ? "1 more page" : `${item.hidden.length} more pages`} above: ${item.hidden.map((crumb) => crumb.title).join(" / ")}`}
                className="powerwiki-breadcrumb-more"
                onClick={() => setExpanded(true)}
                type="button"
              >
                …
              </button>
            </li>
          ) : item.path === crumbs[last].path ? (
            <li key={item.path}>
              <span aria-current="page" className="powerwiki-breadcrumb-current" title={item.title}>
                {item.title}
              </span>
            </li>
          ) : (
            <li key={item.path}>
              <button className="powerwiki-breadcrumb-link" onClick={() => onOpen(item.path)} title={item.title} type="button">
                {item.title}
              </button>
            </li>
          )
        )}
      </ol>
    </nav>
  );
}
