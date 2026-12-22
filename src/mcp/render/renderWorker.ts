// The render worker: a headless Chrome or Edge running PowerWiki's own
// rendering and export code (browserEntry.ts, bundled to mcp/dist/render).
//
// - The page is served from a private origin by request interception, and
//   every other request is refused: rendering never touches the network.
// - Images reach the page through a route that asks the server for the bytes,
//   so no Azure DevOps token ever enters the browser.
// - The browser starts on first use and closes after a few idle minutes.

import { promises as fs } from "node:fs";
import * as path from "node:path";

import type { Browser, Page } from "playwright-core";

export interface RenderPage {
  readonly title: string;
  readonly path: string;
  readonly content: string;
}

/** Bytes of a wiki item referenced from `pagePath`, or null. */
export type LoadBytes = (src: string, pagePath: string) => Promise<Uint8Array | null>;

export interface RenderWorkerOptions {
  /** Folder holding the bundled render page (browserEntry.js and its chunks). */
  readonly distDir: string;
  /** A browser channel ("msedge", "chrome", "chromium") or an executable path. Default: try Edge, Chrome, then Chromium. */
  readonly browser?: string;
  readonly idleMs?: number;
}

const ORIGIN = "https://powerwiki.render";
const CONTENT_TYPES: Record<string, string> = {
  js: "text/javascript",
  css: "text/css",
  woff2: "font/woff2",
  woff: "font/woff",
  ttf: "font/ttf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  svg: "image/svg+xml",
  webp: "image/webp",
  bmp: "image/bmp"
};

export class BrowserUnavailableError extends Error {}

export class RenderWorker {
  private browser: Promise<Browser> | undefined;
  private idleTimer: NodeJS.Timeout | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private loadBytes: LoadBytes = async () => null;

  public constructor(private readonly options: RenderWorkerOptions) {}

  /** True when the bundled render page is present. */
  public async isBuilt(): Promise<boolean> {
    try {
      await fs.access(path.join(this.options.distDir, "browserEntry.js"));
      return true;
    } catch {
      return false;
    }
  }

  private async launch(): Promise<Browser> {
    const { chromium } = await import("playwright-core");
    const wanted = this.options.browser ?? process.env.POWERWIKI_MCP_BROWSER;
    const attempts: { channel?: string; executablePath?: string }[] = wanted
      ? [/[\\/]/.test(wanted) ? { executablePath: wanted } : { channel: wanted }]
      : [{ channel: "msedge" }, { channel: "chrome" }, { channel: "chromium" }, {}];
    const errors: string[] = [];
    for (const attempt of attempts) {
      try {
        return await chromium.launch({ ...attempt, headless: true });
      } catch (error) {
        errors.push(`${attempt.channel ?? attempt.executablePath ?? "bundled chromium"}: ${(error as Error).message.split("\n")[0]}`);
      }
    }
    throw new BrowserUnavailableError(
      "Diagram previews and exports need Chrome, Edge or Chromium, and none could be started. " +
        "Install one, run `npx playwright-core install chromium`, or set POWERWIKI_MCP_BROWSER to a browser executable. " +
        `(${errors.join("; ")})`
    );
  }

  private getBrowser(): Promise<Browser> {
    this.browser ??= this.launch().catch((error: unknown) => {
      this.browser = undefined;
      throw error;
    });
    return this.browser;
  }

