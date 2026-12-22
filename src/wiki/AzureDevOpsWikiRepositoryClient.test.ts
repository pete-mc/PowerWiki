import { WikiType, type WikiV2 } from "azure-devops-extension-api/Wiki";
import { beforeEach, describe, expect, it, vi } from "vitest";

interface RecordedRequest {
  readonly method?: string;
  readonly routeTemplate: string;
  readonly queryParams?: Record<string, unknown>;
}

const requests: RecordedRequest[] = [];
/** Errors the next requests reject with, in order (the SDK's VssServerError shape). */
const nextFailure: Array<Error & { status?: number }> = [];
const wikis: WikiV2[] = [];
const getRepository = vi.fn();
// The SDK's order: the wiki first, then the project. The service answers a
// project it does not know with a 404 (VS800075), so this does too - a mock that
// took either order hid a swapped call until a kept wiki list reached it (AB#1983).
const getWiki = vi.fn((wikiId: string, project?: string) => {
  if (project !== "Example") {
    return Promise.reject(Object.assign(new Error(`VS800075: The project with id '${project}' does not exist`), { status: 404 }));
  }
  const wiki = wikis.find((candidate) => candidate.id === wikiId || candidate.name === wikiId);
  return wiki ? Promise.resolve(wiki) : Promise.reject(Object.assign(new Error("Wiki not found"), { status: 404 }));
});

// Every SDK client shares one fake transport: requests are recorded and answered
// with an empty page, so the test sees exactly what would go over the wire.
vi.mock("azure-devops-extension-api/Common", () => ({
  getClient: (clientClass: { prototype: object }) => {
    const client = Object.create(clientClass.prototype) as Record<string, unknown>;
    client.beginRequest = (request: RecordedRequest) => {
      requests.push(request);
      const failure = nextFailure.shift();
      if (failure) {
        return Promise.reject(failure);
      }
      return Promise.resolve(new Response("{}", { headers: { etag: "\"v2\"" } }));
    };
    client.getAllWikis = () => Promise.resolve(wikis);
    client.getWiki = getWiki;
    client.getRepository = getRepository;
    return client;
  },
}));

const { AzureDevOpsWikiRepositoryClient, wikiBranch } = await import("./AzureDevOpsWikiRepositoryClient");
const { wikiAttachmentPath } = await import("./attachmentPath");

const codeWiki = {
  id: "code-wiki-id",
  name: "Example_Project",
  type: WikiType.CodeWiki,
  versions: [{ version: "main" }],
} as WikiV2;

const projectWiki = {
  id: "project-wiki-id",
  name: "example-project.wiki",
  type: WikiType.ProjectWiki,
  versions: [{ version: "wikiMaster" }],
} as WikiV2;

const mainBranch = { versionDescriptor: { version: "main", versionType: "branch" } };

/** Runs every page operation against a wiki and returns the requests it made. */
async function pageRequests(client: InstanceType<typeof AzureDevOpsWikiRepositoryClient>, wikiId: string) {
  await client.getAllPages(wikiId);
  await client.getChildPages(wikiId, "/");
  await client.getPage(wikiId, "/Home");
  await client.getPageMeta(wikiId, "/Home");
  await client.createPage(wikiId, "/New page", "# New");
  await client.savePage(wikiId, { content: "# Edited", path: "/Home", version: "\"v1\"" });
  await client.movePage(wikiId, "/New page", "/Moved page", 0);
  await client.deletePage(wikiId, "/Moved page");
  await client.createAttachment(wikiId, "image.png", "AAAA").catch(() => undefined);
  return requests.splice(0);
}

