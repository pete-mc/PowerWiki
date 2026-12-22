// Which surfaces are allowed to write the browser's URL.
//
// The host navigation service writes the *top page's* URL, not the extension
// iframe's, and Azure DevOps keeps the open work item dialog in that same URL
// (`...?workitem=601` for an item opened from a backlog or board). A hash
// written from the work item form is therefore a route change, and a route
// change dismisses the dialog the user is reading — which presented as the tab
// randomly closing the work item.
//
// Nothing in the types says any of that, and the failure is silent and remote
// from its cause, so the rule is pinned here rather than left to the comment.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getService = vi.fn();

vi.mock("azure-devops-extension-sdk", () => ({
  getService: (id: string) => getService(id),
}));

const NAVIGATION_SERVICE = "ms.vss-features.host-navigation-service";
const LOCATION_SERVICE = "ms.vss-features.location-service";

const { AzureDevOpsWikiHost, buildAzureDevOpsHubUrl, collectionUriFromAssetUrl, HASH_POLL_MS, withQueryRoute } = await import("./azureDevOpsWikiHost");

const CONTEXT = {
  organizationName: "org",
  projectName: "PowerWiki",
  projectId: "adf21ddb-12ae-4355-924a-8121484e984e",
  userDisplayName: "Test",
};

const navigationService = {
  getHash: () => Promise.resolve("/From the hash"),
  getQueryParams: () => Promise.resolve({}),
  setHash: () => {},
  setQueryParams: () => {},
  onHashChanged: () => {},
  setDocumentTitle: () => {},
};

beforeEach(() => {
  getService.mockReset();
  // The constructor builds several REST clients, and each one resolves its
  // resource area through the location service before anything here runs. It is
  // stubbed so those lookups settle quietly instead of surfacing as unhandled
  // rejections that have nothing to do with what is being tested.
  getService.mockImplementation((id: string) =>
    Promise.resolve(id === LOCATION_SERVICE ? { getResourceAreaLocation: () => Promise.resolve(""), getServiceLocation: () => Promise.resolve("") } : navigationService)
  );
});

/** Whether the top page's route handle was ever asked for. */
const askedForNavigation = () => getService.mock.calls.some(([id]) => id === NAVIGATION_SERVICE);

describe("the host navigation service", () => {
  it("is used in the hub, which owns the page it is rendered on", async () => {
    const host = new AzureDevOpsWikiHost(CONTEXT, "hub");

    expect(await (await host.getNavigation())?.getHash()).toBe("/From the hash");
  });

  it("is declined on the work item form, whose URL belongs to the dialog", async () => {
    const host = new AzureDevOpsWikiHost(CONTEXT, "workItem");

    expect(await host.getNavigation()).toBeUndefined();
  });

  it("does not even ask the host for it there", async () => {
    const host = new AzureDevOpsWikiHost(CONTEXT, "workItem");
    await host.getNavigation();

    // Asking and discarding would still be wrong: the service is a handle to the
    // top page's route, and nothing on this surface should be holding one.
    expect(askedForNavigation()).toBe(false);
  });

  it("asks for it in the hub, so the check above cannot pass vacuously", async () => {
    const host = new AzureDevOpsWikiHost(CONTEXT, "hub");
    await host.getNavigation();

    expect(askedForNavigation()).toBe(true);
  });
});

