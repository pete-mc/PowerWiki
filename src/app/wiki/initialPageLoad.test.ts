// AB#1983: the first page's requests go out together, not one after another.
// Each test holds every request open and records what was asked for before any
// answer came back.

import { describe, expect, it } from "vitest";

import type { WikiPage, WikiPageSummary } from "../../wiki/WikiPage";
import { ancestorPaths, loadInitialPage, mergePageLists, type PageLoadClient } from "./initialPageLoad";

interface Held<T> {
  readonly key: string;
  readonly resolve: (value: T) => void;
  readonly reject: (error: Error) => void;
}

const summary = (path: string, order = 0): WikiPageSummary => ({ id: path.length, isParentPage: false, order, path });

/** A client whose every request waits until the test answers it. */
function heldClient() {
  const asked: string[] = [];
  const held: Array<Held<unknown>> = [];
  const hold = <T>(key: string) =>
    new Promise<T>((resolve, reject) => {
      asked.push(key);
      held.push({ key, resolve: resolve as (value: unknown) => void, reject });
    });
  const client: PageLoadClient = {
    getChildPages: (_wikiId, parentPath) => hold<WikiPageSummary[]>(`list ${parentPath}`),
    getPage: (_wikiId, path) => hold<WikiPage>(`page ${path}`),
  };
  const answer = async (key: string, value: unknown) => {
    const entry = held.find((candidate) => candidate.key === key);
    if (!entry) {
      throw new Error(`nothing asked for ${key}; asked: ${asked.join(", ")}`);
    }
    held.splice(held.indexOf(entry), 1);
    entry.resolve(value);
    await flush();
  };
  const fail = async (key: string) => {
    const entry = held.find((candidate) => candidate.key === key);
    if (!entry) {
      throw new Error(`nothing asked for ${key}`);
    }
    held.splice(held.indexOf(entry), 1);
    entry.reject(new Error("404"));
    await flush();
  };
  return { asked, answer, client, fail };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const chooseHome = (pages: readonly WikiPageSummary[]) => pages.find((page) => page.path === "/Home")?.path ?? pages[0]?.path;

describe("loadInitialPage", () => {
  it("asks for a page the route names alongside the root list", async () => {
    const { asked, answer, client } = heldClient();
    const loading = loadInitialPage(client, { wikiId: "w", requestedCandidates: ["/A/B/C"], chooseHome });
    await flush();

    expect(asked).toEqual(["list /", "page /A/B/C"]);

    await answer("page /A/B/C", { content: "# C", path: "/A/B/C" });
    await answer("list /", [summary("/Home"), summary("/A", 1)]);
    const result = await loading;
    expect(result.page?.path).toBe("/A/B/C");
    expect(result.homePath).toBe("/Home");
    expect(result.requestedPageMissing).toBe(false);
  });

  it("tries the other readings of a missing path, then reports it missing without landing on Home", async () => {
    const { asked, answer, client, fail } = heldClient();
    const loading = loadInitialPage(client, { wikiId: "w", requestedCandidates: ["/A-B", "/A B"], chooseHome });
    await flush();
    await answer("list /", [summary("/Home")]);
    await fail("page /A-B");
    await fail("page /A B");

    const result = await loading;
    expect(asked).toEqual(["list /", "page /A-B", "page /A B"]);
    expect(result.page).toBeUndefined();
    expect(result.requestedPageMissing).toBe(true);
  });

  it("waits for the root list before asking for the home page when nothing is kept", async () => {
    const { asked, answer, client } = heldClient();
    const loading = loadInitialPage(client, { wikiId: "w", requestedCandidates: [], chooseHome });
    await flush();
    expect(asked).toEqual(["list /"]);

    await answer("list /", [summary("/Home")]);
    expect(asked).toEqual(["list /", "page /Home"]);
    await answer("page /Home", { content: "# Home", path: "/Home" });
    expect((await loading).page?.path).toBe("/Home");
  });

  it("asks for the home page a kept root list points at straight away", async () => {
    const { asked, answer, client } = heldClient();
    const loading = loadInitialPage(client, {
      wikiId: "w",
      requestedCandidates: [],
      chooseHome,
      cachedRootPages: [summary("/Home")],
    });
    await flush();
    expect(asked).toEqual(["list /", "page /Home"]);

    await answer("page /Home", { content: "# Home", path: "/Home" });
    await answer("list /", [summary("/Home")]);
    expect((await loading).page?.path).toBe("/Home");
    expect(asked).toHaveLength(2);
  });

  it("asks again when the fresh root list chooses another home page", async () => {
    const { asked, answer, client } = heldClient();
    const loading = loadInitialPage(client, {
      wikiId: "w",
      requestedCandidates: [],
      chooseHome,
      cachedRootPages: [summary("/Old front")],
    });
    await flush();
    await answer("page /Old front", { content: "# Old", path: "/Old front" });
    await answer("list /", [summary("/Home")]);
    await answer("page /Home", { content: "# Home", path: "/Home" });

    expect(asked).toEqual(["list /", "page /Old front", "page /Home"]);
    expect((await loading).page?.path).toBe("/Home");
  });

  it("opens the host's preferred page over the route, and does not call a gone one missing", async () => {
    const { asked, answer, client, fail } = heldClient();
    const loading = loadInitialPage(client, {
      wikiId: "w",
      requestedCandidates: ["/Route"],
      preferredPath: Promise.resolve("/Linked"),
    });
    await flush();
    expect(asked).toEqual(["list /", "page /Linked"]);
    await answer("list /", []);
    await fail("page /Linked");

    const result = await loading;
    expect(result.page).toBeUndefined();
    expect(result.requestedPageMissing).toBe(false);
    expect(result.homePath).toBeUndefined();
  });

  it("fails when the root list fails", async () => {
    const { answer, client, fail } = heldClient();
    const loading = loadInitialPage(client, { wikiId: "w", requestedCandidates: ["/A"], chooseHome });
    const outcome = expect(loading).rejects.toThrow("404");
    await flush();
    await answer("page /A", { content: "", path: "/A" });
    await fail("list /");

    await outcome;
  });
});

describe("ancestorPaths", () => {
  it("lists each ancestor from the root down", () => {
    expect(ancestorPaths("/A/B/C/D")).toEqual(["/A", "/A/B", "/A/B/C"]);
    expect(ancestorPaths("/Home")).toEqual([]);
  });
});

describe("mergePageLists", () => {
  it("keeps one entry per path, the later list winning", () => {
    const merged = mergePageLists([summary("/A", 0), summary("/B", 1)], [summary("/A", 5)]);
    expect(merged.map((page) => [page.path, page.order])).toEqual([
      ["/A", 5],
      ["/B", 1],
    ]);
  });
});
