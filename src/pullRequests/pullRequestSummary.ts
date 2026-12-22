// Turns the Git REST API's pull requests into the summaries a dashboard's pull
// requests widget lists. Pure, so the mapping is tested without the SDK; the
// client is AzureDevOpsPullRequestClient.ts.

import { summariseReviewVotes, type PullRequestStatusFilter, type PullRequestSummary } from "../rendering/pullRequests";

/** The parts of a GitPullRequest the widget reads. */
export interface GitPullRequestLike {
  readonly pullRequestId?: number;
  readonly title?: string;
  readonly createdBy?: { readonly displayName?: string };
  readonly creationDate?: Date | string;
  readonly isDraft?: boolean;
  /** PullRequestStatus: 1 active, 2 abandoned, 3 completed. */
  readonly status?: number;
  readonly reviewers?: readonly { readonly vote?: number }[];
}

/** PullRequestStatus values, as the REST client's enum numbers them. */
export const PULL_REQUEST_STATUS = { active: 1, abandoned: 2, completed: 3, all: 4 } as const satisfies Record<
  PullRequestStatusFilter,
  number
>;

export function toPullRequestSummary(pullRequest: GitPullRequestLike, repositoryWebUrl?: string): PullRequestSummary | undefined {
  const id = pullRequest.pullRequestId;
  if (!Number.isInteger(id) || (id as number) <= 0) {
    return undefined;
  }
  const created = pullRequest.creationDate;
  const createdDate =
    created instanceof Date ? (Number.isNaN(created.getTime()) ? "" : created.toISOString()) : typeof created === "string" ? created : "";
  return {
    id: id as number,
    title: pullRequest.title ?? "",
    author: pullRequest.createdBy?.displayName ?? "",
    createdDate,
    isDraft: pullRequest.isDraft === true,
    status:
      pullRequest.status === PULL_REQUEST_STATUS.completed
        ? "completed"
        : pullRequest.status === PULL_REQUEST_STATUS.abandoned
          ? "abandoned"
          : "active",
    review: summariseReviewVotes((pullRequest.reviewers ?? []).map((reviewer) => reviewer.vote ?? 0)),
    url: repositoryWebUrl ? `${repositoryWebUrl.replace(/\/$/, "")}/pullrequest/${id}` : undefined,
  };
}