describe("AzureDevOpsWikiRepositoryClient page branch", () => {
  beforeEach(() => {
    requests.length = 0;
    wikis.splice(0, wikis.length, codeWiki, projectWiki);
    getWiki.mockClear();
    getRepository.mockReset();
    getRepository.mockResolvedValue({ remoteUrl: "https://dev.azure.com/Example/Example/_git/example-project.wiki" });
  });

  // Issue #85: a code wiki rejected every write with "The versionType should
  // be 'branch' and version cannot be null" because none named the branch.
  it("names the published branch on every page request to a code wiki", async () => {
    const client = new AzureDevOpsWikiRepositoryClient("Example");
    await client.getWikis();

    const sent = await pageRequests(client, codeWiki.id);

    expect(sent).toHaveLength(9);
    for (const request of sent) {
      expect(request.queryParams, `${request.method ?? "GET"} ${request.routeTemplate}`).toMatchObject(mainBranch);
    }
    expect(getWiki).not.toHaveBeenCalled();
  });

  it("leaves project wiki requests without a branch, as before", async () => {
    const client = new AzureDevOpsWikiRepositoryClient("Example");
    await client.getWikis();

    for (const request of await pageRequests(client, projectWiki.id)) {
      expect(request.queryParams ?? {}).not.toHaveProperty("versionDescriptor");
    }
  });

  it("looks the wiki up once when its pages are used before the wiki list", async () => {
    const client = new AzureDevOpsWikiRepositoryClient("Example");

    await client.createPage(codeWiki.name, "/New page");
    await client.savePage(codeWiki.name, { content: "", path: "/New page" });

    expect(requests.map((request) => request.queryParams)).toEqual([
      expect.objectContaining(mainBranch),
      expect.objectContaining(mainBranch),
    ]);
    expect(getWiki).toHaveBeenCalledTimes(1);
    expect(getWiki).toHaveBeenCalledWith(codeWiki.name, "Example");
  });

  // AB#1983: a return visit opens the wiki from the list kept in the frame, so
  // the first page is asked for while the fresh wiki list is still on its way.
  it("waits for a wiki list in flight rather than looking the wiki up", async () => {
    const client = new AzureDevOpsWikiRepositoryClient("Example");
    const inner = (client as unknown as { wikiClient: { getAllWikis: () => Promise<WikiV2[]> } }).wikiClient;
    let answer = (_value: WikiV2[]) => {};
    vi.spyOn(inner, "getAllWikis").mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));

    client.prefetchWikis();
    const page = client.getPage(codeWiki.id, "/Home");
    const list = client.getChildPages(codeWiki.id, "/");
    await Promise.resolve();
    expect(requests).toHaveLength(0);

    answer([codeWiki, projectWiki]);
    await Promise.all([page, list, client.getWikis()]);

    expect(requests.map((request) => request.queryParams)).toEqual([
      expect.objectContaining(mainBranch),
      expect.objectContaining(mainBranch),
    ]);
    expect(getWiki).not.toHaveBeenCalled();
  });

  it("looks the wiki up when the wiki list in flight fails", async () => {
    const client = new AzureDevOpsWikiRepositoryClient("Example");
    const inner = (client as unknown as { wikiClient: { getAllWikis: () => Promise<WikiV2[]> } }).wikiClient;
    vi.spyOn(inner, "getAllWikis").mockRejectedValueOnce(new Error("503"));

    client.prefetchWikis();
    await client.getPage(codeWiki.id, "/Home");

    expect(getWiki).toHaveBeenCalledWith(codeWiki.id, "Example");
    expect(requests[0]?.queryParams).toMatchObject(mainBranch);
    await expect(client.getWikis()).rejects.toThrow("503");
  });

  it("keeps the branch the wiki list names when a lookup of its own fails", async () => {
    const client = new AzureDevOpsWikiRepositoryClient("Example");
    let fail = (_error: Error) => {};
    getWiki.mockReturnValueOnce(new Promise((_resolve, reject) => (fail = reject)));

    const first = client.getPage(codeWiki.id, "/Home").catch((error: unknown) => error);
    await client.getWikis();
    fail(new Error("503"));
    await first;
    requests.length = 0;

    await client.getPage(codeWiki.id, "/Home");

    expect(requests[0]?.queryParams).toMatchObject(mainBranch);
    expect(getWiki).toHaveBeenCalledTimes(1);
  });
});

