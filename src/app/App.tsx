import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { WikiHost } from "../host/WikiHost";
import type { HeaderMenuAction } from "./HeaderMenuAction";
import { HeaderSearch } from "./HeaderSearch";
import { BottomBar, type BottomBarProps } from "./layout/BottomBar";
import { LayoutModeContext, useElementLayoutMode } from "./layout/layoutMode";
import { useKeyboardInset } from "./layout/keyboardInset";
import { useBottomBarVisibility } from "./layout/useBottomBarVisibility";
import { PageBreadcrumb } from "./navigation/PageBreadcrumb";
import { WikiPageByline, type WikiPageBylineProps } from "./wiki/WikiPageByline";
import { WikiBrowser, type PageLocation } from "./wiki/WikiBrowser";
import packageMetadata from "../../package.json";

interface AppProps {
  readonly error?: unknown;
  /**
   * Everything host-specific (see `src/host/WikiHost.ts`). Absent while the host
   * is still initialising or has failed, which is what `status` reports.
   */
  readonly host?: WikiHost;
  /**
   * Where the PowerWiki logo is served from. The hub resolves it relative to the
   * bundle; a VS Code webview needs an explicit `vscode-resource` URI, because
   * relative paths there resolve against the webview's own opaque origin.
   */
  readonly logoUrl?: string;
  readonly status: "failed" | "loading" | "ready";
}

