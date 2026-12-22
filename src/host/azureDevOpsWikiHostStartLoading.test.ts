// AB#1983: what the first page waits on is asked for as soon as the SDK is
// ready, not after the app has rendered and asked for each in turn.

import { beforeEach, describe, expect, it, vi } from "vitest";

const getService = vi.fn();
const getAccessToken = vi.fn(() => Promise.resolve("token"));

vi.mock("azure-devops-extension-sdk", () => ({
  getService: (id: string) => getService(id),
  getAccessToken: () => getAccessToken(),
}));

const NAVIGATION_SERVICE = "ms.vss-features.host-navigation-service";
const LOCATION_SERVICE = "ms.vss-features.location-service";

const { AzureDevOpsWikiHost } = await import("./azureDevOpsWikiHost");
const { AzureDevOpsWikiRepositoryClient } = await import("../wiki/AzureDevOpsWikiRepositoryClient");

const CONTEXT = {
  organizationName: "org",
  projectName: "PowerWiki",
  projectId: "adf21ddb-12ae-4355-924a-8121484e984e",
  userDisplayName: "Test",
};

beforeEach(() => {
  getService.mockReset();
  getAccessToken.mockClear();
  getService.mockImplementation((id: string) =>
    Promise.resolve(
      id === LOCATION_SERVICE
        ? { getResourceAreaLocation: () => Promise.resolve(""), getServiceLocation: () => Promise.resolve("") }
        : { getHash: () => Promise.resolve(""), getQueryParams: () => Promise.resolve({}), onHashChanged: () => {} }
    )
  );
});

describe("starting to load", () => {
  it("asks for the navigation service, the wiki list and a token at once in the hub", () => {
    const prefetch = vi.spyOn(AzureDevOpsWikiRepositoryClient.prototype, "prefetchWikis").mockImplementation(() => {});
    const host = new AzureDevOpsWikiHost(CONTEXT, "hub");

    host.startLoading();

    expect(getService).toHaveBeenCalledWith(NAVIGATION_SERVICE);
    expect(prefetch).toHaveBeenCalledTimes(1);
    expect(getAccessToken).toHaveBeenCalledTimes(1);
    prefetch.mockRestore();
  });

  it("still never asks for the navigation service on the work item form", () => {
    const prefetch = vi.spyOn(AzureDevOpsWikiRepositoryClient.prototype, "prefetchWikis").mockImplementation(() => {});
    const host = new AzureDevOpsWikiHost(CONTEXT, "workItem");

    host.startLoading();

    expect(getService).not.toHaveBeenCalledWith(NAVIGATION_SERVICE);
    expect(prefetch).toHaveBeenCalledTimes(1);
    prefetch.mockRestore();
  });

  it("keys the kept wiki list and tree by organisation and project", () => {
    expect(new AzureDevOpsWikiHost(CONTEXT, "hub").navigationCacheKey).toBe(`org/${CONTEXT.projectId}`);
  });
});