describe("a navigation service that is slow to arrive", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is waited for well past three seconds, because it holds the deep link", async () => {
    vi.useFakeTimers();
    let deliver: (service: unknown) => void = () => {};
    getService.mockImplementation((id: string) =>
      id === NAVIGATION_SERVICE
        ? new Promise((resolve) => {
            deliver = resolve;
          })
        : Promise.resolve({ getResourceAreaLocation: () => Promise.resolve(""), getServiceLocation: () => Promise.resolve("") })
    );
    const host = new AzureDevOpsWikiHost(CONTEXT, "hub");
    const pending = host.getNavigation();

    await vi.advanceTimersByTimeAsync(8000);
    deliver(navigationService);

    expect(await (await pending)?.getHash()).toBe("/From the hash");
  });

  it("is picked up by a second request after the first gave up, without asking the host again", async () => {
    vi.useFakeTimers();
    let deliver: (service: unknown) => void = () => {};
    getService.mockImplementation((id: string) =>
      id === NAVIGATION_SERVICE
        ? new Promise((resolve) => {
            deliver = resolve;
          })
        : Promise.resolve({ getResourceAreaLocation: () => Promise.resolve(""), getServiceLocation: () => Promise.resolve("") })
    );
    const host = new AzureDevOpsWikiHost(CONTEXT, "hub");
    const first = host.getNavigation();
    await vi.advanceTimersByTimeAsync(60000);
    expect(await first).toBeUndefined();

    const second = host.getNavigation();
    deliver(navigationService);

    expect(await (await second)?.getHash()).toBe("/From the hash");
    expect(getService.mock.calls.filter(([id]) => id === NAVIGATION_SERVICE)).toHaveLength(1);
  });
});

describe("content search host selection", () => {
  it("keeps Services full-text search available", () => {
    const host = new AzureDevOpsWikiHost({ ...CONTEXT, organizationIsHosted: true }, "hub");

    expect(host.searchContent).toBeTypeOf("function");
    expect(host.contentSearchUnavailableReason).toBeUndefined();
  });

  it("uses the collection-local full-text endpoint on Azure DevOps Server", () => {
    const host = new AzureDevOpsWikiHost({ ...CONTEXT, organizationIsHosted: false, collectionUri: "http://server/DefaultCollection/" }, "hub");

    expect(host.searchContent).toBeTypeOf("function");
    expect(host.contentSearchUnavailableReason).toBeUndefined();
  });

  it("treats an older Server host that omits isHosted as Server", () => {
    const host = new AzureDevOpsWikiHost({ ...CONTEXT, collectionUri: "http://server/DefaultCollection/" }, "hub");

    expect(host.searchContent).toBeTypeOf("function");
    expect(host.contentSearchUnavailableReason).toBeUndefined();
  });
});

describe("Server collection URI", () => {
  it("keeps a Server virtual directory while removing the extension asset path", () => {
    expect(
      collectionUriFromAssetUrl(
        "http://server/tfs/DefaultCollection/_apis/public/gallery/publisher/powerwiki/assetbyname/index.html",
        "DefaultCollection"
      )
    ).toBe("http://server/tfs/DefaultCollection/");
  });

  it("uses the embedding hub page when an asset is served from the site root", () => {
    expect(
      collectionUriFromAssetUrl(
        "http://server/_apis/public/gallery/publisher/powerwiki/assetbyname/dist/powerwiki.html",
        "DefaultCollection",
        "http://server/tfs/DefaultCollection/project/_apps/hub/publisher.powerwiki.wiki"
      )
    ).toBe("http://server/tfs/DefaultCollection/");
  });

  it("does not guess a Server collection path when a root-served asset has no referrer", () => {
    expect(
      collectionUriFromAssetUrl(
        "http://server/_apis/public/gallery/publisher/powerwiki/assetbyname/dist/powerwiki.html",
        "DefaultCollection"
      )
    ).toBeUndefined();
  });
});

describe("Azure DevOps hub URLs", () => {
  it("uses the Services host for a work-item link", () => {
    expect(
      buildAzureDevOpsHubUrl({ ...CONTEXT, organizationIsHosted: true }, "_workitems/edit/42/")
    ).toBe("https://dev.azure.com/org/PowerWiki/_workitems/edit/42/");
  });

  it("uses the Server collection URI for a native query link", () => {
    expect(
      buildAzureDevOpsHubUrl(
        { ...CONTEXT, organizationIsHosted: false, collectionUri: "http://server/tfs/DefaultCollection/" },
        "_queries/query/shared%2F123/"
      )
    ).toBe("http://server/tfs/DefaultCollection/PowerWiki/_queries/query/shared%2F123/");
  });

  it("omits Server links when the collection URI is unavailable", () => {
    expect(buildAzureDevOpsHubUrl({ ...CONTEXT, organizationIsHosted: false }, "_workitems/edit/42/")).toBeUndefined();
  });
});

