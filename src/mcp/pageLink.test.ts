// @vitest-environment node
import { describe, expect, it } from "vitest";

import { buildHubPageUrl } from "../app/wiki/wikiHeadingLink";
import { parsePageLink } from "./pageLink";

describe("parsePageLink", () => {
  it("reads a built-in wiki link with a page id", () => {
    expect(
      parsePageLink("https://dev.azure.com/Contoso/My%20Project/_wiki/wikis/My-Project.wiki/42/Getting-Started?anchor=setup")
    ).toEqual({
      collectionUrl: "https://dev.azure.com/contoso",
      project: "My Project",
      wiki: "My-Project.wiki",
      pageId: 42,
      path: undefined,
      anchor: "setup"
    });
  });

  it("reads the pagePath query form", () => {
    const target = parsePageLink("https://dev.azure.com/contoso/Docs/_wiki/wikis/Docs.wiki?pagePath=%2FTeam%2FOnboarding");
    expect(target?.path).toBe("/Team/Onboarding");
    expect(target?.pageId).toBeUndefined();
  });

  it("maps legacy visualstudio.com links to dev.azure.com", () => {
    expect(parsePageLink("https://contoso.visualstudio.com/Docs/_wiki/wikis/Docs.wiki/7/Home")?.collectionUrl).toBe(
      "https://dev.azure.com/contoso"
    );
  });

  it("keeps an Azure DevOps Server collection path", () => {
    const target = parsePageLink("https://devops.example.local/tfs/DefaultCollection/Docs/_wiki/wikis/Docs.wiki/3/Home");
    expect(target?.collectionUrl).toBe("https://devops.example.local/tfs/DefaultCollection");
    expect(target?.project).toBe("Docs");
    expect(target?.pageId).toBe(3);
  });

  it("reads the links PowerWiki's own Copy link builds", () => {
    const url = buildHubPageUrl(
      { organizationName: "contoso", projectName: "Docs", organizationIsHosted: true, contributionId: "pub.ext.hub" },
      "/wikis/Docs.wiki/Team/On%20boarding",
      "intro"
    );
    expect(parsePageLink(url ?? "")).toMatchObject({ project: "Docs", wiki: "Docs.wiki", path: "/Team/On boarding", anchor: "intro" });
  });

  it("reads PowerWiki hub links with a wiki id or no wiki", () => {
    expect(parsePageLink("https://dev.azure.com/contoso/Docs/_apps/hub/pub.ext.hub#abc-123:/Team/Plan")).toMatchObject({
      wiki: "abc-123",
      path: "/Team/Plan"
    });
    const bare = parsePageLink("https://dev.azure.com/contoso/Docs/_apps/hub/pub.ext.hub?route=/Home");
    expect(bare?.path).toBe("/Home");
    expect(bare?.wiki).toBeUndefined();
  });

  it("rejects links that are not wiki links", () => {
    expect(parsePageLink("not a url")).toBeUndefined();
    expect(parsePageLink("https://dev.azure.com/contoso/Docs/_git/repo")).toBeUndefined();
    expect(parsePageLink("https://example.com/")).toBeUndefined();
  });
});