export function App({ error, host, logoUrl = "../media/logo_new.png", status }: AppProps) {
  const shellRef = useRef<HTMLElement>(null);
  const layoutMode = useElementLayoutMode(shellRef);
  // In a narrow window the pages are a sheet, opened from the bottom bar's
  // Pages button (AB#1979). The button is here, so whether it is open lives
  // here too.
  const navDrawerTriggerRef = useRef<HTMLButtonElement>(null);
  const [navDrawerOpen, setNavDrawerOpen] = useState(false);
  const headerMenuRef = useRef<HTMLDivElement>(null);
  const [headerMenuActions, setHeaderMenuActions] = useState<readonly HeaderMenuAction[]>([]);
  const [isHeaderMenuOpen, setIsHeaderMenuOpen] = useState(false);
  const [pageByline, setPageByline] = useState<WikiPageBylineProps>();
  const [pageTitle, setPageTitle] = useState<string>();
  // Search lives in the header, next to the brand, and renders its results into
  // the content area — so the query is owned here and handed down, while the
  // tree's name filter stays private to the browser.
  //
  // It is rendered only where the host says search belongs. The work item form
  // is the case that matters: searching the whole wiki from a tab that exists to
  // show one item's linked pages takes the reader somewhere the tab cannot show
  // them back from. `capabilities.search` said so already and nothing read it,
  // which is why the box appeared there anyway.
  const [searchQuery, setSearchQuery] = useState("");
  // On a phone the search field opens from the bottom bar rather than a header icon.
  const [searchOpen, setSearchOpen] = useState(false);
  const searchButtonRef = useRef<HTMLButtonElement>(null);
  // The page on screen, for the breadcrumb, and how to open another.
  const [pageLocation, setPageLocation] = useState<PageLocation>();
  const headerTitle = useMemo(() => {
    if (status === "loading") {
      return "Loading PowerWiki";
    }

    if (status === "failed") {
      return "Unable to load PowerWiki";
    }

    return pageTitle ?? "PowerWiki";
  }, [pageTitle, status]);
  const handlePageTitleChange = useCallback((title: string | undefined) => {
    setPageTitle(title);
  }, []);

  useEffect(() => {
    if (status !== "ready") {
      setPageTitle(undefined);
      setPageByline(undefined);
      setHeaderMenuActions([]);
      setPageLocation(undefined);
    }
  }, [status]);

  useEffect(() => {
    if (layoutMode !== "narrow") {
      setNavDrawerOpen(false);
      setSearchOpen(false);
    }
  }, [layoutMode]);

  useEffect(() => {
    if (!isHeaderMenuOpen) {
      return;
    }

    function handleDocumentPointerDown(event: PointerEvent) {
      const target = event.target as Element | null;
      // The bottom bar's More toggles the menu itself.
      if (!headerMenuRef.current?.contains(target) && !target?.closest?.(".powerwiki-bar-more")) {
        setIsHeaderMenuOpen(false);
      }
    }

    document.addEventListener("pointerdown", handleDocumentPointerDown);
    return () => {
      document.removeEventListener("pointerdown", handleDocumentPointerDown);
    };
  }, [isHeaderMenuOpen]);

  // The phone's bottom bar (AB#1979) replaces the header's page-tree and search
  // buttons. It steps aside while a page is being edited: the editor needs the
  // height, and its own toolbar has Save and Cancel.
  const narrow = layoutMode === "narrow";
  const editing = headerMenuActions.some((action) => action.id === "cancel-edit");
  const showBottomBar = narrow && status === "ready" && Boolean(host) && !editing;
  const bottomBarVisible = useBottomBarVisibility(shellRef, showBottomBar);
  // What is docked to the bottom on a phone stays above an on-screen keyboard.
  useKeyboardInset(shellRef, narrow);
  const capabilities = host?.capabilities;
  // The pages sheet: the tree where the host has one, and Recent and
  // Favourites wherever it keeps them - but not on the work item form, whose
  // rail lists the item's own pages instead.
  const canOpenPages = Boolean(
    capabilities && (capabilities.pageTree || (host?.userData && !capabilities.linkedPages))
  );
  const editAction = headerMenuActions.find((action) => action.id === "edit-page" && !action.disabled);
  const bottomBar: BottomBarProps | undefined = showBottomBar
    ? {
        comments:
          capabilities?.comments && pageByline?.onToggleComments
            ? { count: pageByline.commentCount, onToggle: pageByline.onToggleComments, open: Boolean(pageByline.commentsOpen) }
            : undefined,
        hidden: !bottomBarVisible && !navDrawerOpen && !searchOpen,
        pages: canOpenPages
          ? { buttonRef: navDrawerTriggerRef, onToggle: () => setNavDrawerOpen((open) => !open), open: navDrawerOpen }
          : undefined,
        primary: editAction
          ? { kind: "edit", onClick: editAction.onClick }
          : headerMenuActions.length > 0
            ? { kind: "more", onClick: () => setIsHeaderMenuOpen((open) => !open), open: isHeaderMenuOpen }
            : undefined,
        search: capabilities?.search
          ? {
              buttonRef: searchButtonRef,
              onOpen: () => {
                setNavDrawerOpen(false);
                setSearchOpen(true);
              },
              open: searchOpen
            }
          : undefined
      }
    : undefined;
  const openSearch = useCallback((query: string) => {
    setSearchQuery(query);
    setSearchOpen(true);
  }, []);

  return (
    <LayoutModeContext.Provider value={layoutMode}>
    <main
      className="powerwiki-shell"
      data-bottom-bar={bottomBar ? "true" : undefined}
      data-layout={layoutMode}
      // Read by the browser checks (tools/pw) to report which build loaded.
      data-powerwiki-version={packageMetadata.version}
      ref={shellRef}
    >
      <header className="powerwiki-header">
        <div className="powerwiki-header-title">
          {/* The breadcrumb where the tree is not beside the page to say where it is. */}
          {status === "ready" && pageLocation && layoutMode !== "wide" ? (
            <PageBreadcrumb collapse={narrow} onOpen={pageLocation.open} pagePath={pageLocation.path} />
          ) : null}
          <h1 title={headerTitle}>{headerTitle}</h1>
        </div>
        <div className="powerwiki-header-right">
          {status === "ready" && host?.capabilities.search ? (
            <HeaderSearch
              compact={narrow}
              onQueryChange={setSearchQuery}
              opener={
                bottomBar?.search
                  ? { buttonRef: searchButtonRef, expanded: searchOpen, onExpandedChange: setSearchOpen }
                  : undefined
              }
              query={searchQuery}
            />
          ) : null}
          {headerMenuActions.length > 0 ? (
            <div className="powerwiki-header-menu" ref={headerMenuRef}>
              <button
                aria-expanded={isHeaderMenuOpen}
                aria-haspopup="menu"
                aria-label="Page actions"
                className="powerwiki-header-menu-button"
                onClick={() => setIsHeaderMenuOpen((open) => !open)}
                type="button"
              >
                ⋮
              </button>
              {isHeaderMenuOpen ? (
                <div className="powerwiki-header-menu-popover" role="menu">
                  {headerMenuActions.map((action) => (
                    <button
                      disabled={action.disabled}
                      key={action.id}
                      onClick={() => {
                        setIsHeaderMenuOpen(false);
                        action.onClick();
                      }}
                      role="menuitem"
                      type="button"
                    >
                      {action.label}
                    </button>
                  ))}
                  <div className="powerwiki-header-menu-about" role="presentation">
                    <img alt="" src={logoUrl} />
                    <span>PowerWiki {packageMetadata.version}</span>
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
        {pageByline ? (
          // The bottom bar has the Comments button on a phone; one is enough.
          <WikiPageByline {...pageByline} onToggleComments={bottomBar?.comments ? undefined : pageByline.onToggleComments} />
        ) : null}
      </header>

      {status === "failed" ? (
        <section className="powerwiki-panel" role="alert">
          <h2>Unable to load PowerWiki</h2>
          <p>{formatError(error)}</p>
        </section>
      ) : (
        host ? (
          <WikiBrowser
            host={host}
            navDrawer={
              layoutMode === "narrow"
                ? { open: navDrawerOpen, onOpenChange: setNavDrawerOpen, triggerRef: navDrawerTriggerRef }
                : undefined
            }
            onHeaderMenuActionsChange={setHeaderMenuActions}
            onPageBylineChange={setPageByline}
            onOpenSearch={capabilities?.search ? openSearch : undefined}
            onPageLocationChange={setPageLocation}
            onPageTitleChange={handlePageTitleChange}
            onSearchQueryChange={setSearchQuery}
            searchQuery={searchQuery}
          />
        ) : null
      )}
      {bottomBar ? <BottomBar {...bottomBar} /> : null}
    </main>
    </LayoutModeContext.Provider>
  );
}

function formatError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }

  return "An unknown error occurred while initializing the extension host.";
}