// A shareable link carries its route in the query as well as the hash, because
// signing in to Azure DevOps keeps the query and drops the hash. Without this,
// a link opened in a browser with no session showed the wiki's home page.
describe("a route carried in the query", () => {
  function service(query: Record<string, string>, hash = "") {
    return {
      ...navigationService,
      getHash: vi.fn(() => Promise.resolve(hash)),
      getQueryParams: vi.fn(() => Promise.resolve(query)),
      setQueryParams: vi.fn(),
    } as any;
  }

  it("wins over the hash, which sign-in may have replaced with its own", async () => {
    const host = service({ route: "/Ecosystem/Power-Pages-Sites" }, "ctx=eyJTaWduSW4");

    expect(await withQueryRoute(host).getHash()).toBe("/Ecosystem/Power-Pages-Sites");
  });

  it("wins when the hash is empty, as it can be after sign-in", async () => {
    const host = service({ route: "/Home/Child" }, "");

    expect(await withQueryRoute(host).getHash()).toBe("/Home/Child");
  });

  it("loses to a route in the hash, which is the page on screen", async () => {
    // Someone edited the hash by hand; the query has not caught up yet.
    const host = service({ route: "/Old page" }, "/New page");

    expect(await withQueryRoute(host).getHash()).toBe("/New page");
  });

  it("is left in place when read, so the address bar stays shareable", async () => {
    const host = service({ route: "/Home" });
    await withQueryRoute(host).getHash();

    expect(host.setQueryParams).not.toHaveBeenCalled();
  });

  it("falls back to the hash when there is none", async () => {
    const host = service({}, "/From the hash");

    expect(await withQueryRoute(host).getHash()).toBe("/From the hash");
    expect(host.setQueryParams).not.toHaveBeenCalled();
  });

  // GitHub feedback: a URL copied from the address bar opened the home page in a
  // browser that was not signed in yet. It held the route only in the hash.
  it("is written with every navigation, so a copied address-bar URL survives sign-in", async () => {
    const host = { ...service({}), setHash: vi.fn() };
    await withQueryRoute(host).setHash("/Guides/Diagrams");

    expect(host.setHash).toHaveBeenCalledWith("/Guides/Diagrams");
    expect(host.setQueryParams).toHaveBeenCalledWith({ route: "/Guides/Diagrams" });
  });

  it("keeps the heading anchor in the query copy too", async () => {
    const host = { ...service({}), setHash: vi.fn() };
    await withQueryRoute(host).setHash("Guides/Diagrams&anchor=sequence");

    expect(host.setQueryParams).toHaveBeenCalledWith({ route: "/Guides/Diagrams&anchor=sequence" });
  });

  it("still sets the hash when the host refuses the query", async () => {
    const host = {
      ...service({}),
      setHash: vi.fn(),
      setQueryParams: vi.fn(() => {
        throw new Error("no");
      }),
    };
    await withQueryRoute(host).setHash("/Home");

    expect(host.setHash).toHaveBeenCalledWith("/Home");
  });

  it("falls back to the hash when the host cannot read the query", async () => {
    const host = { ...service({}, "/From the hash"), getQueryParams: undefined };

    expect(await withQueryRoute(host).getHash()).toBe("/From the hash");
  });
});

