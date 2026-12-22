import { useEffect, useRef } from "react";

import { normalizePagePath } from "../../wiki/wikiPathEncoding";

/**
 * Whether the page on screen moved from one page to another, so a drawer that
 * was used to get there can be put away.
 *
 * Only a move between two pages counts. A page arriving where there was none is
 * the wiki finishing loading, not a choice: on a slow connection a person opens
 * the page tree while the first page is still on its way, and closing the
 * drawer when it lands took the tree away from under their finger (measured on
 * the Azure DevOps hub, where the first page lands seconds after the header).
 * A page going away (a reload, a switch of wiki) is not a choice either.
 * Two spellings of one path are the same page.
 */
export function isPageChange(previousPath: string | undefined, nextPath: string | undefined): boolean {
  if (previousPath === undefined || nextPath === undefined) {
    return false;
  }
  return normalizePagePath(previousPath) !== normalizePagePath(nextPath);
}

/**
 * Calls `onClose` when the page shown changes from one page to another (see
 * `isPageChange`). The comparison is with the last page there was, so a page
 * that goes away and comes back - a reload - is no change.
 */
export function useCloseOnPageChange(pagePath: string | undefined, onClose: () => void): void {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const lastPath = useRef(pagePath);

  useEffect(() => {
    if (pagePath === undefined) {
      return;
    }
    const previous = lastPath.current;
    lastPath.current = pagePath;
    if (isPageChange(previous, pagePath)) {
      onCloseRef.current();
    }
  }, [pagePath]);
}
