// A pull requests tile: a repository's pull requests, listed in PowerWiki,
// written as a comment with a link to the repository's pull requests page on
// the next line. The built-in wiki hides the comment and shows the link:
//
//   <!-- powerwiki: pullrequests repo="PowerWiki" status=active top=10 -->
//   [Pull requests in PowerWiki](https://dev.azure.com/org/project/_git/PowerWiki/pullrequests)
//
// Pure: parsing, the review state and the age text. The token rule is in
// dashboardPlugin.ts and the DOM side in pullRequestsRender.ts.

import { tokenizeDirectiveArgs } from "./queryChart";

export type PullRequestStatusFilter = "active" | "completed" | "abandoned" | "all";

export interface PullRequestsSpec {
  readonly repo: string;
  readonly status: PullRequestStatusFilter;
  readonly top: number;
}

/** A reviewer vote summed up for the list: the strongest vote wins, rejection first. */
export type PullRequestReview = "approved" | "approvedWithSuggestions" | "waitingForAuthor" | "rejected" | "none";

export interface PullRequestSummary {
  readonly id: number;
  readonly title: string;
  readonly author: string;
  /** ISO 8601 creation time. */
  readonly createdDate: string;
  readonly isDraft: boolean;
  readonly status: "active" | "completed" | "abandoned";
  readonly review: PullRequestReview;
  /** The pull request in Azure Repos. */
  readonly url?: string;
}

/** What a host returns for a pull requests tile. */
export interface PullRequestList {
  readonly repository: string;
  readonly items: readonly PullRequestSummary[];
  /** The repository's pull requests page. */
  readonly nativeUrl?: string;
}

export type PullRequestsParseResult = { ok: true; spec: PullRequestsSpec } | { ok: false; error: string };

export const DEFAULT_PULL_REQUESTS_TOP = 10;
export const MIN_PULL_REQUESTS_TOP = 1;
export const MAX_PULL_REQUESTS_TOP = 50;
const STATUSES: readonly PullRequestStatusFilter[] = ["active", "completed", "abandoned", "all"];

// A Git repository name: no control characters, no slashes, and not a path
// trick. Azure Repos allows most other characters, spaces included.
// eslint-disable-next-line no-control-regex
const REPOSITORY_NAME = /^(?!\.{1,2}$)[^\u0000-\u001f\u007f/\\?#%]{1,64}$/;

export function isRepositoryName(value: string): boolean {
  return REPOSITORY_NAME.test(value);
}

/** Parses a pull requests marker's parameters (everything after `pullrequests`). */
export function parsePullRequestsArgs(text: string): PullRequestsParseResult {
  const tokens = tokenizeDirectiveArgs(text.trim());
  if (!tokens.ok) {
    return tokens;
  }

  let repo: string | undefined;
  let status: PullRequestStatusFilter = "active";
  let top = DEFAULT_PULL_REQUESTS_TOP;
  const seen = new Set<string>();

  for (const token of tokens.values) {
    if (token.key === undefined) {
      return { ok: false, error: `Unexpected "${token.value}". Parameters are written name=value.` };
    }
    const key = token.key.toLowerCase();
    if (key !== "repo" && key !== "status" && key !== "top") {
      return { ok: false, error: `Unknown parameter "${token.key}". Use repo, status, top or span.` };
    }
    if (seen.has(key)) {
      return { ok: false, error: `The parameter "${token.key}" is given twice.` };
    }
    seen.add(key);

    if (key === "repo") {
      const value = token.value.trim();
      if (!isRepositoryName(value)) {
        return { ok: false, error: `"${token.value}" is not a repository name.` };
      }
      repo = value;
    } else if (key === "status") {
      const value = token.value.toLowerCase() as PullRequestStatusFilter;
      if (!STATUSES.includes(value)) {
        return { ok: false, error: `Unknown status "${token.value}". Use active, completed, abandoned or all.` };
      }
      status = value;
    } else {
      const value = Number(token.value);
      if (!/^\d+$/.test(token.value) || value < MIN_PULL_REQUESTS_TOP || value > MAX_PULL_REQUESTS_TOP) {
        return {
          ok: false,
          error: `top must be a whole number from ${MIN_PULL_REQUESTS_TOP} to ${MAX_PULL_REQUESTS_TOP}.`,
        };
      }
      top = value;
    }
  }

  if (!repo) {
    return { ok: false, error: 'Name the repository: repo="Name".' };
  }
  return { ok: true, spec: { repo, status, top } };
}

/**
 * Sums up reviewer votes as Azure Repos does in its list: a rejection or a
 * "waiting for author" outweighs approvals. Votes are 10 (approved), 5
 * (approved with suggestions), 0, -5 (waiting for author) and -10 (rejected).
 */
export function summariseReviewVotes(votes: readonly number[]): PullRequestReview {
  if (votes.some((vote) => vote <= -10)) {
    return "rejected";
  }
  if (votes.some((vote) => vote < 0)) {
    return "waitingForAuthor";
  }
  if (votes.some((vote) => vote > 0 && vote < 10)) {
    return "approvedWithSuggestions";
  }
  if (votes.some((vote) => vote >= 10)) {
    return "approved";
  }
  return "none";
}

/** The state shown beside a pull request: draft, closed, or its review. */
export function pullRequestStateLabel(item: Pick<PullRequestSummary, "isDraft" | "status" | "review">): string {
  if (item.status === "completed") {
    return "Completed";
  }
  if (item.status === "abandoned") {
    return "Abandoned";
  }
  if (item.isDraft) {
    return "Draft";
  }
  switch (item.review) {
    case "approved":
      return "Approved";
    case "approvedWithSuggestions":
      return "Approved with suggestions";
    case "waitingForAuthor":
      return "Waiting for author";
    case "rejected":
      return "Rejected";
    default:
      return "No votes yet";
  }
}

/** "just now", "5 minutes", "3 hours", "2 days", "4 months", "1 year": how long ago it was created. */
export function formatPullRequestAge(createdDate: string, now: Date): string {
  const created = Date.parse(createdDate);
  if (!Number.isFinite(created)) {
    return "";
  }
  const minutes = Math.max(0, Math.floor((now.getTime() - created) / 60_000));
  if (minutes < 1) {
    return "just now";
  }
  const unit = (value: number, name: string) => `${value} ${name}${value === 1 ? "" : "s"} ago`;
  if (minutes < 60) {
    return unit(minutes, "minute");
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return unit(hours, "hour");
  }
  const days = Math.floor(hours / 24);
  if (days < 31) {
    return unit(days, "day");
  }
  const months = Math.floor(days / 30.44);
  if (months < 12) {
    return unit(Math.max(1, months), "month");
  }
  return unit(Math.floor(days / 365.25), "year");
}

export function pullRequestsStatusText(status: PullRequestStatusFilter): string {
  return status === "all" ? "" : status;
}