// Measured on Services: once the route is in the query as well as the hash,
// Back and Forward change both, and Azure DevOps stops calling onHashChanged.
// The address moved and the page did not. The hub polls the hash to make up
// for it, and must neither miss a change nor invent one.
describe("Back and Forward with the route in the query", () => {
  function hub(initial: string) {
    let current = initial;
    let hostListener: ((hash: string) => void) | undefined;
    const pending: Array<(hash: string) => void> = [];
    let deferReads = false;
    const service = {
      ...navigationService,
      getHash: vi.fn(() =>
        deferReads ? new Promise<string>((resolve) => pending.push(resolve)) : Promise.resolve(current)
      ),
      getQueryParams: vi.fn(() => Promise.resolve({})),
      setHash: vi.fn((hash: string) => {
        current = hash;
      }),
      setQueryParams: vi.fn(),
      onHashChanged: vi.fn((listener: (hash: string) => void) => {
        hostListener = listener;
      }),
    } as any;
    return {
      service,
      /** The browser moves the address without telling the extension (Back). */
      back(to: string) {
        current = to;
      },
      /** The host does report a change (a hash-only edit, say). */
      hostReports(to: string) {
        current = to;
        hostListener?.(to);
      },
      deferReads(on: boolean) {
        deferReads = on;
      },
      /** Answers the oldest deferred read with what the hash was when asked. */
      answer(hash: string) {
        pending.shift()?.(hash);
      },
    };
  }

  const tick = async (ms = HASH_POLL_MS) => {
    await vi.advanceTimersByTimeAsync(ms);
  };

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("follows Back when the host does not report it", async () => {
    const h = hub("/Home");
    const navigation = withQueryRoute(h.service);
    const changed = vi.fn();
    navigation.onHashChanged(changed);
    await navigation.setHash("/PowerWiki%20Showcase");

    h.back("/Home");
    await tick();

    expect(changed).toHaveBeenCalledWith("/Home");
  });

  it("does not report its own navigation back to the app", async () => {
    const h = hub("/Home");
    const navigation = withQueryRoute(h.service);
    const changed = vi.fn();
    navigation.onHashChanged(changed);

    await navigation.setHash("/Guides");
    await tick(HASH_POLL_MS * 4);

    expect(changed).not.toHaveBeenCalled();
  });

  it("reports a change once when both the host and the poll see it", async () => {
    const h = hub("/Home");
    const navigation = withQueryRoute(h.service);
    const changed = vi.fn();
    navigation.onHashChanged(changed);
    await navigation.getHash();

    h.hostReports("/Guides");
    await tick(HASH_POLL_MS * 3);

    expect(changed).toHaveBeenCalledTimes(1);
    expect(changed).toHaveBeenCalledWith("/Guides");
  });

  it("drops a poll that was in flight across a navigation, so it cannot undo it", async () => {
    const h = hub("/Home");
    const navigation = withQueryRoute(h.service);
    const changed = vi.fn();
    navigation.onHashChanged(changed);
    await navigation.getHash();

    h.deferReads(true);
    await tick(); // a poll asks while the page is still /Home ...
    await navigation.setHash("/Guides"); // ... the user moves on ...
    h.answer("/Home"); // ... and the stale answer arrives.
    await tick(0);

    expect(changed).not.toHaveBeenCalled();
  });

  it("brings the query into line with a hash changed outside PowerWiki", async () => {
    const h = hub("/Home");
    const navigation = withQueryRoute(h.service);
    navigation.onHashChanged(vi.fn());
    await navigation.getHash();

    h.hostReports("/Guides"); // the hash edited by hand in the address bar
    await tick(0);

    expect(h.service.setQueryParams).toHaveBeenLastCalledWith({ route: "/Guides" });
  });

  it("does not take the host's own spelling of the page on screen for a navigation", async () => {
    const h = hub("/Home");
    const navigation = withQueryRoute(h.service);
    const changed = vi.fn();
    navigation.onHashChanged(changed);
    await navigation.setHash("/C%2B%2B%20tips-1");
    h.service.setQueryParams.mockClear();

    // The host hands the hash back decoded, or with the escaped plus read as a space.
    h.back("/C++ tips-1");
    await tick();
    h.back("/C   tips-1");
    await tick();

    expect(changed).not.toHaveBeenCalled();
    expect(h.service.setQueryParams).not.toHaveBeenCalled();
  });

  it("still follows Back to a page whose name differs by more than escaping", async () => {
    const h = hub("/Home");
    const navigation = withQueryRoute(h.service);
    const changed = vi.fn();
    navigation.onHashChanged(changed);
    await navigation.setHash("/C%2B%2B%20tips");

    h.back("/C%23%20tips");
    await tick();

    expect(changed).toHaveBeenCalledWith("/C%23%20tips");
  });

  it("does not poll while the page is hidden", async () => {
    const h = hub("/Home");
    const navigation = withQueryRoute(h.service);
    navigation.onHashChanged(vi.fn());
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    h.service.getHash.mockClear();

    await tick(HASH_POLL_MS * 4);

    expect(h.service.getHash).not.toHaveBeenCalled();
    visibility.mockRestore();
  });
});
