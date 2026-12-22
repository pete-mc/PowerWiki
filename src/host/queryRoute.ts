// The hub's route, kept in the address bar's query as well as its hash (see
// withQueryRoute). Separate from the hub host so the sandbox can put the same
// reading of the address behind its imitation of a slow host navigation service
// (`?hubNav=` in src/sandbox/main.tsx) without loading the Azure DevOps SDK.

import type { IHostNavigationService } from "azure-devops-extension-api";

import { HUB_ROUTE_PARAM } from "../app/wiki/wikiHeadingLink";
import type { WikiHostNavigation } from "./WikiHost";

/**
 * The host route, kept in the query (`HUB_ROUTE_PARAM`) as well as the hash.
 *
 * Signing in to Azure DevOps drops the hash and keeps the query, so a link
 * opened in a browser with no session only reaches the right page through the
 * query. Copy link has always written both; writing both on every navigation as
 * well means the URL in the address bar - what people actually copy - survives
 * sign-in too. Before, that URL held the route only in the hash and opened the
 * wiki's home page the first time in a session.
 *
 * Reading prefers a route in the hash, because that is the page on screen: the
 * query can only lag it (someone editing the hash by hand), never lead it. The
 * query route is used when the hash holds none - after sign-in it holds
 * `ctx=...` or nothing.
 *
 * The cost, measured on Services: when Back or Forward changes the query as well
 * as the hash, Azure DevOps no longer calls `onHashChanged`. The address changes
 * and the page does not. So while the page is visible the hash is also polled
 * (`HASH_POLL_MS`), and a change nobody reported is delivered as if it had been.
 * Each change is delivered once, whichever source sees it first, and a poll
 * that was in flight across one of our own `setHash` calls is discarded, so it
 * cannot pull the user back to the page they just left.
 *
 * Exported for tests.
 */
export function withQueryRoute(service: IHostNavigationService): WikiHostNavigation {
  // The hash as last set, read or delivered; compared without the `#`.
  let knownHash: string | undefined;
  // Bumped on every setHash, so a poll can tell it raced one.
  let generation = 0;

  return {
    async getHash() {
      const hash = await service.getHash();
      knownHash = hash;
      if (isRouteHash(hash)) {
        return hash;
      }
      const params = await Promise.resolve(service.getQueryParams?.()).catch(() => undefined);
      return params?.[HUB_ROUTE_PARAM] || hash;
    },
    async setHash(hash) {
      generation += 1;
      knownHash = hash;
      service.setHash(hash);
      writeQueryRoute(service, hash);
    },
    onHashChanged(callback) {
      const deliver = (hash: string) => {
        if (sameHash(hash, knownHash)) {
          return;
        }
        knownHash = hash;
        // A hash changed outside PowerWiki (edited by hand, say) leaves the
        // query on the previous page, and a URL copied then would open that
        // page after sign-in. Bring the query into line; it replaces the
        // current history entry's query and adds no entry.
        if (isRouteHash(hash)) {
          writeQueryRoute(service, hash);
        }
        callback(hash);
      };
      service.onHashChanged(deliver);

      let polling = false;
      setInterval(() => {
        if (polling || document.visibilityState === "hidden") {
          return;
        }
        polling = true;
        const started = generation;
        Promise.resolve(service.getHash())
          .then((hash) => {
            if (generation === started) {
              deliver(hash);
            }
          })
          .catch(() => {
            // The next tick tries again.
          })
          .finally(() => {
            polling = false;
          });
      }, HASH_POLL_MS);
    },
    setDocumentTitle: (title) => service.setDocumentTitle(title)
  };
}

/**
 * How often the hub re-reads the host hash while visible (see `withQueryRoute`).
 * Short enough that Back feels immediate; one cheap message to the host each.
 */
export const HASH_POLL_MS = 500;

function writeQueryRoute(service: IHostNavigationService, hash: string): void {
  const route = hash.replace(/^#/, "");
  try {
    service.setQueryParams({ [HUB_ROUTE_PARAM]: route.startsWith("/") ? route : `/${route}` });
  } catch {
    // The hash is set, so the page and in-session links are right; only a
    // copied URL opened before signing in would miss the page.
  }
}

/**
 * Whether two hashes name the same route, however each is escaped.
 *
 * The host does not hand a hash back exactly as it was set: it may decode it,
 * and it reads a raw `+` as a space. Compared as strings, the poll took the
 * host's spelling of the page on screen for a navigation, went to the path it
 * spelled (for "C++ tips", a page that does not exist) and rewrote `?route=` to
 * match. So both sides are decoded, and `+` is treated as the space the host
 * makes of it, before comparing.
 */
function sameHash(a: string | undefined, b: string | undefined): boolean {
  return routeKey(a) === routeKey(b);
}

function routeKey(value: string | undefined): string {
  const raw = (value ?? "").replace(/^#/, "").replace(/\+/g, " ");
  try {
    return decodeURIComponent(raw).replace(/\+/g, " ");
  } catch {
    return raw;
  }
}

/** A PowerWiki route (`/Page`, `/wikis/...`), not empty or sign-in's `ctx=...`. */
function isRouteHash(hash: string | undefined): hash is string {
  return typeof hash === "string" && hash.replace(/^#/, "").startsWith("/");
}
