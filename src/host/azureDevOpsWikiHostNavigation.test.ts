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

import { beforeEach, describe, expect, it, vi } from "vitest";

const getService = vi.fn();

vi.mock("azure-devops-extension-sdk", () => ({
  getService: (id: string) => getService(id),
}));

const NAVIGATION_SERVICE = "ms.vss-features.host-navigation-service";
const LOCATION_SERVICE = "ms.vss-features.location-service";

const { AzureDevOpsWikiHost, buildAzureDevOpsHubUrl, collectionUriFromAssetUrl, withQueryRoute } = await import("./azureDevOpsWikiHost");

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
