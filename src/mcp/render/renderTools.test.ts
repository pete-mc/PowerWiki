// @vitest-environment node
//
// The diagram and export tools through a real MCP client, against a wiki clone
// in a temp folder, with the browser and draw.io replaced by fakes (the real
// ones are exercised by the live checks described in the pull request).

import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeEach, describe, expect, it } from "vitest";

import type { Connection } from "../connections";
import { createPowerWikiServer, type Toolset } from "../server";
import { Workspace } from "../workspace";
import { installedDrawioExporter } from "./drawioPng";
import { pngWith } from "./pngFixture";
import { renderToolsExtension, type RenderToolDependencies } from "./renderTools";
import type { RenderPage, RenderWorker } from "./renderWorker";

const XML = '<mxfile><diagram name="p"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/></root></mxGraphModel></diagram></mxfile>';
let root: string;
let exported: RenderPage[][];

const fakeWorker = {
  async previewMermaid(source: string) {
    return source.includes("BROKEN") ? { error: "Parse error on line 2" } : { png: Buffer.from("png") };
  },
  async exportWord(pages: RenderPage[], loadBytes: (src: string, page: string) => Promise<Uint8Array | null>) {
    exported.push(pages);
    const logo = await loadBytes("/.attachments/logo.png", pages[0].path);
    return Buffer.from(`docx:${logo ? Buffer.from(logo).toString() : "no logo"}`);
  },
  async exportPdf(pages: RenderPage[]) {
    exported.push(pages);
    return Buffer.from("%PDF");
  }
} as unknown as RenderWorker;

const fakeDrawio = { exportPng: async (xml: string) => pngWith("tEXt", encodeURIComponent(xml)) };

async function write(relative: string, content: string | Buffer): Promise<void> {
  const file = path.join(root, relative);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content);
}

beforeEach(async () => {
  exported = [];
  root = await fs.mkdtemp(path.join(os.tmpdir(), "pw-mcp-render-"));
  await write(".order", "Design\n");
  await write("Design.md", "# Design\n\n## Flow\n\nIntro.\n\n## Notes\n\n![Arch](/.attachments/arch-aaaaaaaaaaaa.drawio.png)\n");
  await write("Design/Detail.md", "# Detail\n");
  await write("Other.md", "Also shows ![Arch](/.attachments/arch-aaaaaaaaaaaa.drawio.png)\n");
  await write(".attachments/arch-aaaaaaaaaaaa.drawio.png", pngWith("tEXt", encodeURIComponent(XML)));
  await write(".attachments/logo.png", "LOGO");
});

async function connect(deps: RenderToolDependencies, options: { toolsets?: Toolset[]; readOnly?: boolean } = {}) {
  const connection: Connection = { alias: "local", url: root, kind: "clone", auth: "none" };
  const workspace = new Workspace([connection], { store: { get: async () => undefined, set: async () => {}, delete: async () => false }, env: {}, azCli: async () => "" });
  const server = createPowerWikiServer({ workspace, version: "test", extensions: [renderToolsExtension({ exportDir: root, ...deps })], ...options });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(clientTransport);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    const content = result.content as { type: string; text?: string }[];
    return {
      text: content.map((item) => item.text ?? `[${item.type}]`).join("\n"),
      isError: result.isError === true,
      structured: result.structuredContent as Record<string, unknown> | undefined
    };
  };
  const names = (await client.listTools()).tools.map((tool) => tool.name);
  return { call, names };
}

const page = (relative: string) => fs.readFile(path.join(root, relative), "utf8");