describe("wiki repository URLs", () => {
  beforeEach(() => {
    wikis.splice(0, wikis.length, projectWiki);
    getRepository.mockReset();
    getRepository.mockResolvedValue({ remoteUrl: "http://server/DefaultCollection/Example/_git/example-project.wiki" });
  });

  it("uses the backing repository URL separately from the wiki API URL", async () => {
    const client = new AzureDevOpsWikiRepositoryClient("Example");

    const [wiki] = await client.getWikis();

    expect(await client.getRepositoryCloneUrl(wiki.repositoryId!)).toBe(
      "http://server/DefaultCollection/Example/_git/example-project.wiki"
    );
    expect(getRepository).toHaveBeenCalledWith(projectWiki.id, "Example");
  });

  // AB#1983: the clone URL is a request of its own per repository, and the
  // wiki list used to wait for it before the first page could even be asked for.
  it("lists the wikis without waiting for the repository", async () => {
    getRepository.mockReturnValue(new Promise(() => {}));
    const client = new AzureDevOpsWikiRepositoryClient("Example");

    const [wiki] = await client.getWikis();

    expect(wiki.repositoryRemoteUrl).toBeUndefined();
    expect(wiki.repositoryRemoteUrlDeferred).toBe(true);
    expect(getRepository).not.toHaveBeenCalled();
  });

  it("asks for a repository's clone URL once", async () => {
    const client = new AzureDevOpsWikiRepositoryClient("Example");

    await client.getRepositoryCloneUrl("repo");
    await client.getRepositoryCloneUrl("repo");

    expect(getRepository).toHaveBeenCalledTimes(1);
  });

  it("answers undefined when the repository cannot be read", async () => {
    getRepository.mockRejectedValue(new Error("403"));
    const client = new AzureDevOpsWikiRepositoryClient("Example");

    expect(await client.getRepositoryCloneUrl("repo")).toBeUndefined();
  });
});

describe("prefetched wiki list", () => {
  beforeEach(() => {
    wikis.splice(0, wikis.length, projectWiki);
  });

  it("hands a prefetched list to the first caller and asks again afterwards", async () => {
    const client = new AzureDevOpsWikiRepositoryClient("Example");
    const inner = (client as unknown as { wikiClient: { getAllWikis: () => Promise<WikiV2[]> } }).wikiClient;
    const getAllWikis = vi.spyOn(inner, "getAllWikis");

    client.prefetchWikis();
    expect(getAllWikis).toHaveBeenCalledTimes(1);
    await client.getWikis();
    expect(getAllWikis).toHaveBeenCalledTimes(1);
    await client.getWikis();
    expect(getAllWikis).toHaveBeenCalledTimes(2);
  });
});

describe("wikiBranch", () => {
  it("is the first published version of a code wiki", () => {
    expect(wikiBranch(codeWiki)).toEqual({ version: "main", versionType: "branch" });
  });

  it("is undefined for a project wiki", () => {
    expect(wikiBranch(projectWiki)).toBeUndefined();
  });

  it("is undefined for a code wiki with no published version", () => {
    expect(wikiBranch({ ...codeWiki, versions: [] })).toBeUndefined();
  });
});

describe("wikiAttachmentPath", () => {
  it("keeps a project wiki's path", () => {
    expect(wikiAttachmentPath("/.attachments/image-1.png")).toBe("/.attachments/image-1.png");
  });

  // Measured on a code wiki mapped to /docs: the API answers with the
  // repository path, which would render as /docs/docs/.attachments/….
  it("drops a code wiki's mapped folder", () => {
    expect(wikiAttachmentPath("/docs/.attachments/image-1.png")).toBe("/.attachments/image-1.png");
    expect(wikiAttachmentPath("/team/docs/.attachments/image-1.png")).toBe("/.attachments/image-1.png");
  });
});

describe("saving over someone else's change", () => {
  function serverError(status: number, message: string): Error & { status: number } {
    return Object.assign(new Error(message), { status });
  }

  beforeEach(() => {
    requests.length = 0;
    nextFailure.length = 0;
    wikis.splice(0, wikis.length, projectWiki);
  });

  it("reports a stale If-Match (412) as a version conflict", async () => {
    const client = new AzureDevOpsWikiRepositoryClient("Example");
    nextFailure.push(serverError(412, "The page has been changed since it was last read."));

    await expect(
      client.savePage(projectWiki.id, { content: "# Mine", path: "/Home", version: "\"v1\"" })
    ).rejects.toMatchObject({ name: "PageVersionConflictError", path: "/Home" });
  });

  it("reports an unrecognised ETag (400 naming IfMatch) as a version conflict", async () => {
    const client = new AzureDevOpsWikiRepositoryClient("Example");
    nextFailure.push(serverError(400, "The IfMatch header value is invalid."));

    await expect(
      client.savePage(projectWiki.id, { content: "# Mine", path: "/Home", version: "\"old\"" })
    ).rejects.toMatchObject({ name: "PageVersionConflictError" });
  });

  it("passes any other failure through unchanged", async () => {
    const client = new AzureDevOpsWikiRepositoryClient("Example");
    const denied = serverError(403, "You do not have permission.");
    nextFailure.push(denied);

    await expect(
      client.savePage(projectWiki.id, { content: "# Mine", path: "/Home", version: "\"v1\"" })
    ).rejects.toBe(denied);
  });
});

