// Fake Azure Boards and Azure Repos for the sandbox, behind `?fakeBoards=1`.
//
// The sandbox has no work item or Git service, and by default it shows how the
// renderer degrades without them. With the flag on it answers query tables,
// charts, tiles and pull requests from the small fixed set below, so a
// dashboard (and the end-to-end suite) can be seen working without an
// organization. Anything else a WorkItemProvider offers fails as unavailable.

import type { PullRequestProvider, WorkItemProvider } from "../host/WikiHost";
import type { QueryTableResult } from "../rendering/MarkdownPreview";
import type { PullRequestList, PullRequestsSpec, PullRequestSummary } from "../rendering/pullRequests";
import type { QueryChartData } from "../rendering/queryChart";
import type { QueryCountData } from "../rendering/queryTile";
import type { QueryTreeData } from "../rendering/queryTree";

/** The saved queries the fake knows; any other id is "not found". */
export const FAKE_QUERY_IDS = {
  bugs: "11111111-aaaa-4aaa-8aaa-000000000001",
  backlog: "11111111-aaaa-4aaa-8aaa-000000000002",
} as const;

interface FakeWorkItem {
  readonly id: number;
  readonly type: string;
  readonly title: string;
  readonly state: string;
  readonly assignedTo: string;
}

const BUGS: readonly FakeWorkItem[] = [
  { id: 101, type: "Bug", title: "Export drops the last table row", state: "Active", assignedTo: "Ada Lovelace" },
  { id: 102, type: "Bug", title: "Tree list loses focus on refresh", state: "Active", assignedTo: "Alan Turing" },
  { id: 103, type: "Bug", title: "Dark theme border too faint", state: "New", assignedTo: "Grace Hopper" },
  { id: 104, type: "Bug", title: "Slash menu scrolls off screen", state: "New", assignedTo: "Ada Lovelace" },
  { id: 105, type: "Bug", title: "Search snippet clipped", state: "Resolved", assignedTo: "Alan Turing" },
  { id: 106, type: "Bug", title: "Mermaid label overflows at 90%", state: "Active", assignedTo: "Grace Hopper" },
  { id: 107, type: "Bug", title: "Rename keeps the old breadcrumb", state: "New", assignedTo: "Ada Lovelace" },
];

const BACKLOG: readonly FakeWorkItem[] = [
  { id: 201, type: "User Story", title: "Dashboards from wiki pages", state: "Active", assignedTo: "Ada Lovelace" },
  { id: 202, type: "User Story", title: "Pull requests on a page", state: "New", assignedTo: "Grace Hopper" },
  { id: 203, type: "User Story", title: "Dashboard link cards", state: "Closed", assignedTo: "Alan Turing" },
];

const QUERIES: Readonly<Record<string, { readonly name: string; readonly items: readonly FakeWorkItem[] }>> = {
  [FAKE_QUERY_IDS.bugs]: { name: "Open bugs", items: BUGS },
  [FAKE_QUERY_IDS.backlog]: { name: "Sprint backlog", items: BACKLOG },
};

const FIELDS: Readonly<Record<string, (item: FakeWorkItem) => string>> = {
  "System.Id": (item) => String(item.id),
  "System.WorkItemType": (item) => item.type,
  "System.Title": (item) => item.title,
  "System.State": (item) => item.state,
  "System.AssignedTo": (item) => item.assignedTo,
};

const UNAVAILABLE = "That is not available in the sandbox's fake Azure Boards.";

function delay<T>(value: T, latencyMs: number): Promise<T> {
  return new Promise((resolve) => setTimeout(() => resolve(value), latencyMs));
}

function query(queryId: string): { readonly name: string; readonly items: readonly FakeWorkItem[] } {
  const found = QUERIES[queryId.toLowerCase()];
  if (!found) {
    throw new Error(`The query ${queryId} does not exist in the sandbox's fake Azure Boards.`);
  }
  return found;
}

export class FakeWorkItems implements WorkItemProvider {
  public constructor(private readonly latencyMs: number) {}

  public getWorkItemBadgeDetails(): Promise<never> {
    return Promise.reject(new Error(UNAVAILABLE));
  }

  public async getQueryTable(queryId: string): Promise<QueryTableResult> {
    const { name, items } = query(queryId);
    const columns = [
      { name: "ID", referenceName: "System.Id" },
      { name: "Work Item Type", referenceName: "System.WorkItemType" },
      { name: "Title", referenceName: "System.Title" },
      { name: "State", referenceName: "System.State" },
      { name: "Assigned To", referenceName: "System.AssignedTo" },
    ];
    return delay(
      {
        name,
        columns,
        rows: items.map((item) => ({
          id: item.id,
          values: new Map(columns.map((column) => [column.referenceName, FIELDS[column.referenceName](item)])),
        })),
      },
      this.latencyMs
    );
  }