describe("diagram and export tools", () => {
  it("offers only what this machine can do", async () => {
    const all = await connect({ worker: fakeWorker, drawio: fakeDrawio });
    expect(all.names).toEqual(expect.arrayContaining(["preview_diagram", "add_mermaid_diagram", "get_drawio_diagram", "add_drawio_diagram", "update_drawio_diagram", "export_word", "export_pdf"]));
    const noBrowser = await connect({ drawio: fakeDrawio });
    expect(noBrowser.names).not.toContain("preview_diagram");
    expect(noBrowser.names).not.toContain("export_pdf");
    expect(noBrowser.names).toContain("add_drawio_diagram");
    const noDrawio = await connect({ worker: fakeWorker });
    expect(noDrawio.names).toContain("get_drawio_diagram");
    expect(noDrawio.names).not.toContain("add_drawio_diagram");
    const readOnly = await connect({ worker: fakeWorker, drawio: fakeDrawio }, { readOnly: true });
    expect(readOnly.names).toEqual(expect.arrayContaining(["preview_diagram", "get_drawio_diagram", "export_word"]));
    expect(readOnly.names).not.toContain("add_mermaid_diagram");
    expect(readOnly.names).not.toContain("update_drawio_diagram");
    const readOnlyToolset = await connect({ worker: fakeWorker, drawio: fakeDrawio }, { toolsets: ["read"] });
    expect(readOnlyToolset.names).not.toContain("preview_diagram");
  });

  it("adds a Mermaid diagram under a heading, and refuses a broken one or a stale version", async () => {
    const { call } = await connect({ worker: fakeWorker });
    const version = (await call("read_page", { path: "/Design" })).structured?.version as string;
    const broken = await call("add_mermaid_diagram", { path: "/Design", source: "graph TD\nBROKEN", version });
    expect(broken.isError).toBe(true);
    expect(broken.text).toMatch(/Parse error/);
    const added = await call("add_mermaid_diagram", { path: "/Design", source: "flowchart LR\n  A --> B", version, after_heading: "Flow" });
    expect(added.isError).toBe(false);
    expect(await page("Design.md")).toBe("# Design\n\n## Flow\n\nIntro.\n\n::: mermaid\nflowchart LR\n  A --> B\n:::\n\n## Notes\n\n![Arch](/.attachments/arch-aaaaaaaaaaaa.drawio.png)\n");
    const stale = await call("add_mermaid_diagram", { path: "/Design", source: "pie", version });
    expect(stale.isError).toBe(true);
    expect(stale.text).toMatch(/changed since you read it/);
  });

  it("warns when a diagram type is newer than the built-in wiki draws", async () => {
    const { call } = await connect({ worker: fakeWorker });
    expect((await call("preview_diagram", { source: "architecture-beta\n group api" })).text).toMatch(/built-in wiki/);
    expect((await call("preview_diagram", { source: "flowchart LR\n A-->B" })).text).not.toMatch(/built-in wiki/);
  });

  it("returns a draw.io diagram's XML, adds a new one, and replaces one", async () => {
    const { call } = await connect({ worker: fakeWorker, drawio: fakeDrawio });
    const got = await call("get_drawio_diagram", { path: "/Design" });
    expect(got.text).toContain("1. Arch: /.attachments/arch-aaaaaaaaaaaa.drawio.png");
    expect(got.text).toContain(XML);

    const version = (await call("read_page", { path: "/Design" })).structured?.version as string;
    const added = await call("add_drawio_diagram", { path: "/Design", xml: XML, title: "Data flow", version, after_heading: "Flow" });
    expect(added.isError).toBe(false);
    const attachment = added.structured?.attachment as string;
    expect(attachment).toMatch(/^\/\.attachments\/Data-flow-[a-z0-9]{12}\.drawio\.png$/);
    expect(await page("Design.md")).toContain(`Intro.\n\n![Data flow](${attachment})\n\n## Notes`);
    await expect(fs.access(path.join(root, attachment))).resolves.toBeUndefined();

    const bad = await call("add_drawio_diagram", { path: "/Design", xml: "<svg/>", title: "x", version: added.structured?.version });
    expect(bad.isError).toBe(true);

    const newXml = XML.replace('name="p"', 'name="v2"');
    const updated = await call("update_drawio_diagram", { path: "/Design", xml: newXml, index: 2, version: added.structured?.version });
    expect(updated.isError).toBe(false);
    expect((await call("get_drawio_diagram", { path: "/Other" })).text).toContain(newXml);
  });

  it("offers draw.io edits before the app is installed, explains how to install it, then works once it is", async () => {
    let installed = false;
    const drawio = installedDrawioExporter({}, async () => (installed ? "/opt/drawio/drawio" : undefined), () => fakeDrawio);
    const { call, names } = await connect({ worker: fakeWorker, drawio });
    expect(names).toEqual(expect.arrayContaining(["add_drawio_diagram", "update_drawio_diagram"]));
    const before = await page("Design.md");
    const version = (await call("read_page", { path: "/Design" })).structured?.version as string;

    const missing = await call("add_drawio_diagram", { path: "/Design", xml: XML, title: "Data flow", version });
    expect(missing.isError).toBe(true);
    expect(missing.text).toMatch(/draw\.io desktop app, which is not installed/);
    expect(missing.text).toMatch(/Ask the user/);
    expect(missing.text).toMatch(/no restart is needed/);
    expect(await page("Design.md")).toBe(before);
    expect((await fs.readdir(path.join(root, ".attachments"))).filter((name) => name.startsWith("Data-flow"))).toEqual([]);

    installed = true;
    const added = await call("add_drawio_diagram", { path: "/Design", xml: XML, title: "Data flow", version });
    expect(added.isError).toBe(false);
  });

  it("exports a page and its subpages to local files, with wiki images", async () => {
    const { call } = await connect({ worker: fakeWorker });
    const word = await call("export_word", { path: "/Design", include_subpages: true });
    expect(word.isError).toBe(false);
    const file = word.structured?.path as string;
    expect(path.dirname(file)).toBe(root);
    expect(await fs.readFile(file, "utf8")).toBe("docx:LOGO");
    expect(exported[0].map((entry) => entry.path)).toEqual(["/Design", "/Design/Detail"]);

    const again = await call("export_word", { path: "/Design" });
    expect(again.structured?.path).toMatch(/Design \(2\)\.docx$/);

    const out = path.join(root, "out.pdf");
    const pdf = await call("export_pdf", { path: "/Design", out_path: out });
    expect(pdf.text).toContain(out);
    expect(await fs.readFile(out, "utf8")).toBe("%PDF");
  });
});
