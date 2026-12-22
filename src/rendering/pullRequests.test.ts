import { describe, expect, it } from "vitest";

import { formatPullRequestAge, parsePullRequestsArgs, pullRequestStateLabel, summariseReviewVotes } from "./pullRequests";

describe("pull requests parameters", () => {
  it("reads repo, status and top", () => {
    expect(parsePullRequestsArgs('repo="Power Wiki" status=Completed top=5')).toEqual({
      ok: true,
      spec: { repo: "Power Wiki", status: "completed", top: 5 },
    });
    expect(parsePullRequestsArgs("repo=PowerWiki")).toEqual({ ok: true, spec: { repo: "PowerWiki", status: "active", top: 10 } });
  });

  it.each([
    ["", "Name the repository"],
    ["repo=a/b", "is not a repository name"],
    ["repo=..", "is not a repository name"],
    ["repo=x status=merged", 'Unknown status "merged"'],
    ["repo=x top=0", "top must be a whole number from 1 to 50"],
    ["repo=x top=51", "top must be a whole number from 1 to 50"],
    ["repo=x branch=main", 'Unknown parameter "branch"'],
    ["repo=x repo=y", "given twice"],
  ])("rejects %s", (text, message) => {
    const result = parsePullRequestsArgs(text);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toContain(message);
  });
});

describe("pull request review state", () => {
  it.each([
    [[], "none"],
    [[0, 0], "none"],
    [[10], "approved"],
    [[10, 5], "approvedWithSuggestions"],
    [[10, -5], "waitingForAuthor"],
    [[10, -5, -10], "rejected"],
  ] as const)("%o is %s", (votes, review) => {
    expect(summariseReviewVotes(votes)).toBe(review);
  });

  it("labels draft and closed pull requests before their votes", () => {
    expect(pullRequestStateLabel({ isDraft: true, status: "active", review: "approved" })).toBe("Draft");
    expect(pullRequestStateLabel({ isDraft: false, status: "completed", review: "none" })).toBe("Completed");
    expect(pullRequestStateLabel({ isDraft: false, status: "abandoned", review: "none" })).toBe("Abandoned");
    expect(pullRequestStateLabel({ isDraft: false, status: "active", review: "waitingForAuthor" })).toBe("Waiting for author");
    expect(pullRequestStateLabel({ isDraft: false, status: "active", review: "none" })).toBe("No votes yet");
  });
});

describe("pull request age", () => {
  const now = new Date("2026-12-22T12:00:00Z");
  it.each([
    ["2026-12-22T11:59:40Z", "just now"],
    ["2026-12-22T11:59:00Z", "1 minute ago"],
    ["2026-12-22T09:00:00Z", "3 hours ago"],
    ["2026-12-21T12:00:00Z", "1 day ago"],
    ["2026-10-22T12:00:00Z", "2 months ago"],
    ["2024-12-01T12:00:00Z", "2 years ago"],
    ["2026-12-23T12:00:00Z", "just now"],
    ["not a date", ""],
  ])("%s is %s", (created, age) => {
    expect(formatPullRequestAge(created, now)).toBe(age);
  });
});
