// @vitest-environment node
import { describe, expect, it } from "vitest";

import { AdoHttp, type FetchLike } from "./adoHttp";
import { RestWikiClient } from "./restWikiClient";
import { AuthError } from "./secrets";

interface Call {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body?: string;
}

function fakeFetch(respond: (call: Call) => Response): { fetch: FetchLike; calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    fetch: async (url, init) => {
      const call = {
        url,
        method: init?.method ?? "GET",
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: init?.body as string | undefined
      };
      calls.push(call);
      return respond(call);
    }
  };
}

function client(respond: (call: Call) => Response) {
  const fake = fakeFetch(respond);
  const http = new AdoHttp({ alias: "contoso", authorization: async () => "Basic abc", fetch: fake.fetch });
  return { client: new RestWikiClient(http, "https://dev.azure.com/contoso", "My Project"), calls: fake.calls };
}

const json = (body: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(body), { status: 200, ...init, headers: { "Content-Type": "application/json", ...init.headers } });

describe("RestWikiClient", () => {
  it("reads a page with its ETag as the version", async () => {
    const { client: wiki, calls } = client(() => json({ id: 5, path: "/A B", content: "# A", gitItemPath: "/A-B.md" }, { headers: { ETag: '"v1"' } }));
    const page = await wiki.getPage("Docs.wiki", "/A B");
    expect(page).toMatchObject({ id: 5, path: "/A B", content: "# A", version: '"v1"', gitItemPath: "/A-B.md" });
    expect(calls[0].url).toBe(
      "https://dev.azure.com/contoso/My%20Project/_apis/wiki/wikis/Docs.wiki/pages?path=%2FA%20B&includeContent=true&api-version=7.1"
    );
    expect(calls[0].headers.Authorization).toBe("Basic abc");
  });

  it("saves with If-Match and the commit comment", async () => {
    const { client: wiki, calls } = client(() => json({ id: 5, path: "/A", content: "new" }, { headers: { ETag: '"v2"' } }));
    const saved = await wiki.savePage("Docs.wiki", { path: "/A", content: "new", version: '"v1"' }, "Edited with Claude");
    expect(saved.version).toBe('"v2"');
    expect(calls[0].method).toBe("PUT");
    expect(calls[0].headers["If-Match"]).toBe('"v1"');
    expect(calls[0].url).toContain("comment=Edited+with+Claude");
    expect(JSON.parse(calls[0].body ?? "{}")).toEqual({ content: "new" });
  });

  it("refuses to save without a version", async () => {
    const { client: wiki } = client(() => json({}));
    await expect(wiki.savePage("w", { path: "/A", content: "x" })).rejects.toThrow(/version/);
  });

  it("flattens the full page tree", async () => {
    const { client: wiki } = client(() =>
      json({ path: "/", subPages: [{ id: 1, path: "/A", order: 0, subPages: [{ id: 2, path: "/A/B", order: 0 }] }, { id: 3, path: "/C", order: 1 }] })
    );
    expect((await wiki.getAllPages("w")).map((page) => [page.path, page.isParentPage])).toEqual([
      ["/A", true],
      ["/A/B", false],
      ["/C", false]
    ]);
  });

  it("treats 401 and a 203 sign-in page as an auth failure naming the connection", async () => {
    for (const status of [401, 203]) {
      const { client: wiki } = client(() => new Response("<html>sign in</html>", { status }));
      const error = await wiki.getPage("w", "/A").catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(AuthError);
      expect((error as AuthError).message).toMatch(/"contoso"/);
    }
  });

  it("finds a wiki by name, defaulting to the project wiki", async () => {
    const { client: wiki, calls } = client(() =>
      json({ value: [{ id: "c1", name: "Code", type: "codeWiki" }, { id: "p1", name: "Docs.wiki", type: "projectWiki", versions: [{ version: "wikiMaster" }] }] })
    );
    expect((await wiki.findWiki()).id).toBe("p1");
    expect((await wiki.findWiki("code")).id).toBe("c1");
    await expect(wiki.findWiki("nope")).rejects.toThrow(/Wikis: Code, Docs.wiki/);
    expect(calls).toHaveLength(1);
  });
});
