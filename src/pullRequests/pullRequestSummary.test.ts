import { describe, expect, it } from "vitest";

import { toPullRequestSummary } from "./pullRequestSummary";

describe("pull request summaries", () => {
  it("maps a Git REST pull request", () => {
    expect(
      toPullRequestSummary(
        {
          pullRequestId: 42,
          title: "Add dashboards",
          createdBy: { displayName: "Ada Lovelace" },
          creationDate: new Date("2026-12-20T10:00:00Z"),
          isDraft: false,
          status: 1,
          reviewers: [{ vote: 10 }, { vote: 0 }],
        },
        "https://dev.azure.com/org/project/_git/PowerWiki/"
      )
    ).toEqual({
      id: 42,
      title: "Add dashboards",
      author: "Ada Lovelace",
      createdDate: "2026-12-20T10:00:00.000Z",
      isDraft: false,
      status: "active",
      review: "approved",
      url: "https://dev.azure.com/org/project/_git/PowerWiki/pullrequest/42",
    });
  });

  it("reads closed states and drafts, and skips a pull request without an id", () => {
    expect(toPullRequestSummary({ pullRequestId: 1, status: 3 })?.status).toBe("completed");
    expect(toPullRequestSummary({ pullRequestId: 1, status: 2 })?.status).toBe("abandoned");
    expect(toPullRequestSummary({ pullRequestId: 1, isDraft: true })).toMatchObject({ isDraft: true, url: undefined });
    expect(toPullRequestSummary({ title: "No id" })).toBeUndefined();
  });
});