describe("page comments", () => {
  beforeEach(() => {
    requests.length = 0;
    nextFailure.length = 0;
    wikis.splice(0, wikis.length, projectWiki);
  });

  it("asks for replies and reactions, stepping down to the plain list if each expand is refused", async () => {
    const client = new AzureDevOpsWikiRepositoryClient("Example");
    nextFailure.push(Object.assign(new Error("Bad expand"), { status: 400 }));
    nextFailure.push(Object.assign(new Error("Bad expand"), { status: 400 }));

    await expect(client.listComments(projectWiki.id, 7)).resolves.toEqual([]);
    const [withReactions, withChildren, plain] = requests.splice(0);
    expect(withReactions.queryParams).toMatchObject({ $expand: 33 });
    expect(withChildren.queryParams).toMatchObject({ $expand: 32 });
    expect(plain.queryParams?.$expand).toBeUndefined();
  });

  it("adds a reaction with PUT and removes it with DELETE on the comment's reactions route", async () => {
    const client = new AzureDevOpsWikiRepositoryClient("Example");
    await client.setCommentReaction(projectWiki.id, 7, 41, "like", true).catch(() => undefined);
    await client.setCommentReaction(projectWiki.id, 7, 41, "heart", false).catch(() => undefined);
    const [add, remove] = requests.splice(0) as Array<RecordedRequest & { routeValues?: Record<string, unknown> }>;
    expect(add.method).toBe("PUT");
    expect(add.routeTemplate).toContain("/comments/{commentId}/reactions/{type}");
    expect(add.routeValues).toMatchObject({ commentId: 41, pageId: 7, type: 0 });
    expect(remove.method).toBe("DELETE");
    expect(remove.routeValues).toMatchObject({ commentId: 41, type: 2 });
  });

  it("posts a reply with its parent, and a top-level comment without parentId", async () => {
    const client = new AzureDevOpsWikiRepositoryClient("Example");
    await client.addComment(projectWiki.id, 7, "Top level");
    await client.addComment(projectWiki.id, 7, "Reply", 41);
    const [top, reply] = requests.splice(0) as Array<RecordedRequest & { body?: unknown }>;
    expect(top.body).toEqual({ text: "Top level" });
    expect(reply.body).toEqual({ parentId: 41, text: "Reply" });
  });

  it("resolves a comment by sending its state with its text unchanged", async () => {
    const client = new AzureDevOpsWikiRepositoryClient("Example");
    await client.setCommentState(projectWiki.id, 7, { id: 41, text: "Keep me" }, "resolved").catch(() => undefined);
    const [update] = requests.splice(0) as Array<RecordedRequest & { body?: unknown; routeValues?: unknown }>;
    expect(update.method).toBe("PATCH");
    expect(update.body).toEqual({ state: 1, text: "Keep me" });
  });
});

describe("toWikiReactions", () => {
  it("keeps like and heart with a count, spelled either way, and drops the rest", async () => {
    const { toWikiReactions } = await import("./AzureDevOpsWikiRepositoryClient");
    expect(
      toWikiReactions([
        { type: 0, count: 2, isCurrentUserEngaged: true },
        { type: "heart", count: 1, isCurrentUserEngaged: false },
        { type: 3, count: 4, isCurrentUserEngaged: false },
        { type: "like", count: 0, isCurrentUserEngaged: false },
      ] as never)
    ).toEqual({ heart: { count: 1, mine: false }, like: { count: 2, mine: true } });
  });
});

describe("flattenComments", () => {
  it("lifts nested replies into one list, drops deleted ones and reads the state", async () => {
    const { flattenComments } = await import("./AzureDevOpsWikiRepositoryClient");
    const comment = (id: number, extra: Record<string, unknown> = {}) =>
      ({ id, text: `c${id}`, isDeleted: false, parentId: 0, ...extra }) as never;
    const flat = flattenComments([
      comment(1, { state: "resolved", replies: { comments: [comment(2, { parentId: 1 }), comment(3, { parentId: 1, isDeleted: true })] } }),
      comment(2, { parentId: 1 }),
      comment(4, { state: 0 }),
    ]);
    expect(flat.map((entry) => [entry.id, entry.parentId, entry.state])).toEqual([
      [1, undefined, "resolved"],
      [2, 1, undefined],
      [4, undefined, "active"],
    ]);
  });
});