  /** Starts the browser now; resolves false (with the reason) when it cannot. */
  public async probe(): Promise<{ ok: boolean; reason?: string }> {
    try {
      await this.getBrowser();
      this.touch();
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: (error as Error).message };
    }
  }

  private touch(): void {
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => void this.close(), this.options.idleMs ?? 180_000);
    this.idleTimer.unref();
  }

  public async close(): Promise<void> {
    clearTimeout(this.idleTimer);
    const browser = this.browser;
    this.browser = undefined;
    if (browser) {
      await (await browser.catch(() => undefined))?.close().catch(() => undefined);
    }
  }

  /** Runs one job on a fresh page; jobs are serialised so pages never share state. */
  private run<T>(loadBytes: LoadBytes | undefined, job: (page: Page) => Promise<T>): Promise<T> {
    const next = this.queue.then(async () => {
      this.loadBytes = loadBytes ?? (async () => null);
      const browser = await this.getBrowser();
      const context = await browser.newContext({ deviceScaleFactor: 2, viewport: { width: 1100, height: 900 } });
      try {
        const page = await context.newPage();
        await this.wire(page);
        return await job(page);
      } finally {
        await context.close().catch(() => undefined);
        this.touch();
      }
    });
    this.queue = next.catch(() => undefined);
    return next;
  }

  private async wire(page: Page): Promise<void> {
    const distDir = this.options.distDir;
    const stylesheets = (await fs.readdir(distDir)).filter((name) => name.endsWith(".css"));
    await page.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== ORIGIN) {
        await route.abort();
        return;
      }
      if (url.pathname === "/") {
        const links = stylesheets.map((name) => `<link rel="stylesheet" href="/${name}">`).join("");
        await route.fulfill({
          contentType: "text/html",
          body: `<!doctype html><html><head><meta charset="utf-8">${links}</head><body></body><script type="module" src="/browserEntry.js"></script></html>`
        });
        return;
      }
      if (url.pathname === "/item") {
        const src = url.searchParams.get("src") ?? "";
        const bytes = await this.loadBytes(src, url.searchParams.get("page") ?? "/").catch(() => null);
        const extension = src.split(/[?#]/)[0].split(".").pop()?.toLowerCase() ?? "";
        await route.fulfill(
          bytes
            ? { contentType: CONTENT_TYPES[extension] ?? "application/octet-stream", body: Buffer.from(bytes) }
            : { status: 404, body: "" }
        );
        return;
      }
      const file = path.join(distDir, path.basename(decodeURIComponent(url.pathname)));
      try {
        const body = await fs.readFile(file);
        await route.fulfill({ contentType: CONTENT_TYPES[path.extname(file).slice(1)] ?? "application/octet-stream", body });
      } catch {
        await route.fulfill({ status: 404, body: "" });
      }
    });
    await page.exposeFunction("powerwikiLoadBytes", async (src: string, pagePath: string) => {
      const bytes = await this.loadBytes(src, pagePath).catch(() => null);
      return bytes ? Buffer.from(bytes).toString("base64") : null;
    });
    await page.goto(`${ORIGIN}/`);
    await page.waitForFunction(() => Boolean(window.powerwikiRender), undefined, { timeout: 30_000 });
  }

  /** Parses a Mermaid diagram; the parser's own message when it is invalid. */
  public validateMermaid(source: string): Promise<{ ok: boolean; error?: string }> {
    return this.run(undefined, (page) => page.evaluate((text) => window.powerwikiRender.validateMermaid(text), source));
  }

  /** Renders a Mermaid diagram to PNG, or returns the error. */
  public previewMermaid(source: string, theme: "light" | "dark"): Promise<{ png?: Buffer; error?: string }> {
    return this.run(undefined, async (page) => {
      const validation = await page.evaluate((text) => window.powerwikiRender.validateMermaid(text), source);
      if (!validation.ok) {
        return { error: validation.error };
      }
      const result = await page.evaluate(([text, mode]) => window.powerwikiRender.renderDiagram(text, mode), [source, theme] as const);
      if (!result.ok) {
        return { error: result.error };
      }
      return { png: await page.locator("#pw-diagram").screenshot() };
    });
  }

  public exportWord(pages: readonly RenderPage[], loadBytes: LoadBytes, template?: Uint8Array): Promise<Buffer> {
    return this.run(loadBytes, async (page) => {
      const base64 = await page.evaluate(
        ([list, templateBase64]) => window.powerwikiRender.exportWord(list, templateBase64),
        [pages, template ? Buffer.from(template).toString("base64") : undefined] as const
      );
      return Buffer.from(base64, "base64");
    });
  }

  public exportPdf(pages: readonly RenderPage[], loadBytes: LoadBytes): Promise<Buffer> {
    return this.run(loadBytes, async (page) => {
      await page.evaluate((list) => window.powerwikiRender.layoutForPdf(list), pages);
      await page.emulateMedia({ media: "print" });
      return page.pdf({
        format: "A4",
        printBackground: true,
        margin: { top: "18mm", bottom: "18mm", left: "16mm", right: "16mm" }
      });
    });
  }
}
