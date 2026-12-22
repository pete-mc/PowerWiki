import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { WikiHost } from "../host/WikiHost";
import type { HeaderMenuAction } from "./HeaderMenuAction";
import { HeaderSearch } from "./HeaderSearch";
import { LayoutModeContext, useElementLayoutMode } from "./layout/layoutMode";
import { MenuIcon } from "./wiki/WikiPageIcons";
import { WikiPageByline, type WikiPageBylineProps } from "./wiki/WikiPageByline";
import { WikiBrowser } from "./wiki/WikiBrowser";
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
  // The page tree is a slide-in drawer in a narrow window. Its button is in the
  // header, so whether it is open lives here, beside the button.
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
    }
  }, [status]);

  useEffect(() => {
    if (layoutMode !== "narrow") {
      setNavDrawerOpen(false);
    }
  }, [layoutMode]);

  useEffect(() => {
    if (!isHeaderMenuOpen) {
      return;
    }

    function handleDocumentPointerDown(event: PointerEvent) {
      if (!headerMenuRef.current?.contains(event.target as Node)) {
        setIsHeaderMenuOpen(false);
      }
    }

    document.addEventListener("pointerdown", handleDocumentPointerDown);
    return () => {
      document.removeEventListener("pointerdown", handleDocumentPointerDown);
    };
  }, [isHeaderMenuOpen]);

  const showNavToggle = layoutMode === "narrow" && status === "ready" && Boolean(host?.capabilities.pageTree);

  return (
    <LayoutModeContext.Provider value={layoutMode}>
    <main
      className="powerwiki-shell"
      data-layout={layoutMode}
      // Read by the browser checks (tools/pw) to report which build loaded.
      data-powerwiki-version={packageMetadata.version}
      ref={shellRef}
    >
      <header className="powerwiki-header">
        {showNavToggle ? (
          <button
            aria-controls="powerwiki-nav"
            aria-expanded={navDrawerOpen}
            aria-label={navDrawerOpen ? "Hide page tree" : "Show page tree"}
            className="powerwiki-header-icon-button powerwiki-nav-toggle"
            onClick={() => setNavDrawerOpen((open) => !open)}
            ref={navDrawerTriggerRef}
            type="button"
          >
            <MenuIcon />
          </button>
        ) : null}
        <div className="powerwiki-header-title">
          <h1 title={headerTitle}>{headerTitle}</h1>
        </div>
        <div className="powerwiki-header-right">
          {status === "ready" && host?.capabilities.search ? (
            <HeaderSearch compact={layoutMode === "narrow"} onQueryChange={setSearchQuery} query={searchQuery} />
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
        {pageByline ? <WikiPageByline {...pageByline} /> : null}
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
            onPageTitleChange={handlePageTitleChange}
            onSearchQueryChange={setSearchQuery}
            searchQuery={searchQuery}
          />
        ) : null
      )}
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
