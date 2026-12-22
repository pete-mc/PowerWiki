import { describe, expect, it } from "vitest";

import {
  ASSISTANT_SETUPS,
  authAddCommand,
  examplePrompts,
  organizationUrl,
} from "./aiSetupContent";

describe("organizationUrl", () => {
  it("uses the dev.azure.com address for a cloud organization", () => {
    expect(
      organizationUrl({
        organizationIsHosted: true,
        organizationName: "contoso",
        collectionUri: "https://contoso.visualstudio.com/",
      })
    ).toBe("https://dev.azure.com/contoso");
  });

  it("keeps a Server collection URI, virtual directory included", () => {
    expect(
      organizationUrl({
        organizationIsHosted: false,
        organizationName: "DefaultCollection",
        collectionUri: "https://devops.example.local/tfs/DefaultCollection/",
      })
    ).toBe("https://devops.example.local/tfs/DefaultCollection");
  });

  it("reports nothing when the host knows neither", () => {
    expect(organizationUrl({})).toBeUndefined();
  });
});

describe("authAddCommand", () => {
  it("fills in this organization and project", () => {
    expect(authAddCommand({ organizationUrl: "https://dev.azure.com/contoso", projectName: "Docs" })).toBe(
      "npx -y powerwiki-mcp auth add https://dev.azure.com/contoso --project Docs"
    );
  });

  it("quotes a project name with spaces", () => {
    expect(authAddCommand({ organizationUrl: "https://dev.azure.com/contoso", projectName: "Team Docs" })).toBe(
      'npx -y powerwiki-mcp auth add https://dev.azure.com/contoso --project "Team Docs"'
    );
  });

  it("shows placeholders when the host cannot say", () => {
    expect(authAddCommand({})).toBe(
      "npx -y powerwiki-mcp auth add https://dev.azure.com/<organization> --project <project>"
    );
  });
});

describe("assistant setups", () => {
  it("gives valid JSON for the clients configured by file", () => {
    for (const setup of ASSISTANT_SETUPS.filter((entry) => entry.language === "json")) {
      expect(() => JSON.parse(setup.code)).not.toThrow();
    }
  });

  it("installs the skills for Claude Code and Codex", () => {
    const byId = new Map(ASSISTANT_SETUPS.map((setup) => [setup.id, setup.code]));
    expect(byId.get("claude-code")).toContain("install-skills");
    expect(byId.get("codex")).toContain("install-skills --for codex");
  });
});

describe("examplePrompts", () => {
  it("points at the open page's link", () => {
    const prompts = examplePrompts({ pageLink: "https://dev.azure.com/contoso/Docs/_apps/hub/x#/Runbook" });
    expect(prompts[0]).toContain("https://dev.azure.com/contoso/Docs/_apps/hub/x#/Runbook");
  });

  it("names the page when there is no link", () => {
    expect(examplePrompts({ pageTitle: "Runbook" })[0]).toContain('the "Runbook" page');
  });
});
