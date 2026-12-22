// Reads a repository's pull requests for a dashboard's pull requests widget,
// through the Git REST client under `vso.code` (the scope the extension holds
// for the wiki repository). Two reads: the repository by name, for its id and
// web URL, then its pull requests, newest first. Nothing is written.

import { getClient } from "azure-devops-extension-api";
import { GitRestClient, type GitPullRequestSearchCriteria } from "azure-devops-extension-api/Git";

import type { PullRequestList, PullRequestsSpec } from "../rendering/pullRequests";
import { PULL_REQUEST_STATUS, toPullRequestSummary } from "./pullRequestSummary";

export class AzureDevOpsPullRequestClient {
  private readonly client = getClient(GitRestClient);

  public constructor(private readonly projectName: string) {}

  public async listPullRequests(spec: PullRequestsSpec): Promise<PullRequestList> {
    // The repository API takes a name or an id; the pull requests API is
    // documented with the id, so ask for it rather than rely on a name there.
    const repository = await this.client.getRepository(spec.repo, this.projectName);
    const criteria = { status: PULL_REQUEST_STATUS[spec.status] } as GitPullRequestSearchCriteria;
    const pullRequests = await this.client.getPullRequests(repository.id, criteria, this.projectName, undefined, 0, spec.top);
    const webUrl = repository.webUrl?.replace(/\/$/, "");
    return {
      repository: repository.name ?? spec.repo,
      items: pullRequests.flatMap((pullRequest) => toPullRequestSummary(pullRequest, webUrl) ?? []),
      nativeUrl: webUrl ? `${webUrl}/pullrequests${spec.status === "all" ? "" : `?_a=${spec.status}`}` : undefined,
    };
  }
}
