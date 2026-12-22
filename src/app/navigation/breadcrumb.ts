import { splitPagePath } from "../../wiki/wikiPathEncoding";

/** One step of a page's trail: a page above it, or the page itself (last). */
export interface Crumb {
  readonly path: string;
  readonly title: string;
}

/** What a breadcrumb shows: crumbs, with at most one "…" standing in for the ones left out. */
export type BreadcrumbItem =
  | ({ readonly kind: "crumb" } & Crumb)
  | { readonly kind: "ellipsis"; readonly hidden: readonly Crumb[] };

/**
 * The trail to a page, from the top of the wiki down to the page itself.
 * Empty for the wiki root, which has nothing above it.
 */
export function breadcrumbForPath(pagePath: string): readonly Crumb[] {
  const segments = splitPagePath(pagePath);
  return segments.map((title, index) => ({ path: `/${segments.slice(0, index + 1).join("/")}`, title }));
}

/**
 * A narrow screen has room for "… / parent / page". The trail collapses when it
 * has more than three steps, or when its titles together would not fit on one
 * line of `maxCharacters`; the page and its parent always stay, and the "…"
 * holds the rest so it can show them on request.
 */
export function collapseBreadcrumb(crumbs: readonly Crumb[], maxCharacters = 40): readonly BreadcrumbItem[] {
  const all = crumbs.map((crumb): BreadcrumbItem => ({ kind: "crumb", ...crumb }));
  if (crumbs.length <= 2) {
    return all;
  }
  const characters = crumbs.reduce((total, crumb) => total + crumb.title.length + 3, 0);
  if (crumbs.length <= 3 && characters <= maxCharacters) {
    return all;
  }
  return [{ hidden: crumbs.slice(0, -2), kind: "ellipsis" }, ...all.slice(-2)];
}