  public async getQueryChartData(queryId: string, field: string): Promise<QueryChartData> {
    const { name, items } = query(queryId);
    const read = FIELDS[field] ?? (() => "");
    return delay({ name, queryKind: "flat", values: items.map(read) }, this.latencyMs);
  }

  public getWorkItemTree(): Promise<never> {
    return Promise.reject(new Error(UNAVAILABLE));
  }

  public async getQueryTree(queryId: string): Promise<QueryTreeData> {
    const { name } = query(queryId);
    return delay({ name, queryKind: "flat", roots: [], links: [], items: [] }, this.latencyMs);
  }

  public async getQueryCount(queryId: string): Promise<QueryCountData> {
    const { name, items } = query(queryId);
    return delay({ name, count: items.length }, this.latencyMs);
  }

  public getLinkedWorkItems(): Promise<never> {
    return Promise.reject(new Error(UNAVAILABLE));
  }

  public async openWorkItem(): Promise<void> {
    // Nothing to open: there is no work item form in the sandbox.
  }
}

const NOW = Date.now();
const HOUR = 3_600_000;

const PULL_REQUESTS: readonly PullRequestSummary[] = [
  {
    id: 41,
    title: "Add dashboards to wiki pages",
    author: "Ada Lovelace",
    createdDate: new Date(NOW - 3 * HOUR).toISOString(),
    isDraft: false,
    status: "active",
    review: "approved",
  },
  {
    id: 40,
    title: "Draft: pull requests widget",
    author: "Grace Hopper",
    createdDate: new Date(NOW - 26 * HOUR).toISOString(),
    isDraft: true,
    status: "active",
    review: "none",
  },
  {
    id: 38,
    title: "Fix the dashboard grid on phones",
    author: "Alan Turing",
    createdDate: new Date(NOW - 5 * 24 * HOUR).toISOString(),
    isDraft: false,
    status: "active",
    review: "waitingForAuthor",
  },
  {
    id: 35,
    title: "Tidy the export of tiles",
    author: "Ada Lovelace",
    createdDate: new Date(NOW - 12 * 24 * HOUR).toISOString(),
    isDraft: false,
    status: "completed",
    review: "approved",
  },
];

export const FAKE_REPOSITORY = "Sandbox";

export class FakePullRequests implements PullRequestProvider {
  public constructor(private readonly latencyMs: number) {}

  public async listPullRequests(spec: PullRequestsSpec): Promise<PullRequestList> {
    if (spec.repo.toLowerCase() !== FAKE_REPOSITORY.toLowerCase()) {
      throw new Error(`The repository "${spec.repo}" does not exist in the sandbox's fake Azure Repos.`);
    }
    const items = PULL_REQUESTS.filter((item) => spec.status === "all" || item.status === spec.status).slice(0, spec.top);
    return delay({ repository: FAKE_REPOSITORY, items }, this.latencyMs);
  }
}

/** A dashboard page using the fakes, added to the sandbox's wiki with the flag. */
export const FAKE_DASHBOARD_PAGE = {
  path: "/Dashboard",
  content: `# Dashboard

Built from PowerWiki widgets over the sandbox's fake Azure Boards and Repos.

## Sprint 42

<!-- powerwiki: dashboard columns=3 -->
<!-- powerwiki: tile title="Open bugs" warn=5 alert=10 -->
:::query-table ${FAKE_QUERY_IDS.bugs}
:::

<!-- powerwiki: tile title="Sprint backlog" -->
:::query-table ${FAKE_QUERY_IDS.backlog}
:::

The sprint ends on Friday. Bugs at **5** or more turn the tile amber.

<!-- powerwiki: chart type=pie groupBy=System.State span=2 -->
:::query-table ${FAKE_QUERY_IDS.bugs}
:::

<!-- powerwiki: pullrequests repo="${FAKE_REPOSITORY}" status=active top=5 -->
[Pull requests in ${FAKE_REPOSITORY}](https://dev.azure.com/sandbox/Sandbox/_git/${FAKE_REPOSITORY}/pullrequests)

<!-- powerwiki: table span=3 -->
:::query-table ${FAKE_QUERY_IDS.backlog}
:::
<!-- powerwiki: end dashboard -->

After the dashboard.

https://dev.azure.com/sandbox/Sandbox/_dashboards/dashboard/22222222-bbbb-4bbb-8bbb-000000000001
`,
};
