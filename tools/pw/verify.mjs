// PowerWiki smoke test. Reaches into the extension's cross-origin iframe to
// assert real behavior: rendering + byline, enrichment surviving navigation,
// and image upload actually rendering (which also proves the attachments API
// base64 body is correct). Requires a signed-in profile — run `npm run pw:auth`
// once first. Screenshots and a summary are written to tools/pw/artifacts/.
import fs from "node:fs";
import path from "node:path";
import JSZip from "jszip";
import {
  ARTIFACTS_DIR,
  browserRequestContext,
  HUB,
  launch,
  deleteAttachments,
  findWiki,
  COLLECTION_URL,
  PROJECT,
  sweepSmokeAttachments,
  openWikiPage,
  powerWikiFrame,
  readLoadedVersion,
  sleep,
} from "./lib.mjs";
import { runSpeedBudget } from "./speedBudget.mjs";

// A valid 1x1 PNG — if the attachments body encoding is wrong the stored bytes
// won't decode and the <img> will have naturalWidth 0.
const PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

const failures = [];

// Chromium 1243 segfaults in the browser process on the download path (see
// AGENTS.md). When it goes, every remaining step fails with the same "target
// closed" message, and the run reads as a dozen product regressions instead of
// one infrastructure crash. Report it once, in those terms, and stay quiet
// afterwards.
const BROWSER_GONE = /Target (page, context or browser has been closed|closed)|Browser has been closed/;
let browserGone = false;

function check(condition, message) {
  if (!condition && BROWSER_GONE.test(message)) {
    if (browserGone) {
      return;
    }
    browserGone = true;
    message =
      "the browser crashed mid-run (Chromium SIGSEGV, not a product failure) - " +
      `the remaining checks did not run. First symptom: ${message}`;
  }
  console.log(`${condition ? "PASS" : "FAIL"}: ${message}`);
  if (!condition) {
    failures.push(message);
  }
}

// Hash navigation inside the hub is same-document, so the previous page's DOM
// is still on screen right after openWikiPage returns. Wait for the header to
// name the page we asked for before asserting on (or exporting) its content.
async function waitForPageTitle(frame, title, timeout = 60000) {
  await frame.waitForFunction(
    (expected) => document.querySelector(".powerwiki-header-title h1")?.textContent?.trim() === expected,
    title,
    { timeout }
  );
}

// Best-effort return to view mode (and close any dialog) so one failed
// editor test can't cascade into the next by leaving the app mid-edit.
async function leaveEditor(page, frame) {
  try {
    await page.keyboard.press("Escape");
    const cancel = await frame.$(
      '.wiki-editor-toolbar-actions button:has-text("Cancel"), .wiki-section-editor-actions button:has-text("Cancel"), .wiki-export-close'
    );
    if (cancel) {
      await cancel.click();
      await sleep(400);
    }
  } catch {
    // ignore
  }
}

// A check that opened the comments (or linked work items) drawer closes it when
// it is done. Docked beside the page at 1600px the drawer stays open from page
// to page by design, so one left open follows every later check, and on a
// phone it is a sheet over the whole page (canary 1.20.0.121: the work item
// tree's 390px checks found the comments sheet from the suggested-edit check).
async function closeDrawers(frame) {
  try {
    for (const close of await frame.$$(".powerwiki-sidecar .powerwiki-sidecar-close")) {
      await close.click();
    }
  } catch {
    // The page may have moved on; the next check starts from Home regardless.
  }
}

// A temporary page must not be on screen when it is deleted. The query-chart
// check used to delete its page while it was still open, leaving the app on a
// page that no longer existed, and on one run the checks after it timed out.
// Callers return to Home before deleting, and again after, so the next check
// always starts from a normal page.
async function returnHome(page, currentFrame) {
  try {
    const homeFrame = await openWikiPage(page, "#/Home");
    await waitForPageTitle(homeFrame, "Home", 30000);
    return homeFrame;
  } catch {
    return currentFrame;
  }
}

fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });
// Headless by default. verify is unattended, and the crash that keeps killing
// it is a segfault in the *browser process* on the download path - headless has
// no download UI to crash in. Set PW_HEADED=1 to watch a run in the Xvfb
// session instead; `npm run pw:auth` is always headed, because signing in needs
// a real window.
const { context, page } = await launch({ headless: process.env.PW_HEADED !== "1" });
const authenticatedRequestContext = browserRequestContext(page);
// Answer confirms (discard edits, delete) by accepting, and prompts (new page
// title) with the current promptResponse.
let promptResponse = "";
page.on("dialog", async (d) => {
  try {
    await d.accept(d.type() === "prompt" ? promptResponse : undefined);
  } catch {
    // dialog already handled/closed
  }
});
const consoleErrors = [];
page.on("console", (m) => {
  if (m.type() === "error") {
    consoleErrors.push(m.text());
  }
});
// A reserved non-resolving destination used to prove that raw Markdown cannot
// reach PowerWiki's authenticated image loader. It is deliberately never
// contacted: if a regression causes a request, the test fails before any real
// third-party endpoint can receive a bearer token.
const tokenLeakProbeUrl = "https://powerwiki-token-leak.invalid/collect";
let tokenLeakProbeRequested = false;
page.on("request", (request) => {
  if (request.url() === tokenLeakProbeUrl) {
    tokenLeakProbeRequested = true;
  }
});
const failedResponses = [];
let attachmentResp = null;
const uploadedAttachments = [];
page.on("response", async (r) => {
  if (r.status() >= 400) {
    failedResponses.push(`${r.status()} ${r.request().method()} ${r.url()}`);
  }
  if (r.url().includes("/attachments") && r.request().method() === "PUT") {
    try {
      const body = await r.text();
      attachmentResp = { status: r.status(), body: body.slice(0, 600) };
      // Remember what we stored so the run can delete it again afterwards. The
      // server picks the final name (it suffixes for uniqueness), so the response
      // is the only place the real path appears.
      const stored = JSON.parse(body)?.path;
      if (r.ok() && stored) {
        uploadedAttachments.push(stored);
      }
    } catch {
      attachmentResp = { status: r.status(), body: "<unreadable>" };
    }
  }
});

try {
  // Tidy up after any earlier run that died before its own cleanup could run.
  // The browser starts on about:blank, where a same-origin request to Azure
  // DevOps would fail CORS before Windows Integrated Authentication can run.
  // Establish the hub origin before the browser-backed cleanup request.
  await page.goto(HUB, { waitUntil: "domcontentloaded" });
  await sweepSmokeAttachments(authenticatedRequestContext);

  // 1. Home: rendering, work-item/query enrichment, byline.
  let frame = await openWikiPage(page, "#/Home", { timeoutMs: 300000 });
  console.log(`Loaded PowerWiki version: ${(await readLoadedVersion(frame)) || "unknown"}`);
  // The draw.io editor's Maximise covers the Azure DevOps chrome only when the
  // hub iframe may go fullscreen; otherwise it fills the iframe alone.
  const fullscreen = await frame.evaluate(() => document.fullscreenEnabled).catch(() => null);
  console.log(`Hub iframe fullscreenEnabled: ${fullscreen}`);
  await frame.waitForSelector(".powerwiki-work-item-badge-rich", { timeout: 60000 }).catch(() => {});
  await frame.waitForSelector(".powerwiki-query-table table", { timeout: 60000 }).catch(() => {});
  check(!!(await frame.$(".powerwiki-work-item-badge-rich")), "work item badge enriched on Home");
  check(!!(await frame.$(".powerwiki-query-table table")), "query table rendered on Home");
  await frame
    .waitForFunction(
      () => {
        const b = document.querySelector(".wiki-byline");
        return b && !/Not available|Loading/.test(b.textContent || "");
      },
      { timeout: 30000 }
    )
    .catch(() => {});
  const byline = await frame.$eval(".wiki-byline", (el) => el.textContent || "").catch(() => "");
  check(byline.length > 0 && !/Not available|Loading/.test(byline), "byline shows author/date on Home");
  // The split view lines its panes up by reading `data-powerwiki-line` off the
  // rendered blocks, so their absence would break scroll sync silently in the
  // real host while every sandbox test still passed. Asserting it here proves
  // the renderer plugin reached the published bundle; the sync behaviour itself
  // is above the host boundary and is covered by tools/e2e.
  // Wait rather than sample: the shell mounts before the Markdown renders, and
  // an instant check reports "missing" for a build that is merely still
  // rendering - which is indistinguishable from the feature being absent.
  await frame.waitForSelector("[data-powerwiki-line]", { timeout: 30000 }).catch(() => {});
  check(
    (await frame.$$("[data-powerwiki-line]")).length > 0,
    "rendered blocks carry their source line (split-view scroll sync)"
  );
  await page.screenshot({ path: path.join(ARTIFACTS_DIR, "01-home.png") });

  // Host tab title reflects the active page name. The extension runs in a
  // cross-origin iframe, so this is set via the host navigation service —
  // document.title inside the iframe wouldn't reach the browser tab.
  await page.waitForFunction(() => /Home/.test(document.title), { timeout: 15000 }).catch(() => {});
  check(/Home/.test(await page.title()), `host tab title reflects the page name (title=${JSON.stringify(await page.title())})`);

  // 2. Enrichment survives navigation (Home -> Showcase -> Home).
  frame = await openWikiPage(page, "#/PowerWiki%20Showcase");
  await frame.waitForSelector(".mermaid-rendered svg", { timeout: 60000 }).catch(() => {});
  check(!!(await frame.$(".mermaid-rendered svg")), "mermaid diagram rendered on Showcase");
  // The tab title tracks navigation, not just the first load.
  await page.waitForFunction(() => /Showcase/.test(document.title), { timeout: 15000 }).catch(() => {});
  check(/Showcase/.test(await page.title()), `host tab title updates on navigation (title=${JSON.stringify(await page.title())})`);
  frame = await openWikiPage(page, "#/Home");
  // Wait for the enrichment rather than assuming a fixed delay. The query table
  // re-runs a saved query on every navigation, which is slower than the work
  // item badge beside it — a bare sleep here made this assertion flaky as soon
  // as the query got slower. A generous timeout still catches the regression
  // this guards against (enrichment never coming back), it just doesn't fail on
  // a slow round trip.
  await frame.waitForSelector(".powerwiki-work-item-badge-rich", { timeout: 30000 }).catch(() => {});
  await frame.waitForSelector(".powerwiki-query-table table", { timeout: 30000 }).catch(() => {});
  check(!!(await frame.$(".powerwiki-work-item-badge-rich")), "work item badge still enriched after navigation");
  check(!!(await frame.$(".powerwiki-query-table table")), "query table still rendered after navigation");

  // 2b. Full-text search reaches the host's search service. The route differs
  // by host (Services: almsearch.dev.azure.com; Server: the collection's own
  // route), and the choice rests on the SDK's `isHosted`, which only a real host
  // reports - unit tests and the sandbox both inject it. "sequenceDiagram" is in
  // page content (Mermaid Gallery, Rendering Details) but in no title, so a hit
  // can only come from content search. An index that is still building is a
  // status notice, not a failure, and is reported as such.
  try {
    const searchBox = frame.locator(".powerwiki-header-search-input");
    await searchBox.fill("sequenceDiagram");
    const contentSection = frame.locator(".powerwiki-search-section", { hasText: "In page content" });
    await frame
      .waitForFunction(
        () => {
          const section = [...document.querySelectorAll(".powerwiki-search-section")].find((s) =>
            /In page content/.test(s.textContent || "")
          );
          return section && !/Searching…/.test(section.textContent || "") && section.querySelector(".powerwiki-search-hit, .powerwiki-search-note");
        },
        { timeout: 30000 }
      )
      .catch(() => {});
    const failure = await contentSection.locator('[role="alert"]').textContent().catch(() => null);
    const notice = await contentSection.locator('[role="status"]').textContent().catch(() => null);
    const hits = await contentSection.locator(".powerwiki-search-hit").count();
    const unavailable = await contentSection.locator(".powerwiki-search-note").first().textContent().catch(() => "");
    check(!failure, `full-text search request succeeds${failure ? ` (${failure.trim()})` : ""}`);
    check(
      hits > 0 || /indexing/i.test(notice || ""),
      `full-text search returns content hits (hits=${hits}${notice ? `, notice=${JSON.stringify(notice.trim())}` : ""}${
        hits === 0 && !notice ? `, note=${JSON.stringify((unavailable || "").trim())}` : ""
      })`
    );
    await searchBox.fill("");
  } catch (error) {
    check(false, `full-text search failed: ${error.message}`);
  }

  // Scroll resets to the top on in-app navigation. The content area persists
  // across pages (it lives outside the per-page boundary), so a scrolled page
  // would otherwise carry its scroll to the next. Uses a real in-app tree click,
  // not openWikiPage (a full reload would reset scroll on its own).
  try {
    frame = await openWikiPage(page, "#/PowerWiki%20Showcase");
    await frame.waitForSelector(".mermaid-rendered svg", { timeout: 60000 });
    await sleep(1000);
    const scrolledTo = await frame.evaluate(() => {
      const c = document.querySelector(".powerwiki-content");
      if (!c) return 0;
      c.scrollTop = c.scrollHeight;
      return c.scrollTop;
    });
    await sleep(300);
    await frame.locator(".wiki-page-tree-link", { hasText: "Home" }).first().click();
    await frame.waitForSelector(".powerwiki-query-table table", { timeout: 60000 });
    await sleep(800);
    const afterNav = await frame.evaluate(() => document.querySelector(".powerwiki-content")?.scrollTop ?? -1);
    check(
      scrolledTo > 0 && afterNav === 0,
      `content scroll resets to top on navigation (was ${scrolledTo}, now ${afterNav})`
    );
  } catch (error) {
    check(false, `scroll-reset check failed: ${error.message}`);
  }

  // 3. Image upload renders (validates the attachments base64 body).
  try {
    await frame.click(".powerwiki-header-menu-button");
    await frame.getByRole("menuitem", { name: "Edit page" }).click();
    await frame.waitForSelector(".wiki-editor-mode-select", { timeout: 30000 });
    await frame.selectOption(".wiki-editor-mode-select", "splitCode");
    // Wait for Monaco to finish loading and focus it, so the inserted reference
    // lands in a ready editor (the Image button is disabled until then anyway).
    await frame.waitForSelector(".wiki-editor-split-pane-code .monaco-editor", { timeout: 30000 });
    await frame.click(".wiki-editor-split-pane-code .monaco-editor");
    // Move to a fresh line at the end of the document so the inserted image
    // isn't dropped inside an existing code fence (which renders as text).
    await page.keyboard.press("Control+End");
    await page.keyboard.press("Enter");
    await sleep(300);
    await frame.setInputFiles('input[type="file"]', {
      name: `pw-smoke-${Date.now()}.png`,
      mimeType: "image/png",
      buffer: Buffer.from(PNG_BASE64, "base64"),
    });
    await sleep(6000);
    const diag = await frame.evaluate(() => {
      const img = document.querySelector(".wiki-editor-split-pane-preview .markdown-preview img");
      const err = document.querySelector(".wiki-format-status-error");
      const models = (window.monaco && window.monaco.editor && window.monaco.editor.getModels()) || [];
      const preview = document.querySelector(".wiki-editor-split-pane-preview .markdown-preview");
      return {
        hasImg: !!img,
        imgSrc: img ? img.getAttribute("src") : null,
        naturalWidth: img ? img.naturalWidth : 0,
        uploadError: err ? err.textContent : null,
        editorHasAttachment: models.some((m) => m.getValue().includes(".attachments")),
        editorTail: models.length ? models[0].getValue().slice(-160) : null,
        previewHtmlTail: preview ? preview.innerHTML.slice(-300) : null,
      };
    });
    console.log("upload diag:", JSON.stringify(diag));
    check(diag.hasImg && diag.naturalWidth > 0, "uploaded image renders in preview (attachments base64 body correct)");
    await page.screenshot({ path: path.join(ARTIFACTS_DIR, "02-upload.png") });
  } catch (error) {
    check(false, `image upload flow failed: ${error.message}`);
    await page.screenshot({ path: path.join(ARTIFACTS_DIR, "02-upload-error.png") });
  }

  // Rich Text mode: upload a fresh image and confirm it renders inline.
  try {
    await frame.selectOption(".wiki-editor-mode-select", "richText");
    await frame.waitForSelector(".wiki-richtext-editor", { timeout: 30000 });
    const before = await frame.$$eval(".wiki-richtext-editor img", (els) => els.length);
    await frame.click(".wiki-richtext-editor");
    await frame.setInputFiles('input[type="file"]', {
      name: `pw-smoke-rt-${Date.now()}.png`,
      mimeType: "image/png",
      buffer: Buffer.from(PNG_BASE64, "base64"),
    });
    await frame.waitForFunction(
      (n) => document.querySelectorAll(".wiki-richtext-editor img").length > n,
      before,
      { timeout: 60000 }
    );
    await sleep(1500);
    const rtOk = await frame.evaluate(() => {
      const imgs = document.querySelectorAll(".wiki-richtext-editor img");
      const img = imgs[imgs.length - 1];
      return !!img && img.complete && img.naturalWidth > 0;
    });
    check(rtOk, "uploaded image renders in the rich text editor");
    await page.screenshot({ path: path.join(ARTIFACTS_DIR, "03-richtext.png") });
  } catch (error) {
    check(false, `rich text upload failed: ${error.message}`);
    await page.screenshot({ path: path.join(ARTIFACTS_DIR, "03-richtext-error.png") });
  }

  // Create -> verify -> delete a page: a self-cleaning round-trip over the
  // create and delete write paths (leaving the editor prompts a discard confirm,
  // then a title prompt, both answered by the dialog handler above).
  try {
    const pageName = `PW-Smoke-${Date.now()}`;
    promptResponse = pageName;
    await frame.click(".powerwiki-new-page");
    await frame.waitForSelector(`[aria-label="Actions for ${pageName}"]`, { timeout: 60000 });
    check(true, "created a new page (tree shows it)");

    await frame.locator(".wiki-editor-mode-select").selectOption("richText");
    const blankEditor = frame.locator(".wiki-richtext-editor");
    await blankEditor.click();
    await page.keyboard.type("First text");
    await page.keyboard.press("Control+z");
    const blankUndo = !(await blankEditor.innerText()).includes("First text");
    await page.keyboard.press("Control+y");
    check(blankUndo && (await blankEditor.innerText()).includes("First text"), "undo and redo work on a new empty page");

    await frame.click(`[aria-label="Actions for ${pageName}"]`);
    await frame.getByRole("menuitem", { name: "Delete" }).click();
    await frame.waitForSelector(`[aria-label="Actions for ${pageName}"]`, {
      state: "detached",
      timeout: 60000,
    });
    check(true, "deleted the page (tree no longer shows it)");
  } catch (error) {
    check(false, `create/delete round-trip failed: ${error.message}`);
    await page.screenshot({ path: path.join(ARTIFACTS_DIR, "04-create-delete-error.png") });
  }


  // Query chart (AB#1949): a temporary page charting the saved query Home's
  // query table already uses must draw a Mermaid pie with at least one slice.
  // The page goes in and out through the wiki pages REST API, and is deleted
  // whether or not the check passes.
  {
    const api = authenticatedRequestContext.request;
    const chartPage = `/PW-Smoke-Chart-${Date.now()}`;
    let pagesUrl;
    let created = false;
    try {
      const wikis = (await (await api.get(`${COLLECTION_URL}/${PROJECT}/_apis/wiki/wikis?api-version=7.1`)).json()).value;
      const wiki = wikis.find((w) => w.type === "projectWiki") ?? wikis[0];
      pagesUrl = `${COLLECTION_URL}/${PROJECT}/_apis/wiki/wikis/${wiki.id}/pages`;
      const home = await api.get(`${pagesUrl}?path=${encodeURIComponent("/Home")}&includeContent=true&api-version=7.1`);
      const queryId = /:::\s*query-table\s+([\w-]+)/i.exec((await home.json()).content ?? "")?.[1];
      check(Boolean(queryId), "query chart: found the saved query Home's query table uses");
      if (queryId) {
        const put = await api.put(`${pagesUrl}?path=${encodeURIComponent(chartPage)}&api-version=7.1`, {
          headers: { "Content-Type": "application/json" },
          data: {
            content: `# Query chart smoke\n\n::: query-chart ${queryId} type=pie groupBy=System.State title="By state" :::\n`,
          },
        });
        created = put.ok();
        check(created, `query chart: created the temporary page (${put.status()})`);
      }
      if (created) {
        frame = await openWikiPage(page, `#${chartPage}`);
        await frame
          .waitForSelector(".powerwiki-query-chart pre.mermaid-rendered svg", { timeout: 60000 })
          .catch(() => {});
        const chart = await frame.evaluate(() => {
          const root = document.querySelector(".powerwiki-query-chart");
          return {
            slices: root?.querySelectorAll("pre.mermaid-rendered svg path.pieCircle").length ?? 0,
            toolbar: Boolean(root?.querySelector(".powerwiki-mermaid-tools")),
            text: (root?.textContent ?? "").slice(0, 200),
          };
        });
        check(chart.slices >= 1, `query chart: SVG pie rendered with ${chart.slices} slice(s) (${chart.text})`);
        check(chart.toolbar, "query chart: the diagram toolbar (zoom, SVG) is offered");
        await page.screenshot({ path: path.join(ARTIFACTS_DIR, "05-query-chart.png") });
      }
    } catch (error) {
      check(false, `query chart failed: ${error.message}`);
      await page.screenshot({ path: path.join(ARTIFACTS_DIR, "05-query-chart-error.png") });
    } finally {
      if (created) {
        frame = await returnHome(page, frame);
        try {
          const removed = await api.delete(`${pagesUrl}?path=${encodeURIComponent(chartPage)}&api-version=7.1`);
          check(removed.ok(), `query chart: deleted the temporary page (${removed.status()})`);
        } catch (error) {
          check(false, `query chart: could not delete ${chartPage} (${error.message})`);
        }
        frame = await returnHome(page, frame);
      }
    }
  }

  // Link embeds (AB#1948): a bare YouTube link on its own line must become a
  // sandboxed frame on the privacy-enhanced embed URL inside the packaged hub,
  // and a link with its own text must stay a link. Asserts on the element and
  // its src only - whether YouTube itself plays is not this check's business.
  // The temporary page goes in and out through the wiki pages REST API.
  {
    const api = authenticatedRequestContext.request;
    const embedPage = `/PW-Smoke-Embed-${Date.now()}`;
    let pagesUrl;
    let created = false;
    try {
      const wikis = (await (await api.get(`${COLLECTION_URL}/${PROJECT}/_apis/wiki/wikis?api-version=7.1`)).json()).value;
      const wiki = wikis.find((w) => w.type === "projectWiki") ?? wikis[0];
      pagesUrl = `${COLLECTION_URL}/${PROJECT}/_apis/wiki/wikis/${wiki.id}/pages`;
      const put = await api.put(`${pagesUrl}?path=${encodeURIComponent(embedPage)}&api-version=7.1`, {
        headers: { "Content-Type": "application/json" },
        data: {
          content:
            "# Embed smoke\n\nhttps://www.youtube.com/watch?v=dQw4w9WgXcQ\n\n" +
            "[A titled link](https://youtu.be/dQw4w9WgXcQ) stays a link.\n",
        },
      });
      created = put.ok();
      check(created, `embeds: created the temporary page (${put.status()})`);
      if (created) {
        frame = await openWikiPage(page, `#${embedPage}`);
        await frame
          .waitForSelector(".markdown-preview figure.powerwiki-embed iframe", { state: "attached", timeout: 60000 })
          .catch(() => {});
        const embed = await frame.evaluate(() => {
          const frames = [...document.querySelectorAll(".markdown-preview iframe")];
          const iframe = document.querySelector(".markdown-preview figure.powerwiki-embed iframe");
          return {
            frames: frames.length,
            src: iframe?.getAttribute("src") ?? null,
            sandbox: iframe?.getAttribute("sandbox") ?? "",
            open: document.querySelector(".markdown-preview figure.powerwiki-embed figcaption a")?.getAttribute("href") ?? null,
            titled: document.querySelectorAll('.markdown-preview a[href="https://youtu.be/dQw4w9WgXcQ"]').length,
          };
        });
        check(
          embed.frames === 1 && embed.src === "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ",
          `embeds: one frame on the nocookie embed URL (${embed.frames} frame(s), src ${embed.src})`
        );
        check(
          embed.sandbox.includes("allow-scripts") && !embed.sandbox.includes("allow-top-navigation"),
          `embeds: the frame is sandboxed (${embed.sandbox})`
        );
        check(embed.open === "https://www.youtube.com/watch?v=dQw4w9WgXcQ", "embeds: Open original links to the video");
        check(embed.titled === 1, "embeds: a link with its own text stays a link");
        await page.screenshot({ path: path.join(ARTIFACTS_DIR, "05-embed.png") });
      }
    } catch (error) {
      check(false, `embeds failed: ${error.message}`);
      await page.screenshot({ path: path.join(ARTIFACTS_DIR, "05-embed-error.png") });
    } finally {
      if (created) {
        frame = await returnHome(page, frame);
        try {
          const removed = await api.delete(`${pagesUrl}?path=${encodeURIComponent(embedPage)}&api-version=7.1`);
          check(removed.ok(), `embeds: deleted the temporary page (${removed.status()})`);
        } catch (error) {
          check(false, `embeds: could not delete ${embedPage} (${error.message})`);
        }
        frame = await returnHome(page, frame);
      }
    }
  }

  // Merge on conflict (AB#1953): someone saves the page in the built-in wiki
  // (here, the wiki pages REST API) while it is open in the PowerWiki editor.
  // PowerWiki's save is refused by the If-Match check (412), the two edits are
  // merged, the merge review appears, and "Save merged" stores both changes.
  // The page is created and deleted through the REST API, and deleted whether
  // or not the check passes, after returning to Home.
  {
    const api = authenticatedRequestContext.request;
    const mergePage = `/PW-Smoke-Merge-${Date.now()}`;
    const original = "# Merge smoke\n\nLine A: original\n\nUnchanged middle paragraph.\n\nLine B: original\n";
    let pagesUrl;
    let created = false;
    try {
      const wikis = (await (await api.get(`${COLLECTION_URL}/${PROJECT}/_apis/wiki/wikis?api-version=7.1`)).json()).value;
      const wiki = wikis.find((w) => w.type === "projectWiki") ?? wikis[0];
      pagesUrl = `${COLLECTION_URL}/${PROJECT}/_apis/wiki/wikis/${wiki.id}/pages`;
      const pageUrl = `${pagesUrl}?path=${encodeURIComponent(mergePage)}&api-version=7.1`;
      const put = await api.put(pageUrl, {
        headers: { "Content-Type": "application/json" },
        data: { content: original },
      });
      created = put.ok();
      check(created, `merge on conflict: created the temporary page (${put.status()})`);

      if (created) {
        frame = await openWikiPage(page, `#${mergePage}`);
        await frame.waitForFunction(
          () => (document.querySelector(".markdown-preview")?.textContent ?? "").includes("Line A: original"),
          undefined,
          { timeout: 60000 }
        );
        await frame.click(".powerwiki-header-menu-button");
        await frame.getByRole("menuitem", { name: "Edit page" }).click();
        await frame.waitForSelector(".wiki-editor-shell .monaco-editor", { timeout: 30000 });

        // Line A, in PowerWiki. The model is set directly so Monaco's
        // auto-closing cannot alter the text.
        await frame.evaluate(() => {
          const model = window.monaco.editor
            .getModels()
            .find((candidate) => candidate.getValue().includes("Line A: original"));
          model.setValue(model.getValue().replace("Line A: original", "Line A: changed in PowerWiki"));
        });

        // Line B, as the built-in wiki would save it: read the ETag, write with it.
        const current = await api.get(`${pageUrl}&includeContent=true`);
        const etag = current.headers()["etag"];
        const body = await current.json();
        const elsewhere = await api.put(pageUrl, {
          headers: { "Content-Type": "application/json", "If-Match": etag },
          data: { content: body.content.replace("Line B: original", "Line B: changed elsewhere") },
        });
        check(elsewhere.ok(), `merge on conflict: saved line B through the REST API (${elsewhere.status()})`);

        await frame.click('.wiki-editor-toolbar-actions button:has-text("Save")');
        const review = await frame
          .waitForSelector(".wiki-merge-review-dialog", { timeout: 60000 })
          .then(() => true)
          .catch(() => false);
        check(review, "merge on conflict: the merge review appears instead of an error");
        if (review) {
          await frame.waitForSelector(".wiki-merge-review-dialog .monaco-diff-editor", { timeout: 30000 }).catch(() => {});
          await page.screenshot({ path: path.join(ARTIFACTS_DIR, "05-merge-review.png") });
          await frame.click('.wiki-merge-review-dialog button:has-text("Save merged")');
          await frame.waitForSelector(".wiki-editor-shell", { state: "detached", timeout: 60000 });
        } else {
          const error = await frame.$eval(".wiki-editor-error", (node) => node.textContent).catch(() => "");
          check(false, `merge on conflict: save showed ${JSON.stringify(error)}`);
        }

        const stored = (await (await api.get(`${pageUrl}&includeContent=true`)).json()).content ?? "";
        check(
          stored.includes("Line A: changed in PowerWiki") && stored.includes("Line B: changed elsewhere"),
          `merge on conflict: the stored page holds both changes (${JSON.stringify(stored.slice(0, 160))})`
        );
      }
    } catch (error) {
      check(false, `merge on conflict failed: ${error.message}`);
      await page.screenshot({ path: path.join(ARTIFACTS_DIR, "05-merge-error.png") });
    } finally {
      await leaveEditor(page, frame);
      if (created) {
        try {
          // Off the page before deleting it, so the hub is not left showing it.
          frame = await openWikiPage(page, "#/Home");
          const removed = await api.delete(`${pagesUrl}?path=${encodeURIComponent(mergePage)}&api-version=7.1`);
          check(removed.ok(), `merge on conflict: deleted the temporary page (${removed.status()})`);
        } catch (error) {
          check(false, `merge on conflict: could not delete ${mergePage} (${error.message})`);
        }
      }
    }
  }

  // Anchored comments (AB#1950): select a phrase on a temporary page, comment
  // on it, and check the passage is painted (CSS Custom Highlight API) and the
  // thread quotes it; then reply, resolve, and read the comment back through
  // the REST API to check the stored text carries the `[pw-anchor]` line. The
  // page is created and deleted through the REST API (its comments go with
  // it), after returning to Home.
  {
    const api = authenticatedRequestContext.request;
    const commentPage = `/PW-Smoke-Comments-${Date.now()}`;
    const phrase = "the deployment runs nightly";
    const token = `smoke-${Date.now()}`;
    let pagesUrl;
    let pageId;
    let created = false;
    try {
      const wikis = (await (await api.get(`${COLLECTION_URL}/${PROJECT}/_apis/wiki/wikis?api-version=7.1`)).json()).value;
      const wiki = wikis.find((w) => w.type === "projectWiki") ?? wikis[0];
      pagesUrl = `${COLLECTION_URL}/${PROJECT}/_apis/wiki/wikis/${wiki.id}/pages`;
      const put = await api.put(`${pagesUrl}?path=${encodeURIComponent(commentPage)}&api-version=7.1`, {
        headers: { "Content-Type": "application/json" },
        data: { content: `# Comment smoke\n\n## Release\n\nIn production, ${phrase} at 02:00 UTC.\n` },
      });
      created = put.ok();
      check(created, `anchored comments: created the temporary page (${put.status()})`);
      if (created) {
        pageId = (await put.json()).id;
        frame = await openWikiPage(page, `#${commentPage}`);
        // Wait for the new page itself, not just the comments layer: Home has
        // the layer too, and the hub can still be showing it for a moment.
        await frame.waitForFunction(
          (needle) => {
            const layer = document.querySelector('.powerwiki-anchored-layer[data-anchored-comments="on"]');
            return Boolean(layer?.querySelector(".markdown-preview")?.textContent?.includes(needle));
          },
          phrase,
          { timeout: 60000 }
        );
        await frame.evaluate((needle) => {
          const preview = document.querySelector(".powerwiki-anchored-layer .markdown-preview");
          const walker = document.createTreeWalker(preview, NodeFilter.SHOW_TEXT);
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const at = node.data.indexOf(needle);
            if (at >= 0) {
              const range = document.createRange();
              range.setStart(node, at);
              range.setEnd(node, at + needle.length);
              window.getSelection().removeAllRanges();
              window.getSelection().addRange(range);
              node.parentElement.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
              return;
            }
          }
          throw new Error(`"${needle}" is not on the page`);
        }, phrase);
        await frame.locator(".powerwiki-anchored-offer").click({ timeout: 15000 });
        await frame.locator(".powerwiki-anchored-compose textarea").fill(`Anchored ${token}`);
        await frame.locator(".powerwiki-anchored-compose .powerwiki-comments-submit").click();

        const thread = frame.locator(".powerwiki-comments .powerwiki-comment-thread", { hasText: token });
        await thread.waitFor({ timeout: 30000 });
        const quote = await thread.locator(".powerwiki-comment-quote").innerText();
        check(quote === phrase, `anchored comments: the thread quotes the passage (${JSON.stringify(quote)})`);
        const painted = await frame
          .waitForFunction(() => (CSS.highlights?.get("pw-comment")?.size ?? 0) > 0, undefined, { timeout: 15000 })
          .then(() => frame.evaluate(() => [...CSS.highlights.get("pw-comment")][0].toString()))
          .catch(() => "");
        check(painted === phrase, `anchored comments: the passage is highlighted (${JSON.stringify(painted)})`);
        await page.screenshot({ path: path.join(ARTIFACTS_DIR, "05-anchored-comment.png") });

        const listUrl = `${pagesUrl}/${pageId}/comments?api-version=7.1-preview.1`;
        const stored = (await (await api.get(listUrl)).json()).comments ?? [];
        const root = stored.find((comment) => comment.text?.includes(token));
        check(
          Boolean(root) && /^\[pw-anchor\]: # "[A-Za-z0-9_-]+"$/m.test(root.text) && root.text.startsWith(`> ${phrase}`),
          `anchored comments: the stored text holds the quote and the anchor line (${JSON.stringify(root?.text?.slice(0, 200))})`
        );

        await thread.getByRole("button", { name: "Reply" }).click();
        await thread.locator(".powerwiki-comment-reply-compose textarea").fill(`Reply ${token}`);
        await thread.locator(".powerwiki-comment-reply-compose .powerwiki-comments-submit").click();
        const replied = await thread
          .locator(".powerwiki-comment-reply", { hasText: `Reply ${token}` })
          .waitFor({ timeout: 30000 })
          .then(() => true)
          .catch(() => false);
        check(replied, "anchored comments: a reply appears under the thread");

        // Reload so the reply is read back from the service, not from memory.
        frame = await returnHome(page, frame);
        frame = await openWikiPage(page, `#${commentPage}`);
        await frame.waitForFunction(
          (needle) =>
            Boolean(
              document
                .querySelector('.powerwiki-anchored-layer[data-anchored-comments="on"] .markdown-preview')
                ?.textContent?.includes(needle)
            ),
          phrase,
          { timeout: 60000 }
        );
        // The drawer may still be open from before; the byline button toggles it.
        if ((await frame.locator(".powerwiki-comments").count()) === 0) {
          await frame.locator(".wiki-byline-comments").first().click();
        }
        const reloaded = frame.locator(".powerwiki-comments .powerwiki-comment-thread", { hasText: token });
        const replyReloaded = await reloaded
          .locator(".powerwiki-comment-reply", { hasText: `Reply ${token}` })
          .waitFor({ timeout: 30000 })
          .then(() => true)
          .catch(() => false);
        check(replyReloaded, "anchored comments: the reply is listed under its thread after a reload");

        const resolveButton = reloaded.getByRole("button", { name: "Resolve" });
        if (await resolveButton.count()) {
          await resolveButton.click();
          const outcome = await Promise.race([
            frame
              .locator(".powerwiki-comment-group-resolved .powerwiki-comment-thread", { hasText: token })
              .waitFor({ state: "attached", timeout: 30000 })
              .then(() => "resolved"),
            // A refusal is said on the thread itself (AB#1950); Resolve is only
            // offered on the user's own threads, and this run wrote this one.
            frame
              .locator(".powerwiki-comments .powerwiki-comment-thread [role='alert']", { hasText: "Could not resolve" })
              .waitFor({ timeout: 30000 })
              .then(() => "refused"),
          ]).catch(() => "timeout");
          if (outcome === "refused") {
            const message = await frame.locator(".powerwiki-comments .powerwiki-comment-thread [role='alert']").first().innerText();
            check(false, `anchored comments: the wiki API refused Resolve on the user's own thread (${message})`);
          } else {
            check(outcome === "resolved", `anchored comments: Resolve moves the thread to Resolved (${outcome})`);
            const cleared = await frame
              .waitForFunction(() => (CSS.highlights?.get("pw-comment")?.size ?? 0) === 0, undefined, { timeout: 15000 })
              .then(() => true)
              .catch(() => false);
            check(cleared, "anchored comments: a resolved thread's highlight disappears");
            const after = (await (await api.get(listUrl)).json()).comments ?? [];
            const state = after.find((comment) => comment.id === root?.id)?.state;
            check(
              state === "resolved" || state === 1,
              `anchored comments: the service stores the resolved state (${JSON.stringify(state)})`
            );
          }
        } else {
          check(false, "anchored comments: no Resolve button on the thread");
        }
      }
    } catch (error) {
      check(false, `anchored comments failed: ${error.message}`);
      await page.screenshot({ path: path.join(ARTIFACTS_DIR, "05-anchored-comment-error.png") });
    } finally {
      await closeDrawers(frame);
      if (created) {
        frame = await returnHome(page, frame);
        try {
          const removed = await api.delete(`${pagesUrl}?path=${encodeURIComponent(commentPage)}&api-version=7.1`);
          check(removed.ok(), `anchored comments: deleted the temporary page (${removed.status()})`);
        } catch (error) {
          check(false, `anchored comments: could not delete ${commentPage} (${error.message})`);
        }
        frame = await returnHome(page, frame);
      }
    }
  }

  // Suggested edits (AB#1952): on a temporary page, "Suggest edit" opens the
  // editor in suggestion mode; submitting posts a comment (read back through
  // REST: a diff block and the hidden `[pw-suggestion]` line) and leaves the
  // page alone. Another line is then changed through REST so Apply is a real
  // three-way merge: the review appears, "Save page" stores both changes, and
  // the thread gets an "Applied" reply and (where the service allows) the
  // resolved state. The page is created and deleted through the REST API, after
  // returning to Home, whether or not the check passes.
  {
    const api = authenticatedRequestContext.request;
    const suggestPage = `/PW-Smoke-Suggest-${Date.now()}`;
    const token = `suggest-${Date.now()}`;
    const original = "# Suggestion smoke\n\nLine A: original\n\nUnchanged middle paragraph.\n\nLine B: original\n";
    let pagesUrl;
    let pageUrl;
    let pageId;
    let created = false;
    try {
      const wikis = (await (await api.get(`${COLLECTION_URL}/${PROJECT}/_apis/wiki/wikis?api-version=7.1`)).json()).value;
      const wiki = wikis.find((w) => w.type === "projectWiki") ?? wikis[0];
      pagesUrl = `${COLLECTION_URL}/${PROJECT}/_apis/wiki/wikis/${wiki.id}/pages`;
      pageUrl = `${pagesUrl}?path=${encodeURIComponent(suggestPage)}&api-version=7.1`;
      const put = await api.put(pageUrl, {
        headers: { "Content-Type": "application/json" },
        data: { content: original },
      });
      created = put.ok();
      check(created, `suggested edits: created the temporary page (${put.status()})`);

      if (created) {
        pageId = (await put.json()).id;
        frame = await openWikiPage(page, `#${suggestPage}`);
        // Wait for this page's own text before opening the menu: Home also has
        // the comments layer, and a suggestion must never land on Home.
        await frame.waitForFunction(
          () =>
            Boolean(
              document
                .querySelector('.powerwiki-anchored-layer[data-anchored-comments="on"] .markdown-preview')
                ?.textContent?.includes("Suggestion smoke")
            ),
          undefined,
          { timeout: 60000 }
        );
        await frame.click(".powerwiki-header-menu-button");
        await frame.getByRole("menuitem", { name: "Suggest edit" }).click();
        await frame.waitForSelector(".wiki-editor-suggestion-banner", { timeout: 30000 });
        await frame.waitForSelector(".wiki-editor-shell .monaco-editor", { timeout: 30000 });
        // The model is set directly so Monaco's auto-closing cannot alter the text.
        await frame.evaluate(() => {
          const model = window.monaco.editor
            .getModels()
            .find((candidate) => candidate.getValue().includes("Line A: original"));
          model.setValue(model.getValue().replace("Line A: original", "Line A: suggested in PowerWiki"));
        });
        await frame.locator('.wiki-editor-suggestion-banner input[aria-label="Summary of the suggestion"]').fill(`Suggest ${token}`);
        await frame.click('.wiki-editor-toolbar-actions button:has-text("Submit suggestion")');
        await frame.waitForSelector(".wiki-editor-shell", { state: "detached", timeout: 60000 });

        const untouched = (await (await api.get(`${pageUrl}&includeContent=true`)).json()).content ?? "";
        check(untouched === original, "suggested edits: submitting a suggestion leaves the page unchanged");

        const listUrl = `${pagesUrl}/${pageId}/comments?api-version=7.1-preview.1`;
        const stored = (await (await api.get(listUrl)).json()).comments ?? [];
        const root = stored.find((comment) => comment.text?.includes(token));
        check(
          Boolean(root) &&
            /^`{3,}diff$/m.test(root.text) &&
            root.text.includes("-Line A: original") &&
            root.text.includes("+Line A: suggested in PowerWiki") &&
            /^\[pw-suggestion\]: # "[A-Za-z0-9_-]+"$/m.test(root.text) &&
            /^\[pw-anchor\]: # "[A-Za-z0-9_-]+"$/m.test(root.text),
          `suggested edits: the stored comment holds the diff block and the hidden metadata (${JSON.stringify(root?.text?.slice(0, 240))})`
        );

        const card = frame.locator(".powerwiki-comments .powerwiki-comment-thread", { hasText: token }).locator(".powerwiki-suggestion-card");
        const shown = await card.waitFor({ timeout: 30000 }).then(() => true).catch(() => false);
        check(shown, "suggested edits: the thread shows a Suggested change card");
        await card.locator(".powerwiki-compact-diff ins").first().waitFor({ timeout: 30000 }).catch(() => {});
        await page.screenshot({ path: path.join(ARTIFACTS_DIR, "05-suggested-edit.png") });

        // Line B, as the built-in wiki would save it: read the ETag, write with it.
        const current = await api.get(`${pageUrl}&includeContent=true`);
        const etag = current.headers()["etag"];
        const body = await current.json();
        const elsewhere = await api.put(pageUrl, {
          headers: { "Content-Type": "application/json", "If-Match": etag },
          data: { content: body.content.replace("Line B: original", "Line B: changed elsewhere") },
        });
        check(elsewhere.ok(), `suggested edits: saved line B through the REST API (${elsewhere.status()})`);

        await card.locator("button", { hasText: "Apply" }).click();
        const review = await frame
          .waitForSelector(".wiki-merge-review-dialog", { timeout: 60000 })
          .then(() => true)
          .catch(() => false);
        check(review, "suggested edits: Apply opens the merge review");
        if (review) {
          await frame.waitForSelector(".wiki-merge-review-dialog .monaco-diff-editor", { timeout: 30000 }).catch(() => {});
          await frame.click('.wiki-merge-review-dialog button:has-text("Save page")');
          await frame.waitForSelector(".wiki-editor-shell", { state: "detached", timeout: 60000 });
        } else {
          const error = await frame.locator(".powerwiki-comments [role='alert']").first().innerText().catch(() => "");
          check(false, `suggested edits: Apply showed ${JSON.stringify(error)}`);
        }

        const saved = (await (await api.get(`${pageUrl}&includeContent=true`)).json()).content ?? "";
        check(
          saved.includes("Line A: suggested in PowerWiki") && saved.includes("Line B: changed elsewhere"),
          `suggested edits: the stored page holds both changes (${JSON.stringify(saved.slice(0, 160))})`
        );

        // The reply and state are written after the save; give them a moment.
        // On the canary they have taken more than ten seconds to be listed,
        // though the requests themselves succeed right after Save.
        const isApplied = (comment) => comment.parentId === root?.id && comment.text === "Applied";
        let after = [];
        for (let attempt = 0; attempt < 30; attempt += 1) {
          // Replies are only returned when asked for ($expand=Children), nested
          // under their parent; flatten them so they can be found by parentId.
          const listed = (await (await api.get(`${listUrl}&$expand=32`)).json()).comments ?? [];
          after = listed.flatMap((comment) => [comment, ...(comment.replies?.comments ?? [])]);
          if (after.some(isApplied)) break;
          await page.waitForTimeout(1000);
        }
        const answered = after.some(isApplied);
        check(answered, "suggested edits: the thread is answered \"Applied\"");
        if (!answered) {
          // Say what the thread held, so a slow write and a wrong one differ.
          const thread = after
            .filter((comment) => comment.id === root?.id || comment.parentId === root?.id)
            .map((comment) => ({
              id: comment.id,
              parentId: comment.parentId,
              state: comment.state,
              text: String(comment.text ?? "").slice(0, 80),
            }));
          console.log(`INFO: suggested edits: after 30s the thread held ${JSON.stringify(thread)} (${after.length} comments on the page)`);
        }
        // The reply alone settles it in the panel, whether or not the service
        // resolved it (only the suggestion's author can, AB#1950).
        if (!(await frame.locator(".powerwiki-comments").count())) {
          await frame.locator('[aria-label="Show comments"]').first().click().catch(() => {});
        }
        const settledInPanel = await frame
          .locator(".powerwiki-comment-group-resolved .powerwiki-comment-thread", { hasText: token })
          .locator(".powerwiki-suggestion-card-outcome", { hasText: "Applied" })
          .waitFor({ state: "attached", timeout: 45000 })
          .then(() => true)
          .catch(() => false);
        check(settledInPanel, "suggested edits: the panel shows the thread under Resolved, labelled Applied");
        if (!settledInPanel) {
          const panel = await frame
            .locator(".powerwiki-comments .powerwiki-comment-thread", { hasText: token })
            .first()
            .evaluate((thread) => ({
              inResolved: Boolean(thread.closest(".powerwiki-comment-group-resolved")),
              outcome: thread.querySelector(".powerwiki-suggestion-card-outcome")?.textContent ?? null,
              text: thread.textContent.replace(/\s+/g, " ").slice(0, 200),
            }), undefined, { timeout: 5000 })
            .catch((error) => `not in the panel (${error.message.split("\n")[0]})`);
          console.log(`INFO: suggested edits: the panel showed ${JSON.stringify(panel)}`);
        }
        const state = after.find((comment) => comment.id === root?.id)?.state;
        if (state === "resolved" || state === 1) {
          check(true, "suggested edits: the thread is resolved");
        } else {
          console.log(`INFO: suggested edits: the thread was replied to but not resolved (state ${JSON.stringify(state)})`);
        }
      }
    } catch (error) {
      check(false, `suggested edits failed: ${error.message}`);
      await page.screenshot({ path: path.join(ARTIFACTS_DIR, "05-suggested-edit-error.png") });
    } finally {
      await leaveEditor(page, frame);
      await closeDrawers(frame);
      if (created) {
        frame = await returnHome(page, frame);
        try {
          const removed = await api.delete(`${pagesUrl}?path=${encodeURIComponent(suggestPage)}&api-version=7.1`);
          check(removed.ok(), `suggested edits: deleted the temporary page (${removed.status()})`);
        } catch (error) {
          check(false, `suggested edits: could not delete ${suggestPage} (${error.message})`);
        }
        frame = await returnHome(page, frame);
      }
    }
  }

  // Work item tree (AB#1951, AB#1984): a temporary page drawing the Power Wiki
  // epic (#5, which has many child Issues) three ways. One level deep must
  // render a Mermaid flowchart with more than one node, each work item node
  // wired to open its form (a tab stop and the work item id). Two levels deep
  // is too wide to read top-down, so `auto` must draw it left to right with
  // boxes still readable at 1600x1000. `layout=list` must render the outline,
  // with state chips and each item wired to open its work item. Then, at a
  // phone's 390x844, the trees without a layout must show as lists with no
  // sideways page scroll, and "Show diagram" must switch to the diagram.
  // Nothing is clicked open: opening the form is the same host call the #1234
  // badges make. The page goes in and out through the wiki pages REST API and
  // is deleted whether or not this passes.
  {
    const api = authenticatedRequestContext.request;
    const treePage = `/PW-Smoke-Tree-${Date.now()}`;
    let pagesUrl;
    let created = false;
    try {
      const wikis = (await (await api.get(`${COLLECTION_URL}/${PROJECT}/_apis/wiki/wikis?api-version=7.1`)).json()).value;
      const wiki = wikis.find((w) => w.type === "projectWiki") ?? wikis[0];
      pagesUrl = `${COLLECTION_URL}/${PROJECT}/_apis/wiki/wikis/${wiki.id}/pages`;
      const content = [
        "# Work item tree smoke",
        "",
        "::: workitem-tree 5 depth=1 :::",
        "",
        "::: workitem-tree 5 depth=2 :::",
        "",
        "::: workitem-tree 5 depth=1 layout=list :::",
        "",
      ].join("\n");
      const put = await api.put(`${pagesUrl}?path=${encodeURIComponent(treePage)}&api-version=7.1`, {
        headers: { "Content-Type": "application/json" },
        data: { content },
      });
      created = put.ok();
      check(created, `work item tree: created the temporary page (${put.status()})`);
      if (created) {
        frame = await openWikiPage(page, `#${treePage}`);
        await frame
          .waitForSelector(".powerwiki-workitem-tree pre.mermaid-rendered svg [data-powerwiki-tree-item]", { timeout: 60000 })
          .catch(() => {});
        await frame
          .waitForFunction(
            () => Boolean(document.querySelectorAll(".powerwiki-workitem-tree")[1]?.querySelector("pre.mermaid-rendered svg [data-powerwiki-tree-item]")),
            undefined,
            { timeout: 60000 }
          )
          .catch(() => {});
        await frame.waitForSelector('.powerwiki-workitem-tree [role="tree"] [role="treeitem"]', { timeout: 60000 }).catch(() => {});
        const tree = await frame.evaluate(() => {
          const trees = [...document.querySelectorAll(".powerwiki-workitem-tree")];
          const [root, deep, listTree] = trees;
          const svg = root?.querySelector("pre.mermaid-rendered svg");
          const wired = [...(svg?.querySelectorAll("[data-powerwiki-tree-item]") ?? [])];
          const deepSvg = deep?.querySelector("pre.mermaid-rendered svg");
          const deepNodes = [...(deepSvg?.querySelectorAll("g.node[data-powerwiki-tree-item]") ?? [])];
          const widths = deepNodes.map((node) => node.getBoundingClientRect().width).filter((width) => width > 0);
          const items = [...(listTree?.querySelectorAll('[role="treeitem"][data-powerwiki-tree-item]') ?? [])];
          return {
            flowchart: svg?.getAttribute("aria-roledescription") ?? "",
            nodes: svg?.querySelectorAll("g.node").length ?? 0,
            wired: wired.length,
            focusable: wired.filter((node) => node.getAttribute("tabindex") === "0" && node.getAttribute("role") === "link").length,
            rootWired: Boolean(svg?.querySelector('[data-powerwiki-tree-item="5"]')),
            toolbar: Boolean(root?.querySelector(".powerwiki-mermaid-tools")),
            text: (root?.textContent ?? "").slice(0, 200),
            deepSource: deep?.querySelector("pre.mermaid-rendered")?.getAttribute("data-mermaid-source")?.split("\n")[0] ?? "",
            deepNodes: deepNodes.length,
            narrowestBox: widths.length > 0 ? Math.min(...widths) : 0,
            listRole: listTree?.querySelector(":scope > ul")?.getAttribute("role") ?? "",
            listItems: items.length,
            listRootWired: Boolean(listTree?.querySelector('[role="treeitem"][data-powerwiki-tree-item="5"][tabindex="0"]')),
            listChips: listTree?.querySelectorAll(".powerwiki-tree-list-state").length ?? 0,
            listToggle: Boolean(listTree?.querySelector(".powerwiki-tree-view-toggle")),
            pageScroll: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          };
        });
        check(
          tree.flowchart.includes("flowchart") && tree.nodes > 1,
          `work item tree: SVG flowchart rendered with ${tree.nodes} node(s) (${tree.text})`
        );
        check(
          tree.rootWired && tree.wired > 1 && tree.focusable === tree.wired,
          `work item tree: ${tree.wired} node(s) open their work item, ${tree.focusable} keyboard-focusable`
        );
        check(tree.toolbar, "work item tree: the diagram toolbar (zoom, SVG) is offered");
        check(tree.deepSource === "flowchart LR", `work item tree: depth 2 draws left to right under auto (${tree.deepSource || "no diagram"})`);
        check(
          tree.deepNodes > 1 && tree.narrowestBox >= 60,
          `work item tree: depth 2 boxes are readable (${tree.deepNodes} nodes, narrowest ${Math.round(tree.narrowestBox)}px)`
        );
        check(
          tree.listRole === "tree" && tree.listItems > 1 && tree.listRootWired,
          `work item tree: layout=list lists ${tree.listItems} work item(s), each opening its work item`
        );
        check(tree.listChips > 0, `work item tree: layout=list shows ${tree.listChips} state chip(s)`);
        check(!tree.listToggle, "work item tree: an explicit layout=list offers no view toggle");
        check(tree.pageScroll <= 0, `work item tree: no sideways page scroll at 1600px (${tree.pageScroll}px over)`);
        await page.screenshot({ path: path.join(ARTIFACTS_DIR, "05-workitem-tree.png") });

        // A phone: trees without a layout show as lists, and switch.
        await page.setViewportSize({ width: 390, height: 844 });
        frame = await openWikiPage(page, `#${treePage}`);
        await frame
          .waitForFunction(
            () => Boolean(document.querySelector(".powerwiki-workitem-tree")?.querySelector('[role="tree"] [role="treeitem"]')),
            undefined,
            { timeout: 60000 }
          )
          .catch(() => {});
        await sleep(1000);
        const phone = await frame.evaluate(() => {
          const trees = [...document.querySelectorAll(".powerwiki-workitem-tree")];
          return {
            layout: document.querySelector(".powerwiki-shell")?.getAttribute("data-layout") ?? "",
            views: trees.map((tree) => tree.getAttribute("data-powerwiki-tree-view") ?? ""),
            toggles: trees.map((tree) => tree.querySelector(".powerwiki-tree-view-toggle")?.textContent ?? ""),
            pageScroll: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          };
        });
        check(phone.layout === "narrow", `work item tree 390px: the phone layout is in use (${phone.layout})`);
        check(
          phone.views.join(",") === "list,list,list",
          `work item tree 390px: every tree shows as a list (${phone.views.join(",")})`
        );
        check(
          phone.toggles[0] === "Show diagram" && phone.toggles[2] === "",
          `work item tree 390px: "Show diagram" offered where the layout was not set (${JSON.stringify(phone.toggles)})`
        );
        check(phone.pageScroll <= 0, `work item tree 390px: no sideways page scroll (${phone.pageScroll}px over)`);
        await page.screenshot({ path: path.join(ARTIFACTS_DIR, "05-workitem-tree-390-list.png") });

        // On a phone the comments and linked work items drawers are full-width
        // sheets over the page. One open here is a bug (a drawer left open from
        // an earlier page, or a click on the tree that opened it), not something
        // to close and carry on past: say so rather than time out on the toggle.
        const openDrawer = await frame.evaluate(() =>
          [...document.querySelectorAll(".powerwiki-sidecar")]
            .map((drawer) => drawer.getAttribute("aria-label") || drawer.className)
            .join(", ")
        );
        if (openDrawer) {
          throw new Error(`a drawer covers the 390px page before "Show diagram" can be pressed: ${openDrawer}`);
        }
        await frame.locator(".powerwiki-workitem-tree").first().locator(".powerwiki-tree-view-toggle").click();
        const switched = await frame
          .waitForFunction(
            () => Boolean(document.querySelector(".powerwiki-workitem-tree")?.querySelector("pre.mermaid-rendered svg [data-powerwiki-tree-item]")),
            undefined,
            { timeout: 60000 }
          )
          .then(() => true)
          .catch(() => false);
        const afterSwitch = await frame.evaluate(() => ({
          toggle: document.querySelector(".powerwiki-workitem-tree .powerwiki-tree-view-toggle")?.textContent ?? "",
          pageScroll: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        }));
        check(
          switched && afterSwitch.toggle === "Show list",
          `work item tree 390px: "Show diagram" draws the diagram, which offers "${afterSwitch.toggle}"`
        );
        check(
          afterSwitch.pageScroll <= 0,
          `work item tree 390px: the diagram scrolls in its own frame, not the page (${afterSwitch.pageScroll}px over)`
        );
        await page.screenshot({ path: path.join(ARTIFACTS_DIR, "05-workitem-tree-390-diagram.png") });
      }
    } catch (error) {
      check(false, `work item tree failed: ${error.message}`);
      await page.screenshot({ path: path.join(ARTIFACTS_DIR, "05-workitem-tree-error.png") });
    } finally {
      await page.setViewportSize({ width: 1600, height: 1000 }).catch(() => {});
      if (created) {
        frame = await returnHome(page, frame);
        try {
          const removed = await api.delete(`${pagesUrl}?path=${encodeURIComponent(treePage)}&api-version=7.1`);
          check(removed.ok(), `work item tree: deleted the temporary page (${removed.status()})`);
        } catch (error) {
          check(false, `work item tree: could not delete ${treePage} (${error.message})`);
        }
        frame = await returnHome(page, frame);
      }
    }
  }

  // Section editing on a phone (AB#1982): at 390x844 the frame is narrow and
  // each heading has an edit button. On a temporary page, the middle section
  // is opened, a photo added (a 1x1 PNG through the chooser "Add photo" opens:
  // the attachments API is create-only, so it stays in the wiki, as the upload
  // check's does), its text changed and saved. Through REST, everything before
  // and after that section must be byte for byte what was stored, and the
  // section must hold the change and the photo's link. The page is created and
  // deleted through the REST API, after returning to Home.
  {
    const api = authenticatedRequestContext.request;
    const sectionPage = `/PW-Smoke-Section-${Date.now()}`;
    const original = [
      "# Section smoke",
      "",
      "Intro stays as it is.",
      "",
      "## Alpha",
      "",
      "Alpha stays as it is.",
      "",
      "```",
      "## not a heading",
      "```",
      "",
      "## Beta",
      "",
      "Beta original.",
      "",
      "## Gamma",
      "",
      "Gamma stays as it is.",
      "",
    ].join("\r\n");
    let pagesUrl;
    let pageUrl;
    let created = false;
    try {
      const wikis = (await (await api.get(`${COLLECTION_URL}/${PROJECT}/_apis/wiki/wikis?api-version=7.1`)).json()).value;
      const wiki = wikis.find((w) => w.type === "projectWiki") ?? wikis[0];
      pagesUrl = `${COLLECTION_URL}/${PROJECT}/_apis/wiki/wikis/${wiki.id}/pages`;
      pageUrl = `${pagesUrl}?path=${encodeURIComponent(sectionPage)}&api-version=7.1`;
      const put = await api.put(pageUrl, { headers: { "Content-Type": "application/json" }, data: { content: original } });
      created = put.ok();
      check(created, `section editing: created the temporary page (${put.status()})`);

      if (created) {
        // What the service stored is the baseline, whatever it did to the line breaks.
        const before = (await (await api.get(`${pageUrl}&includeContent=true`)).json()).content ?? "";
        await page.setViewportSize({ width: 390, height: 844 });
        frame = await openWikiPage(page, `#${sectionPage}`);
        await frame.waitForFunction(
          () => (document.querySelector(".markdown-preview")?.textContent ?? "").includes("Beta original."),
          undefined,
          { timeout: 60000 }
        );
        const buttons = await frame.$$eval(".markdown-preview .powerwiki-section-edit", (nodes) =>
          nodes.map((node) => node.getAttribute("aria-label"))
        );
        check(
          buttons.join("|") === "Edit section: Section smoke|Edit section: Alpha|Edit section: Beta|Edit section: Gamma",
          `section editing 390px: an edit button on each heading and none in the fence (${JSON.stringify(buttons)})`
        );

        await frame.click('.markdown-preview .powerwiki-section-edit[aria-label="Edit section: Beta"]');
        const textarea = frame.locator(".wiki-section-editor-text");
        await textarea.waitFor({ timeout: 30000 });
        const opened = await textarea.inputValue();
        check(opened.startsWith("## Beta") && !opened.includes("Gamma"), `section editing: only the section is open (${JSON.stringify(opened)})`);

        // The photo first, at the end of the section's text.
        await textarea.evaluate((element) => {
          element.focus();
          element.setSelectionRange(element.value.length, element.value.length);
        });
        const chooser = page.waitForEvent("filechooser", { timeout: 15000 });
        await frame.click(".wiki-section-toolbar-photo");
        await (await chooser).setFiles({ name: `pw-smoke-section-${Date.now()}.png`, mimeType: "image/png", buffer: Buffer.from(PNG_BASE64, "base64") });
        const linked = await frame
          .waitForFunction(() => /\]\(\/\.attachments\/pw-smoke-section-/.test(document.querySelector(".wiki-section-editor-text")?.value ?? ""), undefined, {
            timeout: 60000,
          })
          .then(() => true)
          .catch(() => false);
        check(linked, "section editing: Add photo uploaded the image and inserted its link");

        const withPhoto = await textarea.inputValue();
        await textarea.fill(withPhoto.replace("Beta original.", "Beta changed on a phone."));
        await page.screenshot({ path: path.join(ARTIFACTS_DIR, "05-section-editor-390.png") });
        await frame.click('.wiki-section-editor-primary:has-text("Save")');
        await frame.waitForSelector(".wiki-section-editor", { state: "detached", timeout: 60000 });

        const stored = (await (await api.get(`${pageUrl}&includeContent=true`)).json()).content ?? "";
        const betaStart = before.indexOf("## Beta");
        const gammaStart = before.indexOf("## Gamma");
        const head = before.slice(0, betaStart);
        const tail = before.slice(gammaStart);
        const section = stored.slice(head.length, stored.length - tail.length);
        check(
          stored.startsWith(head) && stored.endsWith(tail),
          `section editing: everything outside the section is stored unchanged (${JSON.stringify(stored.slice(0, 200))})`
        );
        check(
          section.includes("Beta changed on a phone.") && !section.includes("Beta original.") && (!linked || section.includes("/.attachments/pw-smoke-section-")),
          `section editing: the section holds the change${linked ? " and the photo" : ""} (${JSON.stringify(section)})`
        );
      }
    } catch (error) {
      check(false, `section editing failed: ${error.message}`);
      await page.screenshot({ path: path.join(ARTIFACTS_DIR, "05-section-editor-error.png") });
    } finally {
      await leaveEditor(page, frame);
      await page.setViewportSize({ width: 1600, height: 1000 }).catch(() => {});
      if (created) {
        frame = await returnHome(page, frame);
        try {
          const removed = await api.delete(`${pagesUrl}?path=${encodeURIComponent(sectionPage)}&api-version=7.1`);
          check(removed.ok(), `section editing: deleted the temporary page (${removed.status()})`);
        } catch (error) {
          check(false, `section editing: could not delete ${sectionPage} (${error.message})`);
        }
        frame = await returnHome(page, frame);
      }
    }
  }

  // Reading on a phone (AB#1980): at 390x844 a temporary page with headings,
  // a wide table, a Mermaid diagram and a code block. The wide table must be
  // cards with a toggle back to a table; "On this page" must jump to a heading
  // and put `&anchor=` in the address; a tap on the diagram must open the
  // full-screen viewer inside the frame, which closes; and Copy must copy from
  // the hub frame, where the Clipboard API is blocked (execCommand fallback).
  // The page goes in and out through the wiki pages REST API, after returning
  // to Home, whether or not this passes.
  {
    const api = authenticatedRequestContext.request;
    const readingPage = `/PW-Smoke-Reading-${Date.now()}`;
    let pagesUrl;
    let created = false;
    try {
      const wikis = (await (await api.get(`${COLLECTION_URL}/${PROJECT}/_apis/wiki/wikis?api-version=7.1`)).json()).value;
      const wiki = wikis.find((w) => w.type === "projectWiki") ?? wikis[0];
      pagesUrl = `${COLLECTION_URL}/${PROJECT}/_apis/wiki/wikis/${wiki.id}/pages`;
      const content = [
        "# Reading smoke",
        "",
        "## Reading table",
        "",
        "| Name | Owner | State | Due | Notes |",
        "| --- | --- | --- | --- | --- |",
        "| Alpha | Ana | Active | Monday | **bold** |",
        "| Bravo | | Closed | | [link](https://example.com) |",
        "",
        "## Reading diagram",
        "",
        "```mermaid",
        "flowchart LR",
        "  A[Write] --> B[Review] --> C[Publish] --> D[Read on a phone]",
        "```",
        "",
        "## Reading code",
        "",
        "```bash",
        "npm run pw:verify-reading-smoke",
        "```",
        "",
      ].join("\n");
      const put = await api.put(`${pagesUrl}?path=${encodeURIComponent(readingPage)}&api-version=7.1`, {
        headers: { "Content-Type": "application/json" },
        data: { content },
      });
      created = put.ok();
      check(created, `reading 390px: created the temporary page (${put.status()})`);
      if (created) {
        await page.setViewportSize({ width: 390, height: 844 });
        frame = await openWikiPage(page, `#${readingPage}`);
        await frame.waitForSelector(".markdown-preview pre.mermaid-rendered svg", { timeout: 60000 }).catch(() => {});
        await sleep(1000);
        const drawer = await frame.evaluate(() => document.querySelectorAll(".powerwiki-sidecar").length);
        if (drawer) {
          await closeDrawers(frame);
        }

        // Cards, and the toggle.
        const cards = await frame.evaluate(() => {
          const table = document.querySelector(".markdown-preview table");
          const cell = table?.querySelector("tbody tr td:nth-child(2)");
          return {
            layout: document.querySelector(".powerwiki-shell")?.getAttribute("data-layout") ?? "",
            view: table?.getAttribute("data-pw-view") ?? "",
            label: cell?.getAttribute("data-pw-label") ?? "",
            shown: cell ? getComputedStyle(cell, "::before").content : "",
            toggle: document.querySelector(".powerwiki-table-view-toggle")?.textContent ?? "",
            pageScroll: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          };
        });
        check(cards.layout === "narrow", `reading 390px: the phone layout is in use (${cards.layout})`);
        check(
          cards.view === "cards" && cards.label === "Owner" && cards.shown.includes("Owner"),
          `reading 390px: the wide table is cards, values labelled (${JSON.stringify(cards)})`
        );
        check(cards.pageScroll <= 0, `reading 390px: no sideways page scroll (${cards.pageScroll}px over)`);
        await page.screenshot({ path: path.join(ARTIFACTS_DIR, "05r-reading-390-cards.png") });
        await frame.locator(".powerwiki-table-view-toggle").click();
        const asTable = await frame.evaluate(() => ({
          view: document.querySelector(".markdown-preview table")?.getAttribute("data-pw-view") ?? "",
          toggle: document.querySelector(".powerwiki-table-view-toggle")?.textContent ?? "",
        }));
        check(
          asTable.view === "table" && asTable.toggle === "Show as cards",
          `reading 390px: the toggle shows the table (${JSON.stringify(asTable)})`
        );
        await frame.locator(".powerwiki-table-view-toggle").click();

        // On this page.
        await frame.locator(".powerwiki-outline-button").click();
        await frame.waitForSelector(".powerwiki-outline-sheet", { timeout: 10000 });
        const outline = await frame.$$eval(".powerwiki-outline-item", (items) => items.map((item) => item.textContent));
        check(
          outline.includes("Reading diagram") && outline.includes("Reading code"),
          `reading 390px: On this page lists the headings (${outline.join(" | ")})`
        );
        await page.screenshot({ path: path.join(ARTIFACTS_DIR, "05r-reading-390-outline.png") });
        await frame.locator(".powerwiki-outline-item", { hasText: "Reading code" }).click();
        const anchored = await page
          .waitForFunction(() => /anchor=reading-code/.test(window.location.href), undefined, { timeout: 15000 })
          .then(() => true)
          .catch(() => false);
        check(anchored, `reading 390px: On this page puts the anchor in the address (${page.url()})`);
        // The jump scrolls the page's own scroller, never the document (#190:
        // a scrolled document lifts the whole app, bar and all). The heading
        // comes to the top where the page is long enough; "Reading code" is the
        // last section of a short page, so the scroller may end first, and
        // then the heading must be on screen with the page scrolled to its end.
        // (Canaries before 1.20.0.132 passed "top < 240" only because the
        // document scrolled too, lifting the app.)
        const measureJump = () =>
          frame.evaluate(() => {
            const heading = document.getElementById("reading-code")?.getBoundingClientRect();
            const content = document.querySelector(".powerwiki-content");
            const visibleTop = content?.getBoundingClientRect().top ?? 0;
            const visibleBottom =
              document.querySelector(".powerwiki-bottom-bar")?.getBoundingClientRect().top ?? window.innerHeight;
            return {
              top: heading ? Math.round(heading.top) : null,
              bottom: heading ? Math.round(heading.bottom) : null,
              visibleTop: Math.round(visibleTop),
              visibleBottom: Math.round(visibleBottom),
              scrolled: content ? Math.round(content.scrollTop) : 0,
              atEnd: content ? content.scrollTop >= content.scrollHeight - content.clientHeight - 2 : false,
              documentScrolled: Math.round(document.scrollingElement?.scrollTop ?? 0),
              shellTop: Math.round(document.querySelector(".powerwiki-shell")?.getBoundingClientRect().top ?? 0),
            };
          });
        const jumpedInView = (m) =>
          m.top !== null &&
          m.documentScrolled === 0 &&
          m.shellTop === 0 &&
          m.scrolled > 0 &&
          m.top >= m.visibleTop - 2 &&
          m.bottom <= m.visibleBottom + 2 &&
          (m.top < m.visibleTop + 240 || m.atEnd);
        let jump = await measureJump();
        for (let attempt = 0; attempt < 40 && !jumpedInView(jump); attempt += 1) {
          await sleep(250);
          jump = await measureJump();
        }
        check(jumpedInView(jump), `reading 390px: On this page scrolls to the heading, not the app (${JSON.stringify(jump)})`);

        // Copy, in the hub frame.
        await frame.evaluate(() => {
          window.__pwCopied = undefined;
          document.addEventListener(
            "copy",
            () => {
              const active = document.activeElement;
              window.__pwCopied = active && "value" in active ? active.value : String(document.getSelection());
            },
            { once: true }
          );
        });
        const copy = frame.locator(".markdown-preview pre", { hasText: "pw:verify-reading-smoke" }).locator(".powerwiki-copy-code");
        await copy.click();
        const copiedLabel = await copy
          .filter({ hasText: "Copied" })
          .waitFor({ timeout: 5000 })
          .then(() => true)
          .catch(() => false);
        const copied = await frame.evaluate(() => window.__pwCopied ?? "");
        check(
          copiedLabel && copied.includes("pw:verify-reading-smoke"),
          `reading 390px: Copy copies the code block (${copiedLabel ? "Copied" : "not copied"}, ${JSON.stringify(copied)})`
        );

        // Tap the diagram: the full-screen viewer, inside the frame.
        await frame.locator(".markdown-preview pre.mermaid-rendered").first().scrollIntoViewIfNeeded();
        await frame.locator(".markdown-preview pre.mermaid-rendered").first().click();
        const viewer = await frame
          .waitForSelector(".powerwiki-mermaid-zoom", { timeout: 10000 })
          .then(() => frame.evaluate(() => {
            const box = document.querySelector(".powerwiki-mermaid-zoom").getBoundingClientRect();
            return { width: Math.round(box.width), height: Math.round(box.height), frameWidth: document.documentElement.clientWidth, frameHeight: document.documentElement.clientHeight };
          }))
          .catch(() => undefined);
        check(
          Boolean(viewer) && viewer.width === viewer.frameWidth && viewer.height === viewer.frameHeight,
          `reading 390px: a tap opens the diagram over the whole frame (${JSON.stringify(viewer)})`
        );
        await page.screenshot({ path: path.join(ARTIFACTS_DIR, "05r-reading-390-diagram.png") });
        if (viewer) {
          await frame.locator('.powerwiki-mermaid-zoom [aria-label="Close"]').click();
          const closed = await frame
            .waitForSelector(".powerwiki-mermaid-zoom", { state: "detached", timeout: 10000 })
            .then(() => true)
            .catch(() => false);
          check(closed, "reading 390px: the diagram viewer closes");
        }
      }
    } catch (error) {
      check(false, `reading 390px failed: ${error.message}`);
      await page.screenshot({ path: path.join(ARTIFACTS_DIR, "05r-reading-error.png") });
    } finally {
      await page.setViewportSize({ width: 1600, height: 1000 }).catch(() => {});
      if (created) {
        frame = await returnHome(page, frame);
        try {
          const removed = await api.delete(`${pagesUrl}?path=${encodeURIComponent(readingPage)}&api-version=7.1`);
          check(removed.ok(), `reading 390px: deleted the temporary page (${removed.status()})`);
        } catch (error) {
          check(false, `reading 390px: could not delete ${readingPage} (${error.message})`);
        }
        frame = await returnHome(page, frame);
      }
    }
  }

  // Rendering features (callouts, heading anchors, copy-code, syntax
  // highlighting) via the split editor's live preview — set the Monaco model
  // directly so bracket auto-closing can't corrupt the [!NOTE] marker.
  try {
    // The create/delete test may have left no active page; reload Home first.
    frame = await openWikiPage(page, "#/Home");
    await frame.click(".powerwiki-header-menu-button");
    await frame.getByRole("menuitem", { name: "Edit page" }).click();
    await frame.waitForSelector(".wiki-editor-mode-select", { timeout: 30000 });
    await frame.selectOption(".wiki-editor-mode-select", "splitCode");
    await frame.waitForSelector(".wiki-editor-split-pane-code .monaco-editor", { timeout: 30000 });
    const testMd =
      "# Heading One\n\n> [!NOTE]\n> A note callout.\n\n```ts\nconst answer: number = 42;\n```\n\n" +
      `<img alt="token-leak probe" data-powerwiki-image="${tokenLeakProbeUrl}">`;
    await frame.evaluate((value) => {
      const models = window.monaco && window.monaco.editor ? window.monaco.editor.getModels() : [];
      if (models[0]) {
        models[0].setValue(value);
      }
    }, testMd);

    const preview = ".wiki-editor-split-pane-preview .markdown-preview";
    await frame.waitForSelector(`${preview} .powerwiki-callout-note`, { timeout: 30000 });
    check(true, "callout renders in the preview");
    const tokenLeakGuard = await frame.evaluate(() => {
      const image = document.querySelector('img[alt="token-leak probe"]');
      return {
        exists: !!image,
        authenticatedTarget: image?.getAttribute("data-powerwiki-image") ?? null,
      };
    });
    // The host-unit tests prove rejection happens before SDK.getAccessToken().
    // This canary check proves raw author HTML is also removed in the deployed
    // renderer, so it cannot enter that host path in the first place.
    check(
      tokenLeakGuard.exists && tokenLeakGuard.authenticatedTarget === null && !tokenLeakProbeRequested,
      "crafted image target is stripped and never requested (no token-leak path)"
    );
    check(!!(await frame.$(`${preview} .powerwiki-heading-anchor`)), "heading permalink anchor present");
    check(!!(await frame.$(`${preview} pre .powerwiki-copy-code`)), "copy-code button present");
    await frame.waitForSelector(`${preview} pre code.hljs`, { timeout: 15000 });
    check(true, "code block is syntax-highlighted");
    // #28: clicking copy actually copies — the button flips to "Copied" only when
    // the write succeeds (via the execCommand fallback in the sandboxed iframe).
    await frame.click(`${preview} pre .powerwiki-copy-code`);
    const copyOk = await frame
      .waitForFunction(
        (sel) => document.querySelector(`${sel} pre .powerwiki-copy-code`)?.textContent === "Copied",
        preview,
        { timeout: 5000 }
      )
      .then(() => true)
      .catch(() => false);
    check(copyOk, "copy-code button copies (button shows Copied)");
    await page.screenshot({ path: path.join(ARTIFACTS_DIR, "05-rendering.png") });
  } catch (error) {
    check(false, `rendering features failed: ${error.message}`);
    await page.screenshot({ path: path.join(ARTIFACTS_DIR, "05-rendering-error.png") });
  }

  // Footnotes stay within the extension iframe and preserve their source when
  // switching edit modes. The draft is not saved to the wiki.
  try {
    const footnoteMd = "# Footnotes\n\nReference[^note].\n\n[^note]: A canary footnote.\n";
    await frame.evaluate((value) => window.monaco.editor.getModels()[0].setValue(value), footnoteMd);
    const preview = ".wiki-editor-split-pane-preview .markdown-preview";
    await frame.waitForSelector(`${preview} .footnote-item`, { timeout: 30000 });
    const noteText = await frame.$eval(`${preview} .footnote-item`, (item) => item.textContent);
    check(noteText.includes("A canary footnote."), "footnote renders in the packaged extension");
    await frame.evaluate(() => {
      window.__footnoteTargets = [];
      window.__footnoteScroll = Element.prototype.scrollIntoView;
      Element.prototype.scrollIntoView = function (...args) {
        window.__footnoteTargets.push(this.id);
        return window.__footnoteScroll.apply(this, args);
      };
    });
    try {
      await frame.click(`${preview} .footnote-ref a[href]`);
      await frame.click(`${preview} .footnote-backref`);
      const targets = await frame.evaluate(() => window.__footnoteTargets);
      check(targets.includes("footnote1") && targets.includes("footnote-ref1"), "footnote links navigate within the preview");
    } finally {
      await frame.evaluate(() => { Element.prototype.scrollIntoView = window.__footnoteScroll; });
    }
    await frame.selectOption(".wiki-editor-mode-select", "richText");
    await frame.waitForSelector(".wiki-richtext-editor");
    const richFootnote = await frame.locator(".wiki-richtext-footnote").innerText();
    const richReference = await frame.locator(".wiki-richtext-footnote-ref").first().innerText();
    check(richReference === "[1]" && richFootnote.includes("A canary footnote."), "rich text renders the footnote reference and content");
    await frame.click(".wiki-richtext-editor h1");
    await page.keyboard.press("Control+Home");
    await page.keyboard.type("Updated ");
    await frame.evaluate(() => {
      const paragraph = document.querySelector(".wiki-richtext-editor p");
      const range = document.createRange();
      range.selectNodeContents(paragraph);
      range.collapse(false);
      const selection = document.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
    });
    promptResponse = "Rich text note";
    await frame.click('.wiki-richtext-toolbar button[title="Insert a footnote"]');
    await frame.getByRole("menuitem", { name: "New footnote" }).click();
    await frame.waitForSelector(".wiki-richtext-editor [data-powerwiki-footnote-definition]", { timeout: 10000 });
    await frame.evaluate(() => {
      const paragraph = document.querySelector(".wiki-richtext-editor p");
      const range = document.createRange();
      range.selectNodeContents(paragraph);
      range.collapse(false);
      const selection = document.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
    });
    await frame.click('.wiki-richtext-toolbar button[title="Insert a footnote"]');
    await frame.getByRole("menuitem", { name: "Reference 1" }).click();
    await frame.selectOption(".wiki-editor-mode-select", "splitCode");
    await frame.waitForSelector(".wiki-editor-split-pane-code .monaco-editor", { timeout: 30000 });
    const restored = await frame.evaluate(() => window.monaco.editor.getModels()[0].getValue());
    check(restored.includes("Reference[^note]") && restored.includes("[^note]: A canary footnote.") && restored.includes("Updated"), "footnote Markdown survives rich-text editing");
    check(restored.includes("[^1][^1]") && restored.includes("[^1]: Rich text note"), "rich-text toolbar creates and reuses footnotes");
    await frame.evaluate(() => window.monaco.editor.getModels()[0].setValue("# Notes\n\nNamed[^n] repeated[^n]. [^caret](https://example.com). Match with ^[a-z]+$.\n\n[^n]: Original note\nContinuation line.\n\nSeparate paragraph."));
    await frame.selectOption(".wiki-editor-mode-select", "richText");
    await frame.waitForSelector(".wiki-richtext-editor .wiki-richtext-footnote");
    const numbers = await frame.locator(".wiki-richtext-editor .wiki-richtext-footnote-ref").allInnerTexts();
    check(JSON.stringify(numbers) === JSON.stringify(["[1]", "[1:1]"]) && (await frame.locator(".wiki-richtext-editor").innerText()).includes("Match with ^[a-z]+$"), "rich text displays repeated footnotes and keeps caret-bracket text literal");
    const wrappedNote = await frame.locator(".wiki-richtext-footnote").innerText();
    check(wrappedNote.includes("Continuation line.") && !wrappedNote.includes("Separate paragraph."), "rich text keeps a wrapped continuation inside its footnote");
    await frame.locator(".wiki-richtext-editor h1").click();
    await page.keyboard.press("End");
    await page.keyboard.type(" before");
    await frame.getByRole("button", { name: "Edit footnote n" }).click();
    await frame.getByLabel("Footnote text (Markdown)").fill("Updated note");
    await frame.getByRole("button", { name: "Apply" }).click();
    await frame.locator(".wiki-richtext-editor h1").click();
    await page.keyboard.press("End");
    await page.keyboard.type(" after");
    await page.keyboard.press("Control+z");
    const afterTypingUndo = !(await frame.locator(".wiki-richtext-editor h1").innerText()).includes("after");
    await page.keyboard.press("Control+z");
    const afterNoteUndo = (await frame.locator(".wiki-richtext-footnote").innerText()).includes("Original note");
    await page.keyboard.press("Control+z");
    const afterEarlierUndo = !(await frame.locator(".wiki-richtext-editor h1").innerText()).includes("before");
    await page.keyboard.press("Control+y");
    await page.keyboard.press("Control+y");
    await page.keyboard.press("Control+y");
    const redoComplete = (await frame.locator(".wiki-richtext-editor h1").innerText()).includes("before after") && (await frame.locator(".wiki-richtext-footnote").innerText()).includes("Updated note");
    check(afterTypingUndo && afterNoteUndo && afterEarlierUndo && redoComplete, "undo and redo span edits before and after a footnote change");
    const paragraph = frame.locator(".wiki-richtext-editor p").first();
    await paragraph.click();
    await page.keyboard.press("End");
    await page.keyboard.type(" temporary");
    await page.keyboard.press("Control+z");
    await page.keyboard.type(" continuation");
    check((await paragraph.innerText()).includes("continuation"), "undo restores the caret in the original paragraph");
    await page.keyboard.press("Control+z");
    await frame.selectOption(".wiki-editor-mode-select", "splitCode");
    await frame.waitForSelector(".wiki-editor-split-pane-code .monaco-editor", { timeout: 30000 });
    const edited = await frame.evaluate(() => window.monaco.editor.getModels()[0].getValue());
    check(edited.includes("[^n]: Updated note") && edited.includes("repeated[^n]") && edited.includes("[^caret](https://example.com)") && edited.includes("Separate paragraph."), "rich text edits named footnotes and preserves repeated references, caret links and body text");
    await frame.evaluate(() => {
      const model = window.monaco.editor.getModels()[0];
      model.setValue("Canary text\n\n");
      window.monaco.editor.getEditors()[0].setPosition(model.getPositionAt(model.getValueLength()));
    });
    await frame.click('button[title="Insert a footnote"]');
    await frame.getByRole("menuitem", { name: "New footnote" }).click();
    const inserted = await frame.evaluate(() => window.monaco.editor.getModels()[0].getValue());
    check(inserted.replaceAll("\r\n", "\n") === "Canary text\n\n[^1]\n\n[^1]: Footnote text\n", "footnote toolbar inserts a separate definition at the end of the document");
    await frame.evaluate(() => {
      const model = window.monaco.editor.getModels()[0];
      window.monaco.editor.getEditors()[0].setPosition({ lineNumber: 3, column: model.getLineMaxColumn(3) });
    });
    await frame.click('button[title="Insert a footnote"]');
    await frame.getByRole("menuitem", { name: "Reference 1" }).click();
    const reused = await frame.evaluate(() => window.monaco.editor.getModels()[0].getValue());
    check(reused.includes("[^1][^1]") && (reused.match(/\[\^1\]:/g) ?? []).length === 1, "footnote toolbar reuses the existing definition");
  } catch (error) {
    check(false, `footnote verification failed: ${error.message}`);
    await frame.selectOption(".wiki-editor-mode-select", "splitCode").catch(() => {});
  }

  // Headings written without a space after the hashes render as headings, with
  // the one exception that keeps "#1234" an Azure Boards work-item reference.
  try {
    const headingMd = "#Loose Heading\n\n###Third Level\n\n#1234 needs a repro\n";
    await frame.evaluate((value) => {
      const models = window.monaco && window.monaco.editor ? window.monaco.editor.getModels() : [];
      if (models[0]) {
        models[0].setValue(value);
      }
    }, headingMd);

    const preview = ".wiki-editor-split-pane-preview .markdown-preview";
    await frame.waitForSelector(`${preview} h1`, { timeout: 30000 });
    const headings = await frame.evaluate((sel) => {
      const root = document.querySelector(sel);
      const text = (node) => (node?.textContent || "").replace(/#$/, "").trim();
      return {
        h1: text(root?.querySelector("h1")),
        h3: text(root?.querySelector("h3")),
        badge: text(root?.querySelector(".powerwiki-work-item-badge")),
        headingCount: root?.querySelectorAll("h1, h2, h3, h4, h5, h6").length ?? 0,
        raw: (root?.textContent || "").includes("#Loose"),
      };
    }, preview);
    check(headings.h1 === "Loose Heading", `#Heading renders as an h1 (got "${headings.h1}")`);
    check(headings.h3 === "Third Level", `###Heading renders as an h3 (got "${headings.h3}")`);
    check(!headings.raw, "the hashes are not left as literal text");
    check(headings.badge.includes("1234"), `#1234 stays a work-item badge (got "${headings.badge}")`);
    check(headings.headingCount === 2, `#1234 did not become a heading (headings=${headings.headingCount})`);
  } catch (error) {
    check(false, `spaceless headings failed: ${error.message}`);
    await page.screenshot({ path: path.join(ARTIFACTS_DIR, "05b-headings-error.png") });
  }

  // Release B: a latest-generation Mermaid type renders (validates the diagram
  // chunk loads), and the diagram toolbar + pan/zoom overlay work.
  try {
    const mermaidMd = '```mermaid\nxychart-beta\n  title "Test"\n  x-axis [a, b, c]\n  y-axis "V" 0 --> 10\n  bar [3, 6, 9]\n```\n';
    await frame.evaluate((value) => {
      const models = window.monaco && window.monaco.editor ? window.monaco.editor.getModels() : [];
      if (models[0]) {
        models[0].setValue(value);
      }
    }, mermaidMd);

    const preview = ".wiki-editor-split-pane-preview .markdown-preview";
    await frame.waitForSelector(`${preview} pre.mermaid-rendered svg`, { timeout: 30000 });
    check(!(await frame.$(`${preview} .mermaid-error`)), "latest Mermaid type (xychart) renders without error");
    await frame.waitForSelector(`${preview} .powerwiki-mermaid-tools`, { timeout: 10000 });
    check(true, "mermaid diagram toolbar present");
    // #31: PNG export was removed (it failed on foreignObject diagrams); SVG stays.
    check(!!(await frame.$(`${preview} [data-mermaid-action="svg"]`)), "mermaid SVG download button present");
    check(!(await frame.$(`${preview} [data-mermaid-action="png"]`)), "mermaid PNG button removed");
    await frame.click(`${preview} [data-mermaid-action="zoom"]`);
    await frame.waitForSelector(".powerwiki-mermaid-zoom", { timeout: 10000 });
    check(true, "mermaid pan/zoom overlay opens");
    // #30: the overlay opens fit-to-stage, not at the tiny in-article scale 1.
    const zoomScale = await frame.evaluate(() => {
      const content = document.querySelector(".powerwiki-mermaid-zoom-content");
      const m = content && /scale\(([\d.]+)\)/.exec(content.getAttribute("style") || "");
      return m ? Number(m[1]) : 0;
    });
    check(zoomScale > 1, `mermaid zoom opens fit-to-stage (scale=${zoomScale})`);
    await page.screenshot({ path: path.join(ARTIFACTS_DIR, "06-mermaid.png") });

    // Close the zoom overlay, then make the diagram source invalid (as happens
    // mid-edit) and confirm Mermaid's "Syntax error" bomb graphic is NOT leaked
    // into the document — it used to be orphaned on document.body below the
    // editor and shove the layout.
    await page.keyboard.press("Escape").catch(() => {});

    // #152: a host theme change redraws diagrams already on the page in the
    // new theme. Flip the theme variables the way Azure DevOps does (on the
    // iframe's root, then a themeChanged event), check the diagram is redrawn
    // in the other theme, then put the real theme back.
    const themeOf = () =>
      frame.$eval(`${preview} pre.mermaid-rendered`, (node) => ({
        theme: node.getAttribute("data-mermaid-theme"),
        svgId: node.querySelector("svg")?.id ?? ""
      }));
    const before = await themeOf();
    const flipped = before.theme === "dark" ? "light" : "dark";
    const savedTheme = await frame.evaluate((mode) => {
      const root = document.documentElement.style;
      const saved = {
        background: root.getPropertyValue("--background-color"),
        text: root.getPropertyValue("--text-primary-color")
      };
      root.setProperty("--background-color", mode === "dark" ? "rgb(30, 30, 30)" : "rgb(255, 255, 255)");
      root.setProperty("--text-primary-color", mode === "dark" ? "rgba(255, 255, 255, 0.9)" : "rgba(0, 0, 0, 0.9)");
      window.dispatchEvent(new Event("themeChanged"));
      return saved;
    }, flipped);
    const redrawn = await frame
      .waitForFunction(
        ([selector, previousId]) => {
          const node = document.querySelector(`${selector} pre.mermaid-rendered`);
          const svg = node?.querySelector("svg");
          return Boolean(svg && svg.id !== previousId && node.querySelector(".powerwiki-mermaid-tools"));
        },
        [preview, before.svgId],
        { timeout: 15000 }
      )
      .then(() => true, () => false);
    const after = await themeOf();
    check(
      redrawn && after.theme !== before.theme,
      `mermaid diagram redraws on a theme change (${before.theme} -> ${after.theme})`
    );
    // Put back exactly what was inline before (Azure DevOps may set the
    // variables there itself), so later checks see the real theme.
    await frame.evaluate((saved) => {
      const root = document.documentElement.style;
      for (const [name, value] of [["--background-color", saved.background], ["--text-primary-color", saved.text]]) {
        if (value) {
          root.setProperty(name, value);
        } else {
          root.removeProperty(name);
        }
      }
      window.dispatchEvent(new Event("themeChanged"));
    }, savedTheme);

    await frame.evaluate(() => {
      const models = window.monaco && window.monaco.editor ? window.monaco.editor.getModels() : [];
      if (models[0]) {
        models[0].setValue("```mermaid\nflowchart TD\n  A --> ((( bad\n```\n");
      }
    });
    await sleep(1500);
    const bomb = await frame.evaluate(() =>
      // The bomb's text, or mermaid's temporary "d{id}" render node left on the
      // page. (A rendered diagram's SVG has id "powerwiki-mermaid-N" with no "d"
      // prefix and is legitimate, so it must not be matched here.)
      document.body.innerText.includes("Syntax error in text") ||
      !!document.querySelector('[id^="dpowerwiki-mermaid"]')
    );
    check(!bomb, "invalid mermaid does not leak the Syntax-error graphic into the page");
  } catch (error) {
    check(false, `mermaid features failed: ${error.message}`);
    await page.screenshot({ path: path.join(ARTIFACTS_DIR, "06-mermaid-error.png") });
  }

  // draw.io diagrams: a stored .drawio.png gets an "Edit diagram" affordance in
  // the preview, and the editor toolbar offers a way to create one. Guards the
  // plumbing that makes editing possible — the authored path surviving image
  // resolution, and the tools being injected onto diagram images only.
  try {
    const diagramMd = [
      "![Architecture](/.attachments/Architecture-lk9f2abc1234.drawio.png)",
      "",
      "![Screenshot](/.attachments/plain-screenshot.png)",
      "",
    ].join("\n");
    await frame.evaluate((value) => {
      const models = window.monaco && window.monaco.editor ? window.monaco.editor.getModels() : [];
      if (models[0]) {
        models[0].setValue(value);
      }
    }, diagramMd);

    const preview = ".wiki-editor-split-pane-preview .markdown-preview";
    await frame.waitForSelector(`${preview} .powerwiki-diagram-edit`, { timeout: 30000 });
    const diagrams = await frame.evaluate((sel) => {
      const root = document.querySelector(sel);
      const buttons = Array.from(root?.querySelectorAll(".powerwiki-diagram-edit") ?? []);
      return {
        count: buttons.length,
        src: buttons[0]?.getAttribute("data-powerwiki-diagram-src") ?? "",
        images: root?.querySelectorAll("img").length ?? 0,
      };
    }, preview);
    check(diagrams.count === 1, `only the .drawio.png gets an edit button (buttons=${diagrams.count})`);
    check(diagrams.images === 2, `both images still render (images=${diagrams.images})`);
    check(
      diagrams.src === "/.attachments/Architecture-lk9f2abc1234.drawio.png",
      `edit button carries the authored diagram path (got "${diagrams.src}")`
    );
    check(
      !!(await frame.$('.wiki-format-toolbar button[title*="draw.io"]')),
      "editor toolbar offers a New diagram button"
    );
  } catch (error) {
    check(false, `draw.io diagram affordances failed: ${error.message}`);
    await page.screenshot({ path: path.join(ARTIFACTS_DIR, "06b-drawio-error.png") });
  }

  // draw.io Maximize: the dialog fills the iframe, and the hub's full-screen
  // mode hides the Azure DevOps header and navigation, so the iframe itself
  // grows. Restoring gives the chrome back.
  try {
    const iframeBox = async () => (await frame.frameElement()).boundingBox();
    await frame.click('.wiki-format-toolbar button[title*="draw.io"]');
    await frame.waitForSelector(".powerwiki-drawio-maximize", { timeout: 30000 });
    const before = await iframeBox();
    await frame.click(".powerwiki-drawio-maximize");
    await sleep(1500);
    const maximized = await iframeBox();
    await page.screenshot({ path: path.join(ARTIFACTS_DIR, "06c-drawio-maximized.png") });
    console.log("drawio maximize iframe boxes:", JSON.stringify({ before, maximized }));
    check(!!(await frame.$(".powerwiki-drawio-overlay.is-maximized")), "draw.io dialog maximizes");
    check(
      maximized.width > before.width && maximized.height > before.height,
      "maximizing hides the Azure DevOps header and navigation (the iframe grows)"
    );
    await frame.click(".powerwiki-drawio-maximize");
    await sleep(1500);
    const restored = await iframeBox();
    check(
      Math.abs(restored.width - before.width) < 2 && Math.abs(restored.height - before.height) < 2,
      `restoring gives the chrome back (restored=${JSON.stringify(restored)})`
    );
    await frame.click(".powerwiki-drawio-dialog .wiki-export-close");
    await frame.waitForSelector(".powerwiki-drawio-overlay", { state: "detached", timeout: 10000 });
  } catch (error) {
    check(false, `draw.io maximize failed: ${error.message}`);
    await page.screenshot({ path: path.join(ARTIFACTS_DIR, "06c-drawio-maximize-error.png") });
  }

  // Release C: KaTeX math renders (loads the katex chunk + CSS).
  try {
    const mathMd = "Inline $E = mc^2$ and a block:\n\n$$\\int_0^1 x^2\\,dx = \\frac{1}{3}$$\n";
    await frame.evaluate((value) => {
      const models = window.monaco && window.monaco.editor ? window.monaco.editor.getModels() : [];
      if (models[0]) {
        models[0].setValue(value);
      }
    }, mathMd);

    const preview = ".wiki-editor-split-pane-preview .markdown-preview";
    await frame.waitForSelector(`${preview} .katex`, { timeout: 30000 });
    check(true, "KaTeX math renders");
    // The KaTeX <annotation> stores the exact TeX it rendered. If the equation
    // was rendered twice on top of itself (the concurrent-renderMath race) the
    // annotation is the mangled, tripled string rather than the source TeX.
    const splitAnnotation = await frame.evaluate((sel) => {
      const a = document.querySelector(`${sel} .katex annotation`);
      return a ? (a.textContent || "").trim() : null;
    }, preview);
    check(splitAnnotation === "E = mc^2", `KaTeX renders the equation once (annotation=${JSON.stringify(splitAnnotation)})`);
    // Let the KaTeX fonts finish loading so the screenshot shows real glyphs.
    await frame.evaluate(() => document.fonts.ready).catch(() => {});
    await sleep(1000);
    await page.screenshot({ path: path.join(ARTIFACTS_DIR, "07-math.png") });
  } catch (error) {
    check(false, `math rendering failed: ${error.message}`);
    await page.screenshot({ path: path.join(ARTIFACTS_DIR, "07-math-error.png") });
  }

  // The renderMath race only fires on a full page view (an async subpage list
  // re-runs the preview layout effect while KaTeX is still importing), not in the
  // split editor above — so assert directly on the Math showcase viewer page that
  // every equation's annotation is its source TeX, not a self-stacked copy.
  try {
    frame = await openWikiPage(page, "#/PowerWiki%20Showcase/Math%20with%20KaTeX");
    // The KaTeX <annotation> is present but visually hidden, so wait for attach.
    await frame.waitForSelector(".markdown-preview .katex annotation", { state: "attached", timeout: 30000 });
    await sleep(2000);
    const mathViewer = await frame.evaluate(() => {
      const annotations = Array.from(document.querySelectorAll(".markdown-preview .katex annotation")).map(
        (a) => (a.textContent || "").trim()
      );
      const firstInline = annotations[0] ?? null;
      // A stacked render repeats the same core (e.g. "mc^2") more than once.
      const stacked = annotations.filter((t) => (t.match(/mc\^?2/g) || []).length > 1);
      return { count: annotations.length, firstInline, stacked };
    });
    check(
      mathViewer.firstInline === "E = mc^2" && mathViewer.stacked.length === 0,
      `math renders once on the viewer page (first=${JSON.stringify(mathViewer.firstInline)}, stacked=${mathViewer.stacked.length})`
    );
    await frame.evaluate(() => document.fonts.ready).catch(() => {});
    await sleep(500);
    await page.screenshot({ path: path.join(ARTIFACTS_DIR, "07b-math-viewer.png") });

    // #29: heading permalinks are absolute Azure DevOps deep links (so copying
    // them works), not the default "#slug" relative to the CDN iframe.
    const heading = await frame.evaluate(() => {
      const a = document.querySelector(".markdown-preview a.powerwiki-heading-anchor");
      return a ? a.getAttribute("href") : null;
    });
    check(
      !!heading && heading.startsWith(`${COLLECTION_URL}/${PROJECT}/`) && heading.includes("&anchor="),
      `heading permalink is an absolute deep link (${JSON.stringify(heading)})`
    );

    // #29 (scroll): a deep link with &anchor= scrolls the heading near the top.
    frame = await openWikiPage(page, "#/PowerWiki%20Showcase/Math%20with%20KaTeX&anchor=display");
    await frame.waitForSelector(".markdown-preview #display", { timeout: 30000 });
    await sleep(1500);
    const headingTop = await frame.evaluate(() => {
      const h = document.querySelector(".markdown-preview #display");
      return h ? Math.round(h.getBoundingClientRect().top) : 99999;
    });
    check(headingTop < 400, `anchor deep link scrolls the heading into view (top=${headingTop})`);
  } catch (error) {
    check(false, `math viewer rendering failed: ${error.message}`);
    await page.screenshot({ path: path.join(ARTIFACTS_DIR, "07b-math-viewer-error.png") });
  }

  // AB#780: a link to another page carries an absolute Azure DevOps URL, so a
  // new tab or a copied link does not resolve against the CDN iframe. That URL
  // also carries the route in `?route=`, because signing in keeps the query and
  // drops the hash - so open it with the hash cut off, which is what a signed-out
  // reader gets back from sign-in, and expect to land on the linked page.
  try {
    frame = await openWikiPage(page, "#/PowerWiki%20Showcase");
    await frame.waitForSelector(".markdown-preview a[data-powerwiki-href]", { timeout: 60000 });
    const pageLink = await frame.$eval(".markdown-preview a[data-powerwiki-href]", (a) => ({
      href: a.getAttribute("href") || "",
      title: (a.textContent || "").trim(),
    }));
    check(
      pageLink.href.startsWith(`${COLLECTION_URL}/${PROJECT}/`) && pageLink.href.includes("?route="),
      `page links are absolute Azure DevOps URLs carrying the route (${JSON.stringify(pageLink.href)})`
    );

    await page.goto(pageLink.href.split("#")[0], { waitUntil: "domcontentloaded" });
    frame = await powerWikiFrame(page);
    const landed = await waitForPageTitle(frame, pageLink.title).then(
      () => true,
      () => false
    );
    check(landed, `a link with only its ?route= (no hash) opens "${pageLink.title}"`);
  } catch (error) {
    check(false, `page link / ?route= check failed: ${error.message}`);
    await page.screenshot({ path: path.join(ARTIFACTS_DIR, "07c-page-links-error.png") });
  }

  // The address bar carries the route in `?route=` too, kept in step with every
  // navigation, so a URL copied from it also survives sign-in (it used to hold
  // the route only in the hash and opened the home page in a fresh session).
  // Writing the query must not cost an extra Back press per page.
  try {
    frame = await openWikiPage(page, "#/Home");
    await waitForPageTitle(frame, "Home");
    await frame.locator(".wiki-page-tree-link", { hasText: "PowerWiki Showcase" }).first().click();
    await waitForPageTitle(frame, "PowerWiki Showcase");
    await page.waitForFunction(() => new URLSearchParams(location.search).has("route"), { timeout: 15000 }).catch(() => {});
    const routed = decodeURIComponent(new URL(page.url()).searchParams.get("route") ?? "");
    check(routed === "/PowerWiki Showcase", `the address bar's ?route= follows navigation (route=${JSON.stringify(routed)})`);

    const copied = page.url().split("#")[0];
    await page.goBack();
    const back = await waitForPageTitle(frame, "Home", 20000).then(
      () => true,
      () => false
    );
    check(back, `one Back returns to the previous page (url=${page.url()})`);
    // That entry was made by a hash change from outside PowerWiki (openWikiPage
    // sets location.hash), so its query has to have been brought into line.
    const backRoute = decodeURIComponent(new URL(page.url()).searchParams.get("route") ?? "");
    check(backRoute === "/Home", `?route= matches the page after Back (route=${JSON.stringify(backRoute)})`);

    // What a signed-out reader gets back from sign-in: the copied URL without its hash.
    await page.goto(copied, { waitUntil: "domcontentloaded" });
    frame = await powerWikiFrame(page);
    const reopened = await waitForPageTitle(frame, "PowerWiki Showcase").then(
      () => true,
      () => false
    );
    check(reopened, "an address-bar URL with its hash dropped still opens its page");
  } catch (error) {
    check(false, `address-bar ?route= check failed: ${error.message}`);
    await page.screenshot({ path: path.join(ARTIFACTS_DIR, "07d-address-route-error.png") });
  }

  // AB#1967: a page whose name has `+` in it opens from its deep link. The hub
  // used to write `+` into the hash raw, which Azure DevOps reads as a space, so
  // the link (and the hash poll that followed) went to a page that does not
  // exist. Opened here the way a signed-out reader gets it back from sign-in:
  // by `?route=` alone. A link in the page to one of its headings must also
  // keep that heading as `&anchor=`. The page goes in and out through the wiki
  // pages REST API and is deleted whether or not this passes.
  {
    const api = authenticatedRequestContext.request;
    const plusName = `PW-Smoke-C++ tips-${Date.now()}`;
    const plusPage = `/${plusName}`;
    // The route hash as the hub writes it: each segment escaped, `/` kept.
    const plusRoute = plusPage.split("/").map(encodeURIComponent).join("/");
    const goHome = async (current) => {
      try {
        const home = await openWikiPage(page, "#/Home");
        await waitForPageTitle(home, "Home", 30000);
        return home;
      } catch {
        return current;
      }
    };
    let pagesUrl;
    let created = false;
    try {
      const wikis = (await (await api.get(`${COLLECTION_URL}/${PROJECT}/_apis/wiki/wikis?api-version=7.1`)).json()).value;
      const wiki = wikis.find((w) => w.type === "projectWiki") ?? wikis[0];
      pagesUrl = `${COLLECTION_URL}/${PROJECT}/_apis/wiki/wikis/${wiki.id}/pages`;
      const put = await api.put(`${pagesUrl}?path=${encodeURIComponent(plusPage)}&api-version=7.1`, {
        headers: { "Content-Type": "application/json" },
        data: {
          content: `# Plus smoke\n\n[Jump to the second part](${plusRoute}#second-part)\n\n## Second part\n\nThe end.\n`,
        },
      });
      created = put.ok();
      check(created, `plus in a page name: created the temporary page (${put.status()})`);
      if (created) {
        const query = encodeURIComponent(plusRoute).replace(/%2F/g, "/");
        await page.goto(`${HUB.split(/[?#]/)[0]}?route=${query}`, { waitUntil: "domcontentloaded" });
        frame = await powerWikiFrame(page);
        const opened = await waitForPageTitle(frame, plusName).then(
          () => true,
          () => false
        );
        check(opened, `plus in a page name: its ?route= deep link opens "${plusName}"`);
        // Give the hash poll (every 500 ms) time to misread the address, which is
        // how the page used to be replaced by Page not found after loading.
        await sleep(2500);
        const still = await frame.evaluate(() => ({
          title: document.querySelector(".powerwiki-header-title h1")?.textContent?.trim() ?? "",
          notFound: Boolean(document.querySelector(".powerwiki-page-not-found")),
        }));
        check(
          still.title === plusName && !still.notFound,
          `plus in a page name: still on the page after the hash poll (title=${JSON.stringify(still.title)}, notFound=${still.notFound})`
        );
        const routed = new URL(page.url()).searchParams.get("route") ?? "";
        check(
          decodeURIComponent(routed) === plusPage || routed === plusRoute,
          `plus in a page name: ?route= still names the page (route=${JSON.stringify(routed)})`
        );

        await frame.waitForSelector(".markdown-preview a[data-powerwiki-href]", { timeout: 30000 });
        const headingHref = await frame.$eval(".markdown-preview a[data-powerwiki-href]", (a) => a.getAttribute("href") || "");
        let headingHash = "";
        try {
          headingHash = new URL(headingHref).hash;
        } catch {
          // Reported below.
        }
        check(
          headingHash === `#${plusRoute}&anchor=second-part`,
          `a page link to a heading keeps &anchor= (${JSON.stringify(headingHref)})`
        );
        await page.screenshot({ path: path.join(ARTIFACTS_DIR, "07e-plus-page-name.png") });
      }
    } catch (error) {
      check(false, `plus in a page name failed: ${error.message}`);
      await page.screenshot({ path: path.join(ARTIFACTS_DIR, "07e-plus-page-name-error.png") });
    } finally {
      if (created) {
        frame = await goHome(frame);
        try {
          const removed = await api.delete(`${pagesUrl}?path=${encodeURIComponent(plusPage)}&api-version=7.1`);
          check(removed.ok(), `plus in a page name: deleted the temporary page (${removed.status()})`);
        } catch (error) {
          check(false, `plus in a page name: could not delete ${plusPage} (${error.message})`);
        }
        frame = await goHome(frame);
      }
    }
  }

  // AB#1985: a query table PowerWiki writes must work in the BUILT-IN wiki too.
  // The built-in wiki reads a query table only with the closing ":::" on its own
  // line; the one-line form PowerWiki used to write made it fail the query and
  // drop the rest of the page. The page is written with the two-line form the
  // slash command inserts, opened in the built-in wiki, and deleted whether or
  // not this passes. The query is the one the Home page's query table runs.
  {
    const api = authenticatedRequestContext.request;
    const tablePage = `/PW-Smoke-query-table-${Date.now()}`;
    const marker = `Paragraph after the query table ${Date.now()}`;
    let pagesUrl;
    let created = false;
    try {
      const wikis = (await (await api.get(`${COLLECTION_URL}/${PROJECT}/_apis/wiki/wikis?api-version=7.1`)).json()).value;
      const wiki = wikis.find((w) => w.type === "projectWiki") ?? wikis[0];
      pagesUrl = `${COLLECTION_URL}/${PROJECT}/_apis/wiki/wikis/${wiki.id}/pages`;
      const home = await (await api.get(`${pagesUrl}?path=${encodeURIComponent("/Home")}&includeContent=true&api-version=7.1`)).json();
      const queryId = /query-table\s+([^\s:]+)/i.exec(home.content ?? "")?.[1];
      check(!!queryId, `built-in query table: found the Home page's query (${queryId})`);
      if (queryId) {
        // The slash command's form (src/app/wiki/slashCommands.ts).
        const content = `# Query table in the built-in wiki\n\n:::query-table ${queryId}\n:::\n\n${marker}\n`;
        const put = await api.put(`${pagesUrl}?path=${encodeURIComponent(tablePage)}&api-version=7.1`, {
          headers: { "Content-Type": "application/json" },
          data: { content },
        });
        created = put.ok();
        check(created, `built-in query table: created the temporary page (${put.status()})`);
      }
      if (created) {
        await page.goto(
          `${COLLECTION_URL}/${PROJECT}/_wiki/wikis/${encodeURIComponent(wiki.name)}?pagePath=${encodeURIComponent(tablePage)}`,
          { waitUntil: "domcontentloaded" }
        );
        const shown = page.getByText(/Showing \d+ results?/i).first();
        const failed = page.getByText("Error occurred in fetching query results").first();
        await Promise.race([
          shown.waitFor({ timeout: 60000 }),
          failed.waitFor({ timeout: 60000 }),
        ]).catch(() => {});
        const resultsText = (await shown.textContent({ timeout: 1000 }).catch(() => "")) ?? "";
        check(!!resultsText, `built-in query table: the built-in wiki shows its rows (${JSON.stringify(resultsText)})`);
        check(!(await failed.isVisible().catch(() => false)), "built-in query table: no \"Error occurred in fetching query results\"");
        check(
          await page.getByText(marker).first().isVisible().catch(() => false),
          "built-in query table: the paragraph after the table is still on the page"
        );
        await page.screenshot({ path: path.join(ARTIFACTS_DIR, "07f-builtin-query-table.png") });
      }
    } catch (error) {
      check(false, `built-in query table failed: ${error.message}`);
      await page.screenshot({ path: path.join(ARTIFACTS_DIR, "07f-builtin-query-table-error.png") });
    } finally {
      try {
        frame = await openWikiPage(page, "#/Home");
        await waitForPageTitle(frame, "Home", 30000);
      } catch {
        // The next check reports a hub that did not come back.
      }
      if (created) {
        try {
          const removed = await api.delete(`${pagesUrl}?path=${encodeURIComponent(tablePage)}&api-version=7.1`);
          check(removed.ok(), `built-in query table: deleted the temporary page (${removed.status()})`);
        } catch (error) {
          check(false, `built-in query table: could not delete ${tablePage} (${error.message})`);
        }
      }
    }
  }

  // AB#1986: a chart or tree comment above a query table draws a chart or a
  // tree in PowerWiki, and the BUILT-IN wiki still shows both query tables (the
  // tree query as its tree grid). Uses the shared queries "PW fallback flat"
  // and "PW fallback tree" (a tree of epic #5), looked up by path, falling
  // back to their ids. The page is deleted whether or not this passes.
  {
    const api = authenticatedRequestContext.request;
    const fallbackPage = `/PW-Smoke-fallback-${Date.now()}`;
    const marker = `Paragraph after the fallback tables ${Date.now()}`;
    let pagesUrl;
    let created = false;
    const queryId = async (queryPath, fallback) => {
      const response = await api
        .get(`${COLLECTION_URL}/${PROJECT}/_apis/wit/queries/${queryPath.split("/").map(encodeURIComponent).join("/")}?api-version=7.1`)
        .catch(() => undefined);
      const id = response?.ok() ? (await response.json()).id : undefined;
      return typeof id === "string" ? id : fallback;
    };
    try {
      const flatId = await queryId("Shared Queries/PW fallback flat", "23e3e0e7-ce7f-4999-b313-2009a368c463");
      const treeId = await queryId("Shared Queries/PW fallback tree", "be2a3b00-0fde-4d56-a66e-cc39ecd9d68f");
      const wikis = (await (await api.get(`${COLLECTION_URL}/${PROJECT}/_apis/wiki/wikis?api-version=7.1`)).json()).value;
      const wiki = wikis.find((w) => w.type === "projectWiki") ?? wikis[0];
      pagesUrl = `${COLLECTION_URL}/${PROJECT}/_apis/wiki/wikis/${wiki.id}/pages`;
      // The slash commands' forms (src/app/wiki/slashCommands.ts).
      const content = [
        "# Charts and trees that fall back",
        "",
        "<!-- powerwiki: chart type=pie groupBy=System.State -->",
        `:::query-table ${flatId}`,
        ":::",
        "",
        "<!-- powerwiki: tree -->",
        `:::query-table ${treeId}`,
        ":::",
        "",
        marker,
        "",
      ].join("\n");
      const put = await api.put(`${pagesUrl}?path=${encodeURIComponent(fallbackPage)}&api-version=7.1`, {
        headers: { "Content-Type": "application/json" },
        data: { content },
      });
      created = put.ok();
      check(created, `fallback chart and tree: created the temporary page (${put.status()})`);

      if (created) {
        // In PowerWiki: the chart and the tree, not the tables.
        frame = await openWikiPage(page, `#${fallbackPage}`);
        const chartSvg = '[data-powerwiki-fallback="chart"] .powerwiki-query-chart pre.mermaid-rendered svg';
        const treeDrawn =
          '[data-powerwiki-fallback="tree"] [data-powerwiki-query-tree] [data-powerwiki-tree-item]:not([data-powerwiki-tree-item="0"])';
        await frame.waitForSelector(chartSvg, { timeout: 60000 }).catch(() => {});
        await frame.waitForSelector(treeDrawn, { timeout: 60000 }).catch(() => {});
        check((await frame.$$(chartSvg)).length === 1, "fallback chart: PowerWiki draws the chart");
        check((await frame.$$(treeDrawn)).length > 0, "fallback tree: PowerWiki draws the tree query as a tree");
        check(
          (await frame.$$('[data-powerwiki-fallback] [data-powerwiki-query-id]')).length === 0,
          "fallback chart and tree: the tables are not loaded until asked for"
        );
        await page.screenshot({ path: path.join(ARTIFACTS_DIR, "07g-fallback-powerwiki.png") });

        // Show table, then back to the chart.
        await frame.click('[data-powerwiki-fallback="chart"] .powerwiki-query-chart [data-powerwiki-fallback-toggle]');
        const chartTable = '[data-powerwiki-fallback="chart"] [data-powerwiki-fallback-table] table';
        await frame.waitForSelector(chartTable, { timeout: 60000 }).catch(() => {});
        check(await frame.isVisible(chartTable).catch(() => false), "fallback chart: Show table shows the query's table");
        check(
          await frame.$eval('[data-powerwiki-fallback="chart"] .powerwiki-query-chart', (el) => el.hidden).catch(() => false),
          "fallback chart: the chart is hidden while the table shows"
        );
        await frame.click('[data-powerwiki-fallback="chart"] [data-powerwiki-fallback-table] [data-powerwiki-fallback-toggle]');
        await frame
          .waitForFunction(() => !document.querySelector('[data-powerwiki-fallback="chart"] .powerwiki-query-chart')?.hidden, undefined, {
            timeout: 10000,
          })
          .catch(() => {});
        check(
          await frame.isVisible(chartSvg).catch(() => false),
          "fallback chart: Show chart brings the chart back"
        );

        // A tree node opens the work item form (or, without the form service, a new tab).
        const popup = page.context().waitForEvent("page", { timeout: 20000 }).catch(() => undefined);
        await frame.locator(treeDrawn).first().click();
        const dialog = page.locator('[role="dialog"]').first();
        const opened = await Promise.race([
          dialog.waitFor({ state: "visible", timeout: 20000 }).then(() => "dialog").catch(() => undefined),
          popup.then((tab) => (tab ? "tab" : undefined)),
        ]);
        check(Boolean(opened), `fallback tree: a node opens a work item (${opened ?? "nothing opened"})`);
        await page.screenshot({ path: path.join(ARTIFACTS_DIR, "07g-fallback-workitem.png") });
        if (opened === "dialog") {
          await page.keyboard.press("Escape");
          await dialog.waitFor({ state: "hidden", timeout: 10000 }).catch(() => {});
        } else if (opened === "tab") {
          await (await popup)?.close().catch(() => {});
        }

        // In the BUILT-IN wiki: both tables, no error, no marker text, and the
        // paragraph after them.
        await page.goto(
          `${COLLECTION_URL}/${PROJECT}/_wiki/wikis/${encodeURIComponent(wiki.name)}?pagePath=${encodeURIComponent(fallbackPage)}`,
          { waitUntil: "domcontentloaded" }
        );
        const shown = page.getByText(/Showing \d+ results?/i);
        const failed = page.getByText("Error occurred in fetching query results").first();
        await Promise.race([
          shown.nth(1).waitFor({ timeout: 60000 }),
          failed.waitFor({ timeout: 60000 }),
        ]).catch(() => {});
        const tables = await shown.count().catch(() => 0);
        check(tables === 2, `fallback chart and tree: the built-in wiki shows both query tables (${tables})`);
        check(
          !(await failed.isVisible().catch(() => false)),
          "fallback chart and tree: no \"Error occurred in fetching query results\" in the built-in wiki"
        );
        check(
          !(await page.getByText("powerwiki:").first().isVisible().catch(() => false)),
          "fallback chart and tree: the built-in wiki hides the comments"
        );
        check(
          await page.getByText(marker).first().isVisible().catch(() => false),
          "fallback chart and tree: the paragraph after the tables is still on the page in the built-in wiki"
        );
        await page.screenshot({ path: path.join(ARTIFACTS_DIR, "07g-fallback-builtin.png") });
      }
    } catch (error) {
      check(false, `fallback chart and tree failed: ${error.message}`);
      await page.screenshot({ path: path.join(ARTIFACTS_DIR, "07g-fallback-error.png") });
    } finally {
      try {
        frame = await openWikiPage(page, "#/Home");
        await waitForPageTitle(frame, "Home", 30000);
      } catch {
        // The next check reports a hub that did not come back.
      }
      if (created) {
        try {
          const removed = await api.delete(`${pagesUrl}?path=${encodeURIComponent(fallbackPage)}&api-version=7.1`);
          check(removed.ok(), `fallback chart and tree: deleted the temporary page (${removed.status()})`);
        } catch (error) {
          check(false, `fallback chart and tree: could not delete ${fallbackPage} (${error.message})`);
        }
      }
    }
  }

  // AB#1987: a wiki page as a dashboard. A grid of a tile, a chart, a table, a
  // tree, a pull requests widget and a text tile draws in PowerWiki (one column
  // at 390px), and the BUILT-IN wiki shows the four query tables and the pull
  // requests link, hides the comments and keeps the paragraph after the grid.
  // A dashboard link card needs no API call, so its dashboard id is made up.
  // The page is deleted whether or not this passes.
  {
    const api = authenticatedRequestContext.request;
    const dashboardPage = `/PW-Smoke-dashboard-${Date.now()}`;
    const marker = `Paragraph after the dashboard ${Date.now()}`;
    const textTile = `Text tile ${Date.now()}`;
    const dashboardLink = `${COLLECTION_URL}/${PROJECT}/_dashboards/dashboard/0f1e2d3c-4b5a-4968-8776-a5b4c3d2e1f0`;
    let pagesUrl;
    let created = false;
    let pullRequestsLink;
    const queryId = async (queryPath, fallback) => {
      const response = await api
        .get(`${COLLECTION_URL}/${PROJECT}/_apis/wit/queries/${queryPath.split("/").map(encodeURIComponent).join("/")}?api-version=7.1`)
        .catch(() => undefined);
      const id = response?.ok() ? (await response.json()).id : undefined;
      return typeof id === "string" ? id : fallback;
    };
    try {
      const flatId = await queryId("Shared Queries/PW fallback flat", "23e3e0e7-ce7f-4999-b313-2009a368c463");
      const treeId = await queryId("Shared Queries/PW fallback tree", "be2a3b00-0fde-4d56-a66e-cc39ecd9d68f");
      const repositories = (await (await api.get(`${COLLECTION_URL}/${PROJECT}/_apis/git/repositories?api-version=7.1`)).json()).value ?? [];
      const repository = repositories.find((r) => !r.isDisabled);
      check(!!repository, `dashboard: found a repository for the pull requests widget (${repository?.name})`);
      const wikis = (await (await api.get(`${COLLECTION_URL}/${PROJECT}/_apis/wiki/wikis?api-version=7.1`)).json()).value;
      const wiki = wikis.find((w) => w.type === "projectWiki") ?? wikis[0];
      pagesUrl = `${COLLECTION_URL}/${PROJECT}/_apis/wiki/wikis/${wiki.id}/pages`;
      if (repository) {
        pullRequestsLink = `${COLLECTION_URL}/${PROJECT}/_git/${encodeURIComponent(repository.name)}/pullrequests`;
        // The slash commands' forms (src/app/wiki/slashCommands.ts).
        const content = [
          "# Dashboard smoke test",
          "",
          "## Sprint",
          "",
          "<!-- powerwiki: dashboard columns=3 -->",
          '<!-- powerwiki: tile title="Flat query" warn=1000 alert=5000 -->',
          `:::query-table ${flatId}`,
          ":::",
          "",
          "<!-- powerwiki: chart type=pie groupBy=System.State span=2 -->",
          `:::query-table ${flatId}`,
          ":::",
          "",
          "<!-- powerwiki: table -->",
          `:::query-table ${flatId}`,
          ":::",
          "",
          "<!-- powerwiki: tree layout=list -->",
          `:::query-table ${treeId}`,
          ":::",
          "",
          `<!-- powerwiki: pullrequests repo="${repository.name}" status=active top=5 -->`,
          `[Pull requests in ${repository.name}](${pullRequestsLink})`,
          "",
          textTile,
          "<!-- powerwiki: end dashboard -->",
          "",
          marker,
          "",
          dashboardLink,
          "",
        ].join("\n");
        const put = await api.put(`${pagesUrl}?path=${encodeURIComponent(dashboardPage)}&api-version=7.1`, {
          headers: { "Content-Type": "application/json" },
          data: { content },
        });
        created = put.ok();
        check(created, `dashboard: created the temporary page (${put.status()})`);
      }

      if (created) {
        // In PowerWiki: the grid and every widget.
        frame = await openWikiPage(page, `#${dashboardPage}`);
        const grid = '.powerwiki-dashboard[data-powerwiki-dashboard="3"] > .powerwiki-dashboard-grid';
        const tileCount = ".powerwiki-dashboard [data-powerwiki-query-tile] .powerwiki-query-tile-count";
        const chartSvg = ".powerwiki-dashboard .powerwiki-query-chart svg";
        const table = ".powerwiki-dashboard [data-powerwiki-query-id] table";
        const treeDrawn = ".powerwiki-dashboard [data-powerwiki-query-tree] :is(li, svg)";
        await frame.waitForSelector(grid, { timeout: 60000 }).catch(() => {});
        for (const selector of [tileCount, chartSvg, table, treeDrawn]) {
          await frame.waitForSelector(selector, { timeout: 60000 }).catch(() => {});
        }
        await frame
          .waitForFunction(
            () => {
              const widget = document.querySelector("[data-powerwiki-pull-requests]");
              return Boolean(widget && !/^Loading/.test(widget.querySelector(".powerwiki-pull-requests-body")?.textContent ?? "Loading"));
            },
            undefined,
            { timeout: 60000 }
          )
          .catch(() => {});
        const seen = await frame.evaluate(() => {
          const dashboard = document.querySelector(".powerwiki-dashboard");
          const tile = dashboard?.querySelector("[data-powerwiki-query-tile]");
          const pullRequests = dashboard?.querySelector("[data-powerwiki-pull-requests]");
          return {
            tiles: dashboard?.querySelectorAll(":scope > .powerwiki-dashboard-grid > .powerwiki-dashboard-tile").length ?? 0,
            count: tile?.querySelector(".powerwiki-query-tile-count")?.textContent ?? "",
            tileHref: tile?.querySelector("a.powerwiki-query-tile-body")?.getAttribute("href") ?? "",
            pullRequestRows: pullRequests?.querySelectorAll(".powerwiki-pull-request").length ?? 0,
            pullRequestsText: pullRequests?.querySelector(".powerwiki-pull-requests-body")?.textContent ?? "",
            pullRequestsError: Boolean(pullRequests?.classList.contains("powerwiki-query-table-error")),
            card: document.querySelector(".powerwiki-dashboard-card a.powerwiki-dashboard-card-open")?.textContent ?? "",
            textTileInside: Boolean(
              Array.from(dashboard?.querySelectorAll(".powerwiki-dashboard-text") ?? []).some((el) => el.textContent?.includes("Text tile"))
            ),
            afterOutside: Array.from(document.querySelectorAll(".markdown-preview p")).some(
              (p) => p.textContent?.startsWith("Paragraph after the dashboard") && !p.closest(".powerwiki-dashboard")
            ),
          };
        });
        check(!!(await frame.$(grid)), "dashboard: PowerWiki draws a three-column grid");
        check(seen.tiles === 6, `dashboard: six tiles (five widgets and a text tile) (${seen.tiles})`);
        check(/^\d[\d,]*\+?$/.test(seen.count.trim()), `dashboard tile: shows the query's count (${JSON.stringify(seen.count)})`);
        check(seen.tileHref.includes(`_queries/query/${flatId}`), `dashboard tile: links to the query in Boards (${seen.tileHref})`);
        check((await frame.$$(chartSvg)).length > 0, "dashboard chart: PowerWiki draws the chart");
        check((await frame.$$(table)).length > 0, "dashboard table: PowerWiki draws the query table");
        check((await frame.$$(treeDrawn)).length > 0, "dashboard tree: PowerWiki draws the tree query");
        check(
          !seen.pullRequestsError && (seen.pullRequestRows > 0 || seen.pullRequestsText.includes("No active pull requests.")),
          `dashboard pull requests: lists the repository's pull requests (${seen.pullRequestRows} row(s), ${JSON.stringify(seen.pullRequestsText.slice(0, 120))})`
        );
        check(seen.textTileInside, "dashboard: the Markdown between widgets is a text tile");
        check(seen.card === "Open dashboard", `dashboard link: shows as a card with Open dashboard (${JSON.stringify(seen.card)})`);
        check(seen.afterOutside, "dashboard: the paragraph after the end marker is outside the grid");
        await page.screenshot({ path: path.join(ARTIFACTS_DIR, "07h-dashboard-powerwiki.png") });

        // A phone: one column.
        try {
          await page.setViewportSize({ width: 390, height: 844 });
          frame = await openWikiPage(page, `#${dashboardPage}`);
          await frame.waitForSelector(grid, { timeout: 60000 }).catch(() => {});
          await sleep(1000);
          const columns = await frame.evaluate(() => {
            const gridElement = document.querySelector(".powerwiki-dashboard-grid");
            const tiles = Array.from(gridElement?.querySelectorAll(":scope > .powerwiki-dashboard-tile") ?? []);
            return {
              tracks: gridElement ? getComputedStyle(gridElement).gridTemplateColumns.split(" ").filter(Boolean).length : 0,
              lefts: [...new Set(tiles.map((tile) => Math.round(tile.getBoundingClientRect().left)))].length,
            };
          });
          check(
            columns.tracks === 1 && columns.lefts === 1,
            `dashboard: one column at 390px (${columns.tracks} track(s), ${columns.lefts} left edge(s))`
          );
          await page.screenshot({ path: path.join(ARTIFACTS_DIR, "07h-dashboard-phone.png") });
        } finally {
          await page.setViewportSize({ width: 1600, height: 1000 }).catch(() => {});
        }

        // In the BUILT-IN wiki: four query tables, no error, no marker text,
        // the pull requests link and the paragraph after the grid.
        await page.goto(
          `${COLLECTION_URL}/${PROJECT}/_wiki/wikis/${encodeURIComponent(wiki.name)}?pagePath=${encodeURIComponent(dashboardPage)}`,
          { waitUntil: "domcontentloaded" }
        );
        const shown = page.getByText(/Showing \d+ results?/i);
        const failed = page.getByText("Error occurred in fetching query results").first();
        await Promise.race([
          shown.nth(3).waitFor({ timeout: 60000 }),
          failed.waitFor({ timeout: 60000 }),
        ]).catch(() => {});
        const tables = await shown.count().catch(() => 0);
        check(tables >= 4, `dashboard: the built-in wiki shows the four query tables (${tables})`);
        check(
          !(await failed.isVisible().catch(() => false)),
          "dashboard: no \"Error occurred in fetching query results\" in the built-in wiki"
        );
        check(
          !(await page.getByText("powerwiki:").first().isVisible().catch(() => false)),
          "dashboard: the built-in wiki hides the comments"
        );
        check(
          await page.getByText(marker).first().isVisible().catch(() => false),
          "dashboard: the paragraph after the dashboard is still on the page in the built-in wiki"
        );
        check(
          await page.locator(`a[href="${pullRequestsLink}"]`).first().isVisible().catch(() => false),
          "dashboard: the built-in wiki shows the pull requests link"
        );
        await page.screenshot({ path: path.join(ARTIFACTS_DIR, "07h-dashboard-builtin.png") });
      }
    } catch (error) {
      check(false, `dashboard failed: ${error.message}`);
      await page.screenshot({ path: path.join(ARTIFACTS_DIR, "07h-dashboard-error.png") });
    } finally {
      await page.setViewportSize({ width: 1600, height: 1000 }).catch(() => {});
      try {
        frame = await openWikiPage(page, "#/Home");
        await waitForPageTitle(frame, "Home", 30000);
      } catch {
        // The next check reports a hub that did not come back.
      }
      if (created) {
        try {
          const removed = await api.delete(`${pagesUrl}?path=${encodeURIComponent(dashboardPage)}&api-version=7.1`);
          check(removed.ok(), `dashboard: deleted the temporary page (${removed.status()})`);
        } catch (error) {
          check(false, `dashboard: could not delete ${dashboardPage} (${error.message})`);
        }
      }
    }
  }

  // A deep link to a page that does not exist says so, keeping the tree and the
  // address, instead of opening the home page as if the link had worked.
  try {
    frame = await openWikiPage(page, "#/PW%20verify%20missing%20page");
    await frame.waitForSelector(".powerwiki-page-not-found", { timeout: 60000 });
    const message = await frame.$eval(".powerwiki-page-not-found", (el) => el.textContent || "");
    check(message.includes("/PW verify missing page"), "a link to a missing page shows Page not found, naming it");
    check(page.url().includes("#/PW%20verify%20missing%20page"), `the address keeps the missing page (url=${page.url()})`);
    check((await frame.$$(".wiki-page-tree-link")).length > 0, "the page tree stays on Page not found");
  } catch (error) {
    check(false, `page not found check failed: ${error.message}`);
    await page.screenshot({ path: path.join(ARTIFACTS_DIR, "07e-not-found-error.png") });
  }

  // #32: the query-table id column is a plain hyperlinked id, not a full
  // work-item badge (badges stay for #N references in the page body).
  try {
    frame = await openWikiPage(page, "#/Home");
    await frame.waitForSelector(".powerwiki-query-table table", { timeout: 60000 });
    await sleep(1000);
    const queryIds = await frame.evaluate(() => {
      const plain = document.querySelectorAll(".powerwiki-query-table .powerwiki-query-id-link").length;
      const richInTable = document.querySelectorAll(
        ".powerwiki-query-table .powerwiki-work-item-badge-rich"
      ).length;
      const richInBody = document.querySelectorAll(
        ".markdown-preview > .powerwiki-work-item-badge-rich, .markdown-preview p .powerwiki-work-item-badge-rich"
      ).length;
      return { plain, richInTable, richInBody };
    });
    check(
      queryIds.plain > 0 && queryIds.richInTable === 0,
      `query id column uses plain links, not badges (plain=${queryIds.plain}, richInTable=${queryIds.richInTable})`
    );
    const nativeQueryUrl = await frame
      .$eval(".powerwiki-query-table a[target='_blank']", (link) => link.getAttribute("href") ?? "")
      .catch(() => "");
    check(
      nativeQueryUrl.startsWith(`${COLLECTION_URL}/${PROJECT}/_queries/query/`),
      `query native link preserves the host collection URL (${JSON.stringify(nativeQueryUrl)})`
    );
    await page.screenshot({ path: path.join(ARTIFACTS_DIR, "08-query-ids.png") });
  } catch (error) {
    check(false, `query id column check failed: ${error.message}`);
    await page.screenshot({ path: path.join(ARTIFACTS_DIR, "08-query-ids-error.png") });
  }

  // Authoring R1 #10: Ctrl+B wraps the selection, and the page-link picker
  // inserts a Markdown link to another wiki page.
  try {
    frame = await openWikiPage(page, "#/Home");
    await frame.click(".powerwiki-header-menu-button");
    await frame.getByRole("menuitem", { name: "Edit page" }).click();
    await frame.waitForSelector(".wiki-page-editor .monaco-editor", { timeout: 30000 });
    await frame.evaluate(() => {
      const models = (window.monaco && window.monaco.editor && window.monaco.editor.getModels()) || [];
      if (models[0]) models[0].setValue("word");
    });
    await frame.click(".wiki-page-editor .monaco-editor");
    await page.keyboard.press("Control+A");
    await page.keyboard.press("Control+b");
    await sleep(300);
    const boldValue = await frame.evaluate(() => {
      const models = (window.monaco && window.monaco.editor && window.monaco.editor.getModels()) || [];
      return models[0] ? models[0].getValue() : null;
    });
    check(boldValue === "**word**", `Ctrl+B wraps the selection in bold (got ${JSON.stringify(boldValue)})`);

    await frame.click('button[title="Insert a link to another wiki page"]');
    await frame.waitForSelector(".wiki-format-linkpicker-popover", { timeout: 10000 });
    const pickerCount = await frame.$$eval(".wiki-format-linkpicker-item", (els) => els.length);
    check(pickerCount > 0, `page-link picker lists pages (${pickerCount})`);
    await frame.click(".wiki-format-linkpicker-item");
    await sleep(300);
    const linkValue = await frame.evaluate(() => {
      const models = (window.monaco && window.monaco.editor && window.monaco.editor.getModels()) || [];
      return models[0] ? models[0].getValue() : "";
    });
    check(/\]\(\/.+\)/.test(linkValue), `page-link picker inserts a Markdown link (${JSON.stringify(linkValue)})`);
    await page.screenshot({ path: path.join(ARTIFACTS_DIR, "09-editor-quickwins.png") });
    // Discard so the Home page content is left untouched.
    await frame.getByRole("button", { name: "Cancel" }).click();
    await sleep(500);
  } catch (error) {
    check(false, `editor quick wins failed: ${error.message}`);
    await page.screenshot({ path: path.join(ARTIFACTS_DIR, "09-editor-quickwins-error.png") });
  }

  // Authoring R1 #25: an autosaved edit is offered for recovery after a reload.
  try {
    frame = await openWikiPage(page, "#/Home");
    await frame.click(".powerwiki-header-menu-button");
    await frame.getByRole("menuitem", { name: "Edit page" }).click();
    await frame.waitForSelector(".wiki-page-editor .monaco-editor", { timeout: 30000 });
    const marker = `AUTOSAVE_${Date.now()}`;
    await frame.evaluate((mk) => {
      const models = (window.monaco && window.monaco.editor && window.monaco.editor.getModels()) || [];
      if (models[0]) models[0].setValue(`${models[0].getValue()}\n\n${mk}`);
    }, marker);
    await sleep(1300); // exceed the 800ms autosave debounce
    // Simulate an accidental refresh with a real document reload (a same-URL
    // openWikiPage would be a same-document hash nav and not remount the app).
    await page.reload({ waitUntil: "domcontentloaded" });
    frame = await powerWikiFrame(page);
    await frame.waitForSelector(".wiki-draft-recovery", { timeout: 30000 });
    check(true, "autosaved draft offers recovery after reload");
    await frame.click(".wiki-draft-recovery-restore");
    await frame.waitForSelector(".wiki-page-editor .monaco-editor", { timeout: 30000 });
    await sleep(300);
    const restored = await frame.evaluate(() => {
      const models = (window.monaco && window.monaco.editor && window.monaco.editor.getModels()) || [];
      return models[0] ? models[0].getValue() : "";
    });
    check(restored.includes(marker), "restored draft contains the autosaved text");
    await page.screenshot({ path: path.join(ARTIFACTS_DIR, "10-autosave.png") });
    // Cleanup: discard the draft so it doesn't linger for the next run.
    await frame.getByRole("button", { name: "Cancel" }).click();
    await sleep(500);
    const draftCleared = await frame.$(".wiki-draft-recovery");
    check(!draftCleared, "discarding the draft clears the recovery banner");
  } catch (error) {
    check(false, `autosave/draft recovery failed: ${error.message}`);
    await page.screenshot({ path: path.join(ARTIFACTS_DIR, "10-autosave-error.png") });
  }

  // Authoring R2 #24: the slash-command palette inserts a Markdown element.
  // "/query" matches only the Query table command, so the top suggestion is
  // unambiguous.
  try {
    frame = await openWikiPage(page, "#/Home");
    await frame.click(".powerwiki-header-menu-button");
    await frame.getByRole("menuitem", { name: "Edit page" }).click();
    await frame.waitForSelector(".wiki-page-editor .monaco-editor", { timeout: 30000 });
    await frame.evaluate(() => {
      const models = (window.monaco && window.monaco.editor && window.monaco.editor.getModels()) || [];
      if (models[0]) models[0].setValue("");
    });
    await frame.click(".wiki-page-editor .monaco-editor");
    await sleep(400); // let Monaco settle focus/caret before typing the trigger
    await page.keyboard.type("/query");
    await frame.waitForSelector(".monaco-editor .suggest-widget.visible", { timeout: 15000 });
    await sleep(300);
    await page.keyboard.press("Enter");
    await sleep(300);
    // Monaco's end of line follows the platform (CRLF on Windows) or the text
    // it was given, so compare with line endings normalised.
    const slashValue = await frame.evaluate(() => {
      const models = (window.monaco && window.monaco.editor && window.monaco.editor.getModels()) || [];
      return models[0] ? models[0].getValue().replaceAll("\r\n", "\n") : "";
    });
    check(
      /^:::query-table .*\n:::/m.test(slashValue) && !slashValue.includes("/query"),
      `slash-command palette inserts an element (${JSON.stringify(slashValue.slice(0, 40))})`
    );
    await page.screenshot({ path: path.join(ARTIFACTS_DIR, "11-slash.png") });
    await frame.getByRole("button", { name: "Cancel" }).click();
    await sleep(500);
  } catch (error) {
    check(false, `slash-command palette failed: ${error.message}`);
    await page.screenshot({ path: path.join(ARTIFACTS_DIR, "11-slash-error.png") });
    await leaveEditor(page, frame);
  }

  // Authoring R3 #27: in-context table editing — the floating toolbar appears
  // when a cell is focused and adds a row/column.
  try {
    frame = await openWikiPage(page, "#/Home");
    await frame.click(".powerwiki-header-menu-button");
    await frame.getByRole("menuitem", { name: "Edit page" }).click();
    await frame.waitForSelector(".wiki-editor-mode-select", { timeout: 30000 });
    await frame.selectOption(".wiki-editor-mode-select", "richText");
    await frame.waitForSelector(".wiki-richtext-editor", { timeout: 30000 });
    // Clear the page (Home already contains a table) so the inserted one is the
    // only table on the surface.
    await frame.click(".wiki-richtext-editor");
    await page.keyboard.press("Control+A");
    await page.keyboard.press("Delete");
    await frame.getByRole("button", { name: "Table", exact: true }).click();
    await frame.waitForSelector(".wiki-richtext-editor table tbody td", { timeout: 10000 });
    const before = await frame.evaluate(() => {
      const t = document.querySelector(".wiki-richtext-editor table");
      return { rows: t.rows.length, cols: t.rows[0].cells.length };
    });
    // Focus a body cell to reveal the floating toolbar, then add a row + column.
    await frame.click(".wiki-richtext-editor table tbody td");
    await frame.waitForSelector(".wiki-richtext-table-tools", { timeout: 10000 });
    check(true, "table toolbar appears when a cell is focused");
    await frame.click('.wiki-richtext-table-tools button[title="Insert row below"]');
    await frame.click('.wiki-richtext-table-tools button[title="Insert column right"]');
    await sleep(300);
    const after = await frame.evaluate(() => {
      const t = document.querySelector(".wiki-richtext-editor table");
      return { rows: t.rows.length, cols: t.rows[0].cells.length };
    });
    check(after.rows === before.rows + 1, `in-context insert adds a row (${before.rows} -> ${after.rows})`);
    check(after.cols === before.cols + 1, `in-context insert adds a column (${before.cols} -> ${after.cols})`);
    await page.screenshot({ path: path.join(ARTIFACTS_DIR, "12-table-tools.png") });
    await frame.getByRole("button", { name: "Cancel" }).click();
    await sleep(500);
  } catch (error) {
    check(false, `in-context table editing failed: ${error.message}`);
    await page.screenshot({ path: path.join(ARTIFACTS_DIR, "12-table-tools-error.png") });
    await leaveEditor(page, frame);
  }

  // Export #6: exporting a Mermaid-heavy page downloads a valid .docx (so the
  // Markdown + Mermaid render pipeline runs end to end without throwing).
  try {
    frame = await openWikiPage(page, "#/PowerWiki%20Showcase/Mermaid%20Gallery");
    // Wait for the Gallery to actually be the active page — the previous page
    // also has rendered diagrams, so ".mermaid-rendered svg" alone matches it.
    await waitForPageTitle(frame, "Mermaid Gallery");
    await frame.waitForSelector(".mermaid-rendered svg", { timeout: 60000 });
    await frame.click(".powerwiki-header-menu-button");
    await frame.getByRole("menuitem", { name: "Export…" }).click();
    await frame.waitForSelector(".wiki-export-dialog", { timeout: 10000 });
    check(true, "export dialog opens from the page menu");
    const downloadPromise = page.waitForEvent("download", { timeout: 120000 });
    await frame.getByRole("button", { name: "Export Word" }).click();
    const download = await downloadPromise;
    const docxPath = path.join(ARTIFACTS_DIR, "export.docx");
    await download.saveAs(docxPath);
    const bytes = fs.readFileSync(docxPath);
    const name = download.suggestedFilename();
    const isZip = bytes.length > 1000 && bytes[0] === 0x50 && bytes[1] === 0x4b; // "PK"
    check(isZip, `Word export downloads a valid .docx (${bytes.length} bytes, name=${name})`);
    check(/mermaid/i.test(name), `export used the Mermaid page (name=${name})`);
    // Diagrams must arrive as images. Mermaid's default HTML labels render into
    // a <foreignObject>, which taints the canvas the export rasterizes through —
    // every such diagram then degraded to a "[diagram]" placeholder.
    const docxZip = await JSZip.loadAsync(bytes);
    const media = Object.keys(docxZip.files).filter((entry) => entry.startsWith("word/media/"));
    const exportXml = await docxZip.file("word/document.xml").async("string");
    check(media.length > 0, `Word export embeds the diagrams as images (${media.length} media parts)`);
    check(!exportXml.includes("[diagram]"), "no diagram degraded to a [diagram] placeholder");
    await page.screenshot({ path: path.join(ARTIFACTS_DIR, "13-export.png") });
  } catch (error) {
    check(false, `Word export failed: ${error.message}`);
    await page.screenshot({ path: path.join(ARTIFACTS_DIR, "13-export-error.png") });
    await leaveEditor(page, frame);
  }

  // Word export of a math page produces native Word equations (OMML), not TeX.
  try {
    frame = await openWikiPage(page, "#/PowerWiki%20Showcase/Math%20with%20KaTeX");
    await waitForPageTitle(frame, "Math with KaTeX");
    await frame.waitForSelector(".markdown-preview .katex", { state: "attached", timeout: 60000 });
    await frame.click(".powerwiki-header-menu-button");
    await frame.getByRole("menuitem", { name: "Export…" }).click();
    await frame.waitForSelector(".wiki-export-dialog", { timeout: 10000 });
    const mathDownload = page.waitForEvent("download", { timeout: 120000 });
    await frame.getByRole("button", { name: "Export Word" }).click();
    const download = await mathDownload;
    const docxPath = path.join(ARTIFACTS_DIR, "export-math.docx");
    await download.saveAs(docxPath);
    const zip = await JSZip.loadAsync(fs.readFileSync(docxPath));
    const documentXml = await zip.file("word/document.xml").async("string");
    check(
      documentXml.includes("oMath") && !documentXml.includes("<undefined>"),
      `Word export renders KaTeX as valid native Word equations (oMath, no <undefined>)`
    );
    await page.screenshot({ path: path.join(ARTIFACTS_DIR, "13b-export-math.png") });
  } catch (error) {
    check(false, `Word math export failed: ${error.message}`);
    await page.screenshot({ path: path.join(ARTIFACTS_DIR, "13b-export-math-error.png") });
  }

  // Export #18: PDF export renders enriched HTML (query tables, work-item
  // badges, mermaid) into a print root. window.print is stubbed so the headless
  // run doesn't hang, and the print root persists (afterprint never fires) so we
  // can assert its content.
  try {
    frame = await openWikiPage(page, "#/Home");
    await frame.waitForSelector(".powerwiki-query-table table", { timeout: 60000 });
    await frame.evaluate(() => {
      window.print = () => {};
    });
    await frame.click(".powerwiki-header-menu-button");
    await frame.getByRole("menuitem", { name: "Export…" }).click();
    await frame.waitForSelector(".wiki-export-dialog", { timeout: 10000 });
    await frame.getByText("PDF (print)").click();
    await frame.getByRole("button", { name: "Export PDF" }).click();
    // The print root is display:none on screen (only shown while printing), so
    // wait for it to be attached rather than visible.
    await frame.waitForSelector(".pw-print-root", { state: "attached", timeout: 60000 });
    const pdf = await frame.evaluate(() => {
      const root = document.querySelector(".pw-print-root");
      return {
        queryTables: root ? root.querySelectorAll(".powerwiki-query-table table").length : 0,
        richBadges: root ? root.querySelectorAll(".powerwiki-work-item-badge-rich").length : 0,
      };
    });
    check(
      pdf.queryTables > 0 && pdf.richBadges > 0,
      `PDF export renders enriched HTML (queryTables=${pdf.queryTables}, badges=${pdf.richBadges})`
    );
    await page.screenshot({ path: path.join(ARTIFACTS_DIR, "14-pdf.png") });
    await frame.evaluate(() => document.querySelector(".pw-print-root")?.remove());
  } catch (error) {
    check(false, `PDF export failed: ${error.message}`);
    await page.screenshot({ path: path.join(ARTIFACTS_DIR, "14-pdf-error.png") });
  }

  // Export selector: the multi-page tree lazy-loads child page names on expand.
  try {
    frame = await openWikiPage(page, "#/Home");
    await frame.click(".powerwiki-header-menu-button");
    await frame.getByRole("menuitem", { name: "Export…" }).click();
    await frame.waitForSelector(".wiki-export-dialog", { timeout: 10000 });
    await frame.getByText("Multiple pages").click();
    await frame.waitForSelector(".wiki-export-tree", { timeout: 10000 });
    const before = await frame.$$eval(".wiki-export-tree .wiki-export-item", (els) => els.length);
    // Expand the first node that has children.
    const expanded = await frame.evaluate(() => {
      const toggles = Array.from(document.querySelectorAll(".wiki-export-tree-toggle"));
      const toggle = toggles.find((button) => !button.disabled);
      if (toggle) {
        toggle.click();
        return true;
      }
      return false;
    });
    let grew = false;
    if (expanded) {
      grew = await frame
        .waitForFunction(
          (n) => document.querySelectorAll(".wiki-export-tree .wiki-export-item").length > n,
          before,
          { timeout: 15000 }
        )
        .then(() => true)
        .catch(() => false);
    }
    check(expanded && grew, `export tree lazy-loads children on expand (before=${before})`);
    await page.screenshot({ path: path.join(ARTIFACTS_DIR, "15-export-tree.png") });
    await frame.getByRole("button", { name: "Cancel" }).click();
  } catch (error) {
    check(false, `export tree lazy load failed: ${error.message}`);
    await page.screenshot({ path: path.join(ARTIFACTS_DIR, "15-export-tree-error.png") });
  }

  // Parity #33: tree page names carry a tooltip with the full name.
  // Parity #7: the History dialog lists revisions and shows a Monaco diff.
  try {
    frame = await openWikiPage(page, "#/Home");
    const hasTooltip = await frame.$eval(
      ".wiki-page-tree-link",
      (el) => (el.getAttribute("title") || "").length > 0
    );
    check(hasTooltip, "tree page names have a full-name tooltip");

    await frame.click(".powerwiki-header-menu-button");
    await frame.getByRole("menuitem", { name: "History" }).click();
    await frame.waitForSelector(".wiki-history-item", { timeout: 60000 });
    const revisionCount = await frame.$$eval(".wiki-history-item", (els) => els.length);
    check(revisionCount > 0, `history lists revisions (${revisionCount})`);
    await frame.waitForSelector(".wiki-history-diff .monaco-diff-editor", { timeout: 60000 });
    check(true, "history shows a Monaco diff for the selected revision");
    await page.screenshot({ path: path.join(ARTIFACTS_DIR, "16-history.png") });
    await frame.click(".wiki-export-close");
    await sleep(300);
  } catch (error) {
    check(false, `history/compare failed: ${error.message}`);
    await page.screenshot({ path: path.join(ARTIFACTS_DIR, "16-history-error.png") });
  }

  // Parity #17: attachments dialog lists the wiki's stored files.
  try {
    frame = await openWikiPage(page, "#/Home");
    await frame.click(".powerwiki-header-menu-button");
    await frame.getByRole("menuitem", { name: "Attachments…" }).click();
    await frame.waitForSelector(".wiki-attachment-card", { timeout: 60000 });
    const attachmentCount = await frame.$$eval(".wiki-attachment-card", (els) => els.length);
    check(attachmentCount > 0, `attachments dialog lists files (${attachmentCount})`);
    // Attachment images sit behind the authenticated Git Items API, so a bare
    // <img src> 302-redirects to sign-in and never loads. Assert a thumbnail
    // actually decodes (naturalWidth > 0), proving the credentialed object-URL
    // fetch works — this guards the image-loading regression.
    const thumbLoaded = await frame
      .waitForFunction(
        () =>
          Array.from(document.querySelectorAll(".wiki-attachment-card img")).some(
            (img) => img.complete && img.naturalWidth > 0
          ),
        { timeout: 30000 }
      )
      .then(() => true)
      .catch(() => false);
    check(thumbLoaded, "attachment image thumbnail loads (authenticated fetch)");
    await page.screenshot({ path: path.join(ARTIFACTS_DIR, "18-attachments.png") });
    await frame.click(".wiki-export-close");
    await sleep(300);
  } catch (error) {
    check(false, `attachments dialog failed: ${error.message}`);
    await page.screenshot({ path: path.join(ARTIFACTS_DIR, "18-attachments-error.png") });
  }

  // Parity #17: the editor's attachment picker inserts an existing reference.
  try {
    await frame.click(".powerwiki-header-menu-button");
    await frame.getByRole("menuitem", { name: "Edit page" }).click();
    await frame.waitForSelector(".wiki-page-editor .monaco-editor", { timeout: 30000 });
    await frame.evaluate(() => {
      const models = (window.monaco && window.monaco.editor && window.monaco.editor.getModels()) || [];
      if (models[0]) models[0].setValue("");
    });
    await frame.getByRole("button", { name: "Attachment ▾" }).click();
    await frame.waitForSelector(".wiki-format-linkpicker-item", { timeout: 60000 });
    await frame.click(".wiki-format-linkpicker-item");
    await sleep(300);
    const inserted = await frame.evaluate(() => {
      const models = (window.monaco && window.monaco.editor && window.monaco.editor.getModels()) || [];
      return models[0] ? models[0].getValue() : "";
    });
    check(inserted.includes("/.attachments/"), `attachment picker inserts a reference (${JSON.stringify(inserted.slice(0, 50))})`);
    await frame.getByRole("button", { name: "Cancel" }).click();
    await sleep(500);
  } catch (error) {
    check(false, `attachment picker failed: ${error.message}`);
    await page.screenshot({ path: path.join(ARTIFACTS_DIR, "19-attach-picker-error.png") });
    await leaveEditor(page, frame);
  }

  // Parity #20: follow round-trip — Follow page flips to Unfollow, then back.
  try {
    frame = await openWikiPage(page, "#/Home");
    await frame.click(".powerwiki-header-menu-button");
    const followItem = frame.getByRole("menuitem", { name: /^(Follow|Unfollow) page$/ });
    await followItem.waitFor({ timeout: 30000 });
    const initialLabel = (await followItem.textContent()) ?? "";
    await followItem.click();
    await sleep(2500);
    await frame.click(".powerwiki-header-menu-button");
    const toggledLabel = (await frame.getByRole("menuitem", { name: /^(Follow|Unfollow) page$/ }).textContent()) ?? "";
    const flipped =
      (initialLabel.trim() === "Follow page" && toggledLabel.trim() === "Unfollow page") ||
      (initialLabel.trim() === "Unfollow page" && toggledLabel.trim() === "Follow page");
    check(flipped, `follow toggles (${initialLabel.trim()} -> ${toggledLabel.trim()})`);
    // Toggle back to restore the original state.
    await frame.getByRole("menuitem", { name: /^(Follow|Unfollow) page$/ }).click();
    await sleep(2000);
    await page.screenshot({ path: path.join(ARTIFACTS_DIR, "20-follow.png") });
  } catch (error) {
    check(false, `follow toggle failed: ${error.message}`);
    await page.screenshot({ path: path.join(ARTIFACTS_DIR, "20-follow-error.png") });
  }

  // Rendering: `@<guid>` identity mentions resolve to display names through the
  // host identity service. The team group below is deliberately NOT the signed-in
  // user, so a pass proves the host-service lookup works on the extension's
  // existing scopes (no vso.identity / vso.graph) rather than just hitting the
  // current-user shortcut in AzureDevOpsIdentityClient.
  // Default team of the PowerWiki project; override both together when running
  // against your own organization (see PW_ORG/PW_PROJECT in tools/pw/README.md).
  const TEAM_IDENTITY = process.env.PW_TEAM_ID ?? "e7be2f2f-d2b8-4332-af96-606b9d7c937e";
  // The host returns a group as "[project]\Team Name"; PowerWiki strips the
  // scope so the chip reads naturally in a sentence.
  const TEAM_NAME = process.env.PW_TEAM_NAME ?? "PowerWiki Team";
  try {
    frame = await openWikiPage(page, "#/Home");
    await frame.click(".powerwiki-header-menu-button");
    await frame.getByRole("menuitem", { name: "Edit page" }).click();
    await frame.waitForSelector(".wiki-page-editor .monaco-editor", { timeout: 30000 });
    await frame.locator(".wiki-editor-mode-select").evaluate((sel) => {
      sel.value = "splitCode";
      sel.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await frame.waitForSelector(".wiki-editor-split-pane-code .monaco-editor", { timeout: 60000 });
    await frame.evaluate((id) => {
      const models = (window.monaco && window.monaco.editor && window.monaco.editor.getModels()) || [];
      if (models[0]) {
        models[0].setValue(
          `Owned by @<${id}> and @<00000000-0000-0000-0000-000000000000>.\n\n` +
            "![sized](/.attachments/pw-size-probe.png =320x180)\n\n" +
            "![wide](/.attachments/pw-size-probe.png =240x)\n"
        );
      }
    }, TEAM_IDENTITY);
    // The lookup round-trips to the host frame, so give it room to settle.
    // Every mention has to be waited on, not just the first: an identity that
    // fails to resolve only gets its fallback text on the enrichment pass after
    // its lookup rejects, so sampling early catches it still showing "@…".
    await frame.waitForFunction(
      () => {
        const els = Array.from(document.querySelectorAll(".markdown-preview .powerwiki-mention"));
        return els.length > 0 && els.every((el) => !el.textContent.includes("…"));
      },
      { timeout: 30000 }
    );
    const mentions = await frame.$$eval(".markdown-preview .powerwiki-mention", (els) =>
      els.map((el) => ({ text: el.textContent, unresolved: el.classList.contains("powerwiki-mention-unresolved") }))
    );
    const raw = await frame.$eval(".markdown-preview", (el) => el.textContent);
    check(mentions.length === 2, `both mentions become chips (${mentions.length})`);
    check(!/@</.test(raw), "the raw @<guid> tag is gone from the rendered page");
    check(
      mentions[0]?.text === `@${TEAM_NAME}`,
      `mention resolves to a display name (${JSON.stringify(mentions[0]?.text)})`
    );
    check(
      mentions[1]?.unresolved === true,
      `an unknown identity falls back cleanly (${JSON.stringify(mentions[1]?.text)})`
    );

    // Rendering: the Azure DevOps `=WxH` image-size suffix. Before this was
    // supported markdown-it rejected the whole image and the author's Markdown
    // showed up as literal text, so assert the <img> exists with the size on it.
    const sized = await frame.$$eval(".markdown-preview img", (els) =>
      els.map((el) => ({ w: el.getAttribute("width"), h: el.getAttribute("height") }))
    );
    const previewText = await frame.$eval(".markdown-preview", (el) => el.textContent);
    check(sized.length === 2, `sized images render as <img> (${sized.length})`);
    check(
      sized[0]?.w === "320" && sized[0]?.h === "180",
      `=320x180 sets both dimensions (${JSON.stringify(sized[0])})`
    );
    check(
      sized[1]?.w === "240" && !sized[1]?.h,
      `=240x sets width only (${JSON.stringify(sized[1])})`
    );
    check(!previewText.includes("=320x180"), "the size suffix is not left as literal text");

    // Editing: the editor should fill the content area rather than stopping at a
    // fixed viewport fraction. In split mode the code pane and the preview pane
    // should end up the same height, with the editor consuming what's left of the
    // shell under the format toolbar.
    const layout = await frame.evaluate(() => {
      const h = (sel) => {
        const el = document.querySelector(sel);
        return el ? Math.round(el.getBoundingClientRect().height) : 0;
      };
      return {
        content: h(".powerwiki-content"),
        shell: h(".wiki-editor-split-shell"),
        code: h(".wiki-editor-split-pane-code"),
        preview: h(".wiki-editor-split-pane-preview"),
        monaco: h(".wiki-editor-split-pane-code .monaco-editor"),
        toolbar: h(".wiki-editor-split-pane-code .wiki-format-toolbar"),
      };
    });
    check(
      Math.abs(layout.code - layout.preview) <= 2,
      `split panes are the same height (code=${layout.code}, preview=${layout.preview})`
    );
    check(
      layout.monaco >= layout.code - layout.toolbar - 4,
      `Monaco fills the code pane (monaco=${layout.monaco}, pane=${layout.code}, toolbar=${layout.toolbar})`
    );
    // The old fixed min(72vh, 820px) left the shell well short of the content
    // area; now it should claim essentially all of it.
    check(
      layout.shell >= layout.content * 0.8,
      `editor fills the content area (shell=${layout.shell}, content=${layout.content})`
    );
    await page.screenshot({ path: path.join(ARTIFACTS_DIR, "21-mentions-and-height.png") });
    await frame.getByRole("button", { name: "Cancel" }).click();
    await sleep(500);
  } catch (error) {
    check(false, `mention rendering / editor height failed: ${error.message}`);
    await page.screenshot({ path: path.join(ARTIFACTS_DIR, "21-mentions-and-height-error.png") });
    await leaveEditor(page, frame);
  }

  // Navigation: the page-tree rail can be dragged wider and snaps back on a
  // double-click.
  try {
    frame = await openWikiPage(page, "#/Home");
    await frame.waitForSelector(".powerwiki-nav-resizer", { timeout: 30000 });
    const navBox = await frame.locator(".powerwiki-nav").boundingBox();
    const handle = await frame.locator(".powerwiki-nav-resizer").boundingBox();
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(handle.x + 150, handle.y + handle.height / 2, { steps: 10 });
    await page.mouse.up();
    await sleep(300);
    const widened = await frame.locator(".powerwiki-nav").boundingBox();
    check(
      widened.width > navBox.width + 100,
      `page tree drags wider (${Math.round(navBox.width)} -> ${Math.round(widened.width)})`
    );
    // The width is a personal preference, so it must survive a reload.
    await page.reload({ waitUntil: "domcontentloaded" });
    frame = await powerWikiFrame(page);
    await frame.waitForSelector(".powerwiki-nav-resizer", { timeout: 30000 });
    const restored = await frame.locator(".powerwiki-nav").boundingBox();
    check(
      Math.abs(restored.width - widened.width) <= 2,
      `the dragged width persists across a reload (${Math.round(restored.width)})`
    );
    await page.screenshot({ path: path.join(ARTIFACTS_DIR, "22-nav-resize.png") });
    // Reset so the profile doesn't carry a widened rail into later runs.
    await frame.dblclick(".powerwiki-nav-resizer");
    await sleep(300);
    const reset = await frame.locator(".powerwiki-nav").boundingBox();
    check(Math.abs(reset.width - 240) <= 2, `double-click resets the rail (${Math.round(reset.width)})`);
  } catch (error) {
    check(false, `page tree resize failed: ${error.message}`);
    await page.screenshot({ path: path.join(ARTIFACTS_DIR, "22-nav-resize-error.png") });
  }

  // Task lists can be ticked in the page view (AB#1946). Each tick is a real
  // PUT with If-Match, so ticking twice in a row proves the second save carries
  // the ETag the first one returned — a stale one is rejected with 412 and the
  // page shows a notice instead. Self-cleaning: a scratch page, deleted after.
  const taskPageName = `PW-Tasks-${Date.now()}`;
  try {
    const pageName = taskPageName;
    promptResponse = pageName;
    frame = await openWikiPage(page, "#/Home");
    await waitForPageTitle(frame, "Home");
    await frame.click(".powerwiki-new-page");
    await frame.waitForSelector(`[aria-label="Actions for ${pageName}"]`, { timeout: 60000 });
    await waitForPageTitle(frame, pageName);
    await frame.waitForSelector(".wiki-editor-mode-select", { timeout: 30000 });
    await frame.selectOption(".wiki-editor-mode-select", "splitCode");
    await frame.waitForSelector(".wiki-editor-split-pane-code .monaco-editor", { timeout: 30000 });
    await frame.evaluate(() => {
      const models = (window.monaco && window.monaco.editor && window.monaco.editor.getModels()) || [];
      if (models[0]) models[0].setValue("# Tasks\n\n- [ ] Canary task\n- [x] Already done\n");
    });
    await frame.waitForSelector(".wiki-editor-split-pane-preview input.task-list-item-checkbox", { timeout: 30000 });
    check(
      await frame.$$eval(".wiki-editor-split-pane-preview input.task-list-item-checkbox", (boxes) =>
        boxes.every((box) => box.disabled)
      ),
      "task lists: read-only in the editor's preview"
    );
    await frame.getByRole("button", { name: "Save", exact: true }).click();
    await frame.waitForSelector(".wiki-editor-mode-select", { state: "detached", timeout: 60000 });

    const box = ".powerwiki-content .markdown-preview input.task-list-item-checkbox";
    const settledAs = (checked) =>
      frame.waitForFunction(
        ([selector, want]) => {
          const first = document.querySelector(selector);
          return !!first && first.checked === want && !first.disabled;
        },
        [box, checked],
        { timeout: 60000 }
      );
    await settledAs(false);
    await frame.click(box);
    await settledAs(true);
    await frame.click(box);
    await settledAs(false);
    await frame.click(box);
    await settledAs(true);
    check(!(await frame.$(".wiki-task-list-notice")), "task lists: three ticks in a row saved without a conflict notice");

    // What was stored, not what the click left on screen.
    frame = await openWikiPage(page, "#/Home");
    await waitForPageTitle(frame, "Home");
    frame = await openWikiPage(page, `#/${pageName}`);
    await waitForPageTitle(frame, pageName);
    await frame.waitForSelector(box, { timeout: 60000 });
    check(
      await frame.$$eval(".powerwiki-content .markdown-preview input.task-list-item-checkbox", (boxes) =>
        boxes.map((entry) => entry.checked).join(",") === "true,true"
      ),
      "task lists: the tick was stored in the page"
    );

    await frame.click(`[aria-label="Actions for ${pageName}"]`);
    await frame.getByRole("menuitem", { name: "Delete" }).click();
    await frame.waitForSelector(`[aria-label="Actions for ${pageName}"]`, { state: "detached", timeout: 60000 });
  } catch (error) {
    check(false, `task list tick round-trip failed: ${error.message}`);
    await page.screenshot({ path: path.join(ARTIFACTS_DIR, "22b-task-list-error.png") });
    // Best effort: do not leave the scratch page behind in the test wiki.
    try {
      await leaveEditor(page, frame);
      const actions = await frame.$(`[aria-label="Actions for ${taskPageName}"]`);
      if (actions) {
        await actions.click();
        await frame.getByRole("menuitem", { name: "Delete" }).click();
        await frame.waitForSelector(`[aria-label="Actions for ${taskPageName}"]`, { state: "detached", timeout: 60000 });
      }
    } catch {
      console.log(`could not remove the scratch page ${taskPageName}; delete it by hand`);
    }
  }

  // History follows renames, as the built-in wiki does. Azure DevOps has no
  // `git log --follow`, so without the rename-hop walk this would show only the
  // rename commit and the page's creation would be invisible. Runs last: it
  // creates, renames, and deletes a page, so a failure mid-flow can't leave the
  // app in a state that breaks the checks above.
  try {
    const original = `PW-Rename-${Date.now()}`;
    const renamed = `${original}-renamed`;
    promptResponse = original;
    await frame.click(".powerwiki-new-page");
    await frame.waitForSelector(`[aria-label="Actions for ${original}"]`, { timeout: 60000 });
    await leaveEditor(page, frame);

    promptResponse = renamed;
    await frame.click(`[aria-label="Actions for ${original}"]`);
    await frame.getByRole("menuitem", { name: "Rename" }).click();
    await frame.waitForSelector(`[aria-label="Actions for ${renamed}"]`, { timeout: 60000 });

    // Navigate by hash rather than clicking the tree: deterministic, and it
    // makes the renamed page the active one whose history we open.
    frame = await openWikiPage(page, `#/${renamed}`);
    await frame.click(".powerwiki-header-menu-button");
    await frame.getByRole("menuitem", { name: "History" }).click();
    await frame.waitForSelector(".wiki-history-item", { timeout: 90000 });
    await sleep(2000);

    const comments = await frame.$$eval(".wiki-history-item", (els) =>
      els.map((el) => (el.textContent || "").replace(/\s+/g, " "))
    );
    const joined = comments.join(" | ");
    check(comments.length >= 2, `history spans the rename (${comments.length} revisions)`);
    check(/Renamed page/i.test(joined), "the rename commit is listed");
    check(
      new RegExp(`Added page '/${original}'`, "i").test(joined),
      "the pre-rename creation is still listed, under the old name"
    );

    await frame.click(".wiki-export-close");
    await sleep(400);
    await frame.click(`[aria-label="Actions for ${renamed}"]`);
    await frame.getByRole("menuitem", { name: "Delete" }).click();
    await frame.waitForSelector(`[aria-label="Actions for ${renamed}"]`, { state: "detached", timeout: 60000 });
  } catch (error) {
    check(false, `history-across-rename failed: ${error.message}`);
    await page.screenshot({ path: path.join(ARTIFACTS_DIR, "23-rename-history-error.png") });
  }

  // Responsive layout (AB#1977): in a phone-sized and a tablet-sized window the
  // extension frame must not scroll sideways, the search must not sit on the
  // title, and at phone size the pages are a sheet from the bottom bar (AB#1979)
  // that opens and navigates.
  // Measured inside the real frame, whose width Azure DevOps' own navigation
  // decides - the sandbox cannot show that. A temporary page with a wide table,
  // a long code line and a diagram goes in and out through the REST API.
  {
    const api = authenticatedRequestContext.request;
    const responsivePage = `/PW-Smoke-Responsive-${Date.now()}`;
    let pagesUrl;
    let created = false;
    try {
      const wikis = (await (await api.get(`${COLLECTION_URL}/${PROJECT}/_apis/wiki/wikis?api-version=7.1`)).json()).value;
      const wiki = wikis.find((w) => w.type === "projectWiki") ?? wikis[0];
      pagesUrl = `${COLLECTION_URL}/${PROJECT}/_apis/wiki/wikis/${wiki.id}/pages`;
      const wideRow = Array.from({ length: 14 }, (_, index) => `Column ${index + 1}`);
      const content = [
        "# A responsive smoke page with a title long enough to need an ellipsis on a phone",
        "",
        `| ${wideRow.join(" | ")} |`,
        `| ${wideRow.map(() => "---").join(" | ")} |`,
        `| ${wideRow.map((cell) => `${cell} value`).join(" | ")} |`,
        "",
        "```",
        `const aVeryLongLine = "${"x".repeat(240)}";`,
        "```",
        "",
        "```mermaid",
        "flowchart LR",
        "  A[Start] --> B[Second step] --> C[Third step] --> D[Fourth step] --> E[Fifth step] --> F[Done]",
        "```",
        "",
      ].join("\n");
      const put = await api.put(`${pagesUrl}?path=${encodeURIComponent(responsivePage)}&api-version=7.1`, {
        headers: { "Content-Type": "application/json" },
        data: { content },
      });
      created = put.ok();
      check(created, `responsive: created the temporary page (${put.status()})`);
      if (created) {
        for (const size of [
          { width: 1024, height: 768, phone: false },
          { width: 390, height: 844, phone: true },
        ]) {
          await page.setViewportSize({ width: size.width, height: size.height });
          frame = await openWikiPage(page, `#${responsivePage}`);
          await frame.waitForSelector(".markdown-preview table", { timeout: 60000 });
          await frame.waitForSelector(".markdown-preview pre.mermaid-rendered svg", { timeout: 60000 }).catch(() => {});
          await sleep(1000);
          const measured = await frame.evaluate(() => {
            const box = (selector) => document.querySelector(selector)?.getBoundingClientRect();
            const title = box(".powerwiki-header-title h1");
            const search = box(".powerwiki-header-search, .powerwiki-header-search-toggle");
            const overlap = Boolean(
              title && search &&
                title.left < search.right && search.left < title.right &&
                title.top < search.bottom && search.top < title.bottom
            );
            return {
              layout: document.querySelector(".powerwiki-shell")?.getAttribute("data-layout") ?? "",
              scrollWidth: document.documentElement.scrollWidth,
              clientWidth: document.documentElement.clientWidth,
              header: box(".powerwiki-header")?.height ?? 0,
              content: box(".powerwiki-content")?.width ?? 0,
              overlap,
            };
          });
          const label = `responsive ${size.width}px (frame ${measured.clientWidth}px, ${measured.layout})`;
          check(
            measured.scrollWidth <= measured.clientWidth,
            `${label}: no sideways scroll in the frame (${measured.scrollWidth} of ${measured.clientWidth})`
          );
          check(!measured.overlap, `${label}: search does not overlap the page title`);
          check(measured.header <= (size.phone ? 100 : 90), `${label}: header is ${Math.round(measured.header)}px tall`);
          await page.screenshot({ path: path.join(ARTIFACTS_DIR, `25-responsive-${size.width}.png`) });

          if (size.phone) {
            check(measured.layout === "narrow", `${label}: the phone layout is in use`);
            check(measured.content >= 300, `${label}: the page is ${Math.round(measured.content)}px wide`);
            await frame.click(".powerwiki-bottom-bar .powerwiki-bar-pages");
            await frame.waitForSelector(".powerwiki-pages-sheet.open", { timeout: 15000 });
            await sleep(400); // let the sheet finish rising before the screenshot
            await page.screenshot({ path: path.join(ARTIFACTS_DIR, "25-responsive-390-tree.png") });
            await frame.locator(".powerwiki-pages-sheet .wiki-page-tree-link", { hasText: "Home" }).first().click();
            await waitForPageTitle(frame, "Home", 60000);
            const closed = await frame
              // A closed sheet is hidden (slid away, inert), never "visible".
              .waitForSelector(".powerwiki-pages-sheet:not(.open)", { state: "attached", timeout: 15000 })
              .then(() => true)
              .catch(() => false);
            check(closed, `${label}: the Pages sheet navigated to Home and closed`);
          }
        }
      }
    } catch (error) {
      check(false, `responsive layout failed: ${error.message}`);
      await page.screenshot({ path: path.join(ARTIFACTS_DIR, "25-responsive-error.png") });
    } finally {
      await page.setViewportSize({ width: 1600, height: 1000 }).catch(() => {});
      if (created) {
        frame = await returnHome(page, frame);
        try {
          const removed = await api.delete(`${pagesUrl}?path=${encodeURIComponent(responsivePage)}&api-version=7.1`);
          check(removed.ok(), `responsive: deleted the temporary page (${removed.status()})`);
        } catch (error) {
          check(false, `responsive: could not delete ${responsivePage} (${error.message})`);
        }
        frame = await returnHome(page, frame);
      }
    }
  }

  // Needs your review and Copy link (AB#1981), at phone width. A temporary page
  // gets, through REST, one suggested edit and one ordinary comment, both by the
  // signed-in identity. Opening the page puts it in Recent; Needs your review
  // (from the Pages sheet) must list the suggestion, and Apply there must go
  // through the page's own merge review and conditional save and answer the
  // thread "Applied". One identity only, so the rule checked is the one that
  // holds for it: an open suggestion is listed whoever wrote it, while a
  // thread whose last comment is the user's own counts as answered and must
  // NOT be listed. Copy link is checked on the same page: the hub frame denies
  // web-share, so the ⋮ menu must offer Copy link, and the copied URL must
  // carry the route in `?route=`. Last, a like from the comments sheet must be
  // stored (reactions under the extension's existing scopes). Returns to Home
  // before deleting the page.
  {
    const api = authenticatedRequestContext.request;
    const reviewPage = `/PW-Smoke-Review-${Date.now()}`;
    const token = `review-${Date.now()}`;
    const original = "# Review smoke\n\nLine A: original\n\nLine B: unchanged\n";
    let pagesUrl;
    let pageUrl;
    let pageId;
    let created = false;
    try {
      const wikis = (await (await api.get(`${COLLECTION_URL}/${PROJECT}/_apis/wiki/wikis?api-version=7.1`)).json()).value;
      const wiki = wikis.find((w) => w.type === "projectWiki") ?? wikis[0];
      pagesUrl = `${COLLECTION_URL}/${PROJECT}/_apis/wiki/wikis/${wiki.id}/pages`;
      pageUrl = `${pagesUrl}?path=${encodeURIComponent(reviewPage)}&api-version=7.1`;
      const put = await api.put(pageUrl, { headers: { "Content-Type": "application/json" }, data: { content: original } });
      created = put.ok();
      check(created, `review queue: created the temporary page (${put.status()})`);

      if (created) {
        pageId = (await put.json()).id;
        const commentsUrl = `${pagesUrl}/${pageId}/comments?api-version=7.1-preview.1`;
        // The suggestion in the form PowerWiki posts (AB#1952): a diff block and
        // the hidden metadata line ({"v":1}, base64url).
        const suggestionText = [
          `**Suggested edit:** Suggest ${token}`,
          "",
          "```diff",
          "@@ -3,1 +3,1 @@",
          "-Line A: original",
          "+Line A: applied from Needs your review",
          "```",
          "",
          '[pw-suggestion]: # "eyJ2IjoxfQ"',
        ].join("\n");
        const posted = await Promise.all(
          [suggestionText, `Own comment ${token}`].map((text) =>
            api.post(commentsUrl, { headers: { "Content-Type": "application/json" }, data: { text } })
          )
        );
        check(posted.every((response) => response.ok()), `review queue: seeded a suggestion and a comment (${posted.map((r) => r.status()).join(", ")})`);
        const suggestionId = (await posted[0].json()).id;

        await page.setViewportSize({ width: 390, height: 844 });
        frame = await openWikiPage(page, `#${reviewPage}`);
        await waitForPageTitle(frame, reviewPage.slice(1), 60000);
        await frame.waitForSelector('.powerwiki-anchored-layer[data-anchored-comments="on"]', { timeout: 60000 });

        // Copy link: the frame cannot share, so the menu says Copy link and a
        // tap copies through execCommand. Catch what reaches the clipboard.
        await frame.evaluate(() => {
          window.__pwCopied = undefined;
          document.addEventListener(
            "copy",
            (event) => {
              window.__pwCopied = event.target?.value ?? document.getSelection()?.toString();
            },
            { capture: true, once: true }
          );
        });
        await frame.click(".powerwiki-header-menu-button");
        const shareLabels = await frame.locator('[role="menu"] [role="menuitem"]').allInnerTexts();
        check(shareLabels.includes("Copy link"), `copy link: the ⋮ menu offers Copy link in the hub frame (${shareLabels.join(" | ")})`);
        await frame.getByRole("menuitem", { name: /^(Copy link|Share page…)$/ }).click();
        const toast = await frame
          .waitForSelector(".powerwiki-share-toast", { timeout: 15000 })
          .then((element) => element.textContent())
          .catch(() => "");
        check(toast === "Link copied", `copy link: the toast says ${JSON.stringify(toast)}`);
        const copied = (await frame.evaluate(() => window.__pwCopied)) ?? "";
        const route = new URL(copied || "https://invalid.example/").searchParams.get("route") ?? "";
        check(route === reviewPage, `copy link: the copied URL carries ?route=${reviewPage} (${copied})`);

        // Needs your review, from the Pages sheet.
        await frame.click(".powerwiki-bottom-bar .powerwiki-bar-pages");
        await frame.waitForSelector(".powerwiki-pages-sheet.open", { timeout: 15000 });
        await frame.click(".powerwiki-sheet-review");
        const entry = frame.locator('.powerwiki-review-entry[data-review-kind="suggestion"]', { hasText: token });
        const listed = await entry.waitFor({ timeout: 60000 }).then(() => true).catch(() => false);
        check(listed, "review queue: Needs your review lists the open suggestion on a recent page");
        const ownListed = await frame.locator(".powerwiki-review-entry", { hasText: `Own comment ${token}` }).count();
        check(ownListed === 0, "review queue: a thread whose last comment is the user's own is not listed");
        await page.screenshot({ path: path.join(ARTIFACTS_DIR, "25-review-queue-390.png") });

        if (listed) {
          await entry.locator(".powerwiki-suggestion-card button", { hasText: "Apply" }).click();
          const review = await frame
            .waitForSelector(".wiki-merge-review-dialog", { timeout: 60000 })
            .then(() => true)
            .catch(() => false);
          check(review, "review queue: Apply opens the page's merge review");
          if (review) {
            await frame.waitForSelector(".wiki-merge-review-dialog .monaco-diff-editor", { timeout: 30000 }).catch(() => {});
            await frame.click('.wiki-merge-review-dialog button:has-text("Save page")');
            await frame.waitForSelector(".wiki-editor-shell", { state: "detached", timeout: 60000 });
          }
          const saved = (await (await api.get(`${pageUrl}&includeContent=true`)).json()).content ?? "";
          check(saved.includes("Line A: applied from Needs your review"), `review queue: the page was saved with the suggestion (${JSON.stringify(saved.slice(0, 120))})`);
          // The reply is written after the save; listing it has taken more
          // than ten seconds on the canary (see suggested edits above).
          let answered = false;
          let thread = [];
          for (let attempt = 0; attempt < 60 && !answered; attempt += 1) {
            const listedComments = (await (await api.get(`${commentsUrl}&$expand=32`)).json()).comments ?? [];
            thread = listedComments
              .flatMap((comment) => [comment, ...(comment.replies?.comments ?? [])])
              .filter((comment) => comment.id === suggestionId || comment.parentId === suggestionId);
            answered = thread.some((comment) => comment.parentId === suggestionId && comment.text === "Applied");
            if (!answered) {
              await page.waitForTimeout(1000);
            }
          }
          check(answered, "review queue: the suggestion's thread is answered \"Applied\"");
          if (!answered) {
            // Say what the thread held and what the app showed, so a slow
            // write and a missing one differ.
            const shown = await frame.locator("[role='alert']").allInnerTexts().catch(() => []);
            console.log(
              `  review queue thread: ${JSON.stringify(
                thread.map((comment) => ({ id: comment.id, parentId: comment.parentId, status: comment.status, text: comment.text?.slice(0, 40) }))
              )}; alerts ${JSON.stringify(shown.filter(Boolean))}`
            );
          }
        }

        // A like from the comments sheet, under the extension's own scopes
        // (vso.wiki_write): read back through REST with reactions expanded.
        const ownId = (await posted[1].json()).id;
        if (!(await frame.locator(".powerwiki-comments").count())) {
          await frame.click(".powerwiki-bottom-bar .powerwiki-bar-comments").catch(() => {});
        }
        const ownThread = frame.locator(".powerwiki-comments .powerwiki-comment-thread", { hasText: `Own comment ${token}` });
        const likeShown = await ownThread
          .locator('.powerwiki-comment-reaction[data-reaction="like"]')
          .first()
          .waitFor({ timeout: 30000 })
          .then(() => true)
          .catch(() => false);
        check(likeShown, "reactions: the comment offers Like in the comments sheet");
        if (likeShown) {
          await ownThread.locator('.powerwiki-comment-reaction[data-reaction="like"]').first().click();
          let liked;
          for (let attempt = 0; attempt < 20 && !liked; attempt += 1) {
            await page.waitForTimeout(1000);
            const listedComments = (await (await api.get(`${commentsUrl}&$expand=33`)).json()).comments ?? [];
            liked = listedComments
              .find((comment) => comment.id === ownId)
              ?.reactions?.find((reaction) => reaction.type === 0 || String(reaction.type).toLowerCase() === "like");
          }
          check(Boolean(liked && liked.count >= 1), `reactions: the like was stored (${JSON.stringify(liked ?? null)})`);
          const alert = await frame.locator(".powerwiki-comments [role='alert']").allInnerTexts().catch(() => []);
          check(alert.length === 0, `reactions: no error in the sheet (${alert.join(" | ")})`);
        }
      }
    } catch (error) {
      check(false, `review queue failed: ${error.message}`);
      await page.screenshot({ path: path.join(ARTIFACTS_DIR, "25-review-queue-error.png") });
    } finally {
      await leaveEditor(page, frame);
      await closeDrawers(frame);
      await page.setViewportSize({ width: 1600, height: 1000 }).catch(() => {});
      if (created) {
        frame = await returnHome(page, frame);
        try {
          const removed = await api.delete(`${pagesUrl}?path=${encodeURIComponent(reviewPage)}&api-version=7.1`);
          check(removed.ok(), `review queue: deleted the temporary page (${removed.status()})`);
        } catch (error) {
          check(false, `review queue: could not delete ${reviewPage} (${error.message})`);
        }
        frame = await returnHome(page, frame);
      }
    }
  }

  // Phone emulation (AB#1978): the hub reloaded as a phone would ask for it,
  // with a mobile user agent and touch, at a Pixel 7's 412x839. A mobile user
  // agent changes what Azure DevOps serves (its compact header, no left nav),
  // which the window-size checks above cannot show. Then: the narrow layout, no
  // sideways scroll, the Pages sheet and Search on the bottom bar (AB#1979), and landscape. Time to
  // the first readable text is logged, not checked.
  //
  // Limits, measured in docs/azure-devops-constraints.md: the size is set as a
  // window size, not as a mobile layout viewport, because Azure DevOps' empty
  // viewport meta gives a real phone a 980px page, and Chromium's emulation of
  // the cross-origin frame inside that is not faithful. Read the results as
  // "Azure DevOps' mobile chrome around a phone-width frame".
  {
    const phone = { width: 412, height: 839 };
    const phoneUserAgent =
      "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36";
    let cdp;
    const phoneFrameState = (f) =>
      f.evaluate(() => ({
        layout: document.querySelector(".powerwiki-shell")?.getAttribute("data-layout") ?? "",
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
        clientHeight: document.documentElement.clientHeight,
        header: document.querySelector(".powerwiki-header")?.getBoundingClientRect().height ?? 0,
        title: document.querySelector(".powerwiki-header-title h1")?.textContent?.trim() ?? "",
      }));
    try {
      cdp = await context.newCDPSession(page);
      await cdp.send("Emulation.setUserAgentOverride", {
        userAgent: phoneUserAgent,
        platform: "Linux armv81",
        userAgentMetadata: {
          brands: [{ brand: "Chromium", version: "143" }],
          fullVersion: "143.0.0.0",
          platform: "Android",
          platformVersion: "14",
          architecture: "",
          model: "Pixel 7",
          mobile: true,
        },
      });
      await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      await page.setViewportSize(phone);
      // A full load, so Azure DevOps sees the mobile user agent from the start.
      await page.goto("about:blank");
      const started = Date.now();
      frame = await openWikiPage(page, "#/Home");
      await frame.waitForFunction(
        () =>
          document.querySelector(".powerwiki-header-title h1")?.textContent?.trim() === "Home" &&
          (document.querySelector(".powerwiki-content .markdown-preview")?.textContent ?? "").trim().length > 20,
        undefined,
        { timeout: 90000 }
      );
      console.log(`INFO: phone: first readable text of Home after ${Date.now() - started} ms (unthrottled)`);

      const host = await page.evaluate(() => {
        const iframe = [...document.querySelectorAll("iframe")].find((f) => f.getBoundingClientRect().width > 200);
        const box = iframe?.getBoundingClientRect();
        return {
          mobile: navigator.userAgentData?.mobile ?? /Mobile/.test(navigator.userAgent),
          frame: box ? { left: Math.round(box.left), top: Math.round(box.top), width: Math.round(box.width) } : null,
        };
      });
      console.log(
        `INFO: phone: Azure DevOps sees a mobile agent: ${host.mobile}; extension frame at x=${host.frame?.left}, ` +
          `y=${host.frame?.top}, ${host.frame?.width}px wide of ${phone.width}`
      );
      let state = await phoneFrameState(frame);
      const label = `phone ${phone.width}x${phone.height} (frame ${state.clientWidth}px, ${state.layout})`;
      check(state.layout === "narrow", `${label}: the narrow layout is in use`);
      check(
        state.scrollWidth <= state.clientWidth,
        `${label}: no sideways scroll in the frame (${state.scrollWidth} of ${state.clientWidth})`
      );
      await page.screenshot({ path: path.join(ARTIFACTS_DIR, "26-phone-home.png") });

      // The bottom bar's Pages opens the sheet, and a tree link navigates (and closes it).
      await frame.click(".powerwiki-bottom-bar .powerwiki-bar-pages");
      await frame.waitForSelector(".powerwiki-pages-sheet.open", { timeout: 15000 });
      const treeLink = frame
        .locator(".powerwiki-pages-sheet .wiki-page-tree-link")
        .filter({ hasNotText: /^\s*Home\s*$/ })
        .first();
      const linkName = ((await treeLink.textContent()) ?? "").trim();
      await treeLink.click();
      await waitForPageTitle(frame, linkName, 60000);
      const drawerClosed = await frame
        .waitForSelector(".powerwiki-pages-sheet:not(.open)", { state: "attached", timeout: 15000 })
        .then(() => true)
        .catch(() => false);
      check(drawerClosed, `${label}: the Pages sheet opened, "${linkName}" navigated, and the sheet closed`);

      // Search on the bottom bar opens a field over the header, and a title
      // match there navigates (page titles are matched in the app, so no
      // search index is needed).
      await frame.click(".powerwiki-bottom-bar .powerwiki-bar-search");
      const searchField = frame.locator(".powerwiki-header .powerwiki-header-search-input");
      await searchField.waitFor({ state: "visible", timeout: 10000 });
      await searchField.fill("Home");
      await frame
        .locator(".powerwiki-search-results .powerwiki-search-hit", { hasText: "Home" })
        .first()
        .click({ timeout: 30000 });
      await waitForPageTitle(frame, "Home", 60000);
      check(true, `${label}: Search on the bottom bar opened the search, and a result opened Home`);

      // Landscape: the same phone turned sideways.
      await page.setViewportSize({ width: phone.height, height: phone.width });
      await frame
        .waitForFunction(
          (width) => document.documentElement.clientWidth > width,
          phone.width,
          { timeout: 15000 }
        )
        .catch(() => {});
      await sleep(800);
      state = await phoneFrameState(frame);
      const landscape = `phone landscape ${phone.height}x${phone.width} (frame ${state.clientWidth}px, ${state.layout})`;
      check(state.layout !== "wide", `${landscape}: not the wide layout`);
      check(
        state.scrollWidth <= state.clientWidth,
        `${landscape}: no sideways scroll in the frame (${state.scrollWidth} of ${state.clientWidth})`
      );
      check(
        state.header > 0 && state.header <= state.clientHeight / 2,
        `${landscape}: the header (${Math.round(state.header)}px) leaves most of the ${state.clientHeight}px height to the page`
      );
      await page.screenshot({ path: path.join(ARTIFACTS_DIR, "26-phone-landscape.png") });
    } catch (error) {
      check(false, `phone emulation failed: ${error.message}`);
      await page.screenshot({ path: path.join(ARTIFACTS_DIR, "26-phone-error.png") }).catch(() => {});
    } finally {
      // Back to the desktop: clear the overrides, restore the window and reload.
      await cdp?.send("Emulation.setUserAgentOverride", { userAgent: "" }).catch(() => {});
      await cdp?.send("Emulation.setTouchEmulationEnabled", { enabled: false }).catch(() => {});
      await cdp?.detach().catch(() => {});
      await page.setViewportSize({ width: 1600, height: 1000 }).catch(() => {});
      await page.goto("about:blank").catch(() => {});
      frame = await returnHome(page, frame);
    }
  }

  // Phone navigation (AB#1979), at a phone-sized window: the bottom bar, the
  // breadcrumb (and Back after it), the Pages sheet navigating, and a favourite
  // that survives a reload, stored per person by Azure DevOps' extension data
  // service. Two temporary pages (a parent and a child) go in and out through
  // the REST API; the favourite is removed through the menu, and the Recent
  // entries go when the pages do (they are pruned once the page list loads),
  // which the last step checks.
  {
    const api = authenticatedRequestContext.request;
    const parentName = `PW-Smoke-PhoneNav-${Date.now()}`;
    const parentPath = `/${parentName}`;
    const childName = "Phone nav child";
    const childPath = `${parentPath}/${childName}`;
    const label = "phone navigation 390px";
    const created = [];
    let pagesUrl;
    let favourited = false;
    const openPagesSheet = async () => {
      await frame.click(".powerwiki-bottom-bar .powerwiki-bar-pages");
      await frame.waitForSelector(".powerwiki-pages-sheet.open", { timeout: 15000 });
      await sleep(400); // let the sheet finish rising
    };
    const sheetClosed = () =>
      frame
        // A closed sheet is hidden (slid away, inert), never "visible".
        .waitForSelector(".powerwiki-pages-sheet:not(.open)", { state: "attached", timeout: 15000 })
        .then(() => true)
        .catch(() => false);
    const reloadAt = async (hash, title) => {
      await page.goto("about:blank");
      frame = await openWikiPage(page, hash);
      await waitForPageTitle(frame, title, 90000);
    };
    try {
      const wikis = (await (await api.get(`${COLLECTION_URL}/${PROJECT}/_apis/wiki/wikis?api-version=7.1`)).json()).value;
      const wiki = wikis.find((w) => w.type === "projectWiki") ?? wikis[0];
      pagesUrl = `${COLLECTION_URL}/${PROJECT}/_apis/wiki/wikis/${wiki.id}/pages`;
      for (const [pagePath, content] of [
        [parentPath, `# ${parentName}\n\nA temporary parent page for the phone navigation check.\n`],
        [childPath, "# Phone nav child\n\nA temporary child page for the phone navigation check.\n"],
      ]) {
        const put = await api.put(`${pagesUrl}?path=${encodeURIComponent(pagePath)}&api-version=7.1`, {
          headers: { "Content-Type": "application/json" },
          data: { content },
        });
        check(put.ok(), `${label}: created ${pagePath} (${put.status()})`);
        if (!put.ok()) {
          throw new Error(`could not create ${pagePath}`);
        }
        created.push(pagePath);
      }

      await page.setViewportSize({ width: 390, height: 844 });
      await reloadAt(`#${childPath}`, childName);

      // The bar, in place of the header's ☰ and search icon.
      const bar = await frame.evaluate(() => ({
        labels: [...document.querySelectorAll(".powerwiki-bottom-bar button")].map((button) =>
          (button.textContent ?? "").replace(/\d+/g, "").trim()
        ),
        smallest: Math.min(
          ...[...document.querySelectorAll(".powerwiki-bottom-bar button")].map((button) => {
            const box = button.getBoundingClientRect();
            return Math.min(box.width, box.height);
          })
        ),
        headerButtons: document.querySelectorAll(".powerwiki-nav-toggle, .powerwiki-header-search-toggle").length,
        header: document.querySelector(".powerwiki-header")?.getBoundingClientRect().height ?? 0,
      }));
      check(
        bar.labels.join(" · ") === "Pages · Search · Comments · Edit",
        `${label}: the bottom bar offers ${bar.labels.join(" · ") || "nothing"}`
      );
      check(bar.smallest >= 44, `${label}: every bar button is at least 44px (smallest ${Math.round(bar.smallest)}px)`);
      check(bar.headerButtons === 0, `${label}: the header has no ☰ or search icon of its own`);
      check(bar.header <= 100, `${label}: the header is ${Math.round(bar.header)}px tall`);
      await page.screenshot({ path: path.join(ARTIFACTS_DIR, "27-phone-nav-bar.png") });

      // The breadcrumb opens the parent, and Back returns to the child.
      const crumbs = (await frame.locator(".powerwiki-header .powerwiki-breadcrumb li").allInnerTexts()).map((text) =>
        text.trim()
      );
      check(
        crumbs.join(" / ") === `${parentName} / ${childName}`,
        `${label}: the breadcrumb reads "${crumbs.join(" / ")}"`
      );
      await frame.locator(".powerwiki-header .powerwiki-breadcrumb-link", { hasText: parentName }).click();
      await waitForPageTitle(frame, parentName, 60000);
      check(true, `${label}: the breadcrumb opened the parent page`);
      await page.goBack();
      const backToChild = await waitForPageTitle(frame, childName, 30000).then(
        () => true,
        () => false
      );
      check(backToChild, `${label}: Back after the breadcrumb returns to the child page`);

      // The Pages sheet: find the parent by name and open it.
      await openPagesSheet();
      await page.screenshot({ path: path.join(ARTIFACTS_DIR, "27-phone-nav-sheet.png") });
      await frame.locator('.powerwiki-pages-sheet input[aria-label="Filter pages by name"]').fill(parentName);
      await frame.locator(".powerwiki-pages-sheet .wiki-page-tree-link", { hasText: parentName }).first().click();
      await waitForPageTitle(frame, parentName, 60000);
      check(await sheetClosed(), `${label}: the Pages sheet found "${parentName}" by name, opened it, and closed`);

      // A favourite, added from the ⋮ menu, is still there after a reload.
      await frame.click(".powerwiki-header-menu-button");
      await frame.getByRole("menuitem", { name: "Add to favourites" }).click();
      favourited = true;
      await sleep(4000); // the write waits 1.5s, then goes to the extension data service
      await reloadAt("#/Home", "Home");
      await openPagesSheet();
      const favourite = frame.locator(".powerwiki-bookmarks-favourites .powerwiki-sheet-link", { hasText: parentName });
      const kept = await favourite
        .waitFor({ timeout: 30000 })
        .then(() => true)
        .catch(() => false);
      check(kept, `${label}: the favourite "${parentName}" survived a reload`);
      const recent = await frame.locator(".powerwiki-bookmarks-recent .powerwiki-sheet-link-title").allInnerTexts();
      check(recent.includes(childName), `${label}: Recent lists the child page (${recent.join(", ")})`);
      await page.screenshot({ path: path.join(ARTIFACTS_DIR, "27-phone-nav-favourite.png") });
      if (kept) {
        await favourite.click();
        await waitForPageTitle(frame, parentName, 60000);
        check(await sheetClosed(), `${label}: the favourite opened its page`);
      }
    } catch (error) {
      check(false, `phone navigation failed: ${error.message}`);
      await page.screenshot({ path: path.join(ARTIFACTS_DIR, "27-phone-nav-error.png") }).catch(() => {});
    } finally {
      // Take the favourite away the way a person would.
      if (favourited) {
        try {
          frame = await openWikiPage(page, `#${parentPath}`);
          await waitForPageTitle(frame, parentName, 60000);
          await frame.click(".powerwiki-header-menu-button");
          await frame.getByRole("menuitem", { name: "Remove from favourites" }).click();
          await sleep(4000); // the write waits 1.5s, then goes to the extension data service
          check(true, `${label}: removed the favourite`);
        } catch (error) {
          check(false, `${label}: could not remove the favourite "${parentName}" (${error.message})`);
        }
      }
      await page.setViewportSize({ width: 1600, height: 1000 }).catch(() => {});
      frame = await returnHome(page, frame);
      for (const pagePath of [...created].reverse()) {
        try {
          const removed = await api.delete(`${pagesUrl}?path=${encodeURIComponent(pagePath)}&api-version=7.1`);
          check(removed.ok(), `${label}: deleted ${pagePath} (${removed.status()})`);
        } catch (error) {
          check(false, `${label}: could not delete ${pagePath} (${error.message})`);
        }
      }
      // The deleted pages leave Recent once the page list has loaded again.
      if (created.length > 0) {
        try {
          await page.setViewportSize({ width: 390, height: 844 });
          await reloadAt("#/Home", "Home");
          await openPagesSheet();
          const pruned = await frame
            .waitForFunction(
              (name) =>
                ![...document.querySelectorAll(".powerwiki-pages-sheet .powerwiki-sheet-link")].some((link) =>
                  (link.textContent ?? "").includes(name)
                ),
              parentName,
              { timeout: 30000 }
            )
            .then(() => true)
            .catch(() => false);
          check(pruned, `${label}: the deleted pages left Recent and Favourites`);
          await page.keyboard.press("Escape");
        } catch (error) {
          check(false, `${label}: could not confirm Recent was cleaned up (${error.message})`);
        } finally {
          await page.setViewportSize({ width: 1600, height: 1000 }).catch(() => {});
          await page.goto("about:blank").catch(() => {});
          frame = await returnHome(page, frame);
        }
      }
    }
  }

  // Issue #85: a code wiki (a repository folder published as a wiki) rejects
  // every page write that does not name its branch. Create, edit with an
  // uploaded image, rename and delete a page there, and read what was stored
  // back from Git. Skipped when the project has no code wiki of that name
  // (PW_CODE_WIKI, default "CodeWikiTest", published from a repository folder).
  const codeWikiName = process.env.PW_CODE_WIKI ?? "CodeWikiTest";
  const codeWiki = await findWiki(authenticatedRequestContext, codeWikiName).catch(() => undefined);
  if (codeWiki?.type !== "codeWiki") {
    console.log(`code wiki checks skipped (no code wiki named ${codeWikiName})`);
  } else {
    const codeWikiUploads = uploadedAttachments.length;
    // No hyphens in the names: the wiki stores a "-" in a file name as "%2D".
    const original = `PWCodeWiki${Date.now()}`;
    const renamed = `${original}Renamed`;
    const branch = codeWiki.versions?.[0]?.version;
    const mapped = (codeWiki.mappedPath ?? "/").replace(/\/+$/, "");
    const readStored = async (name) => {
      const url =
        `${COLLECTION_URL}/${PROJECT}/_apis/git/repositories/${codeWiki.repositoryId}/items` +
        `?path=${encodeURIComponent(`${mapped}/${name}.md`)}&versionDescriptor.version=${encodeURIComponent(branch)}` +
        `&versionDescriptor.versionType=branch&api-version=7.1`;
      // A single file comes back raw, not as JSON (and a new page is empty).
      const response = await authenticatedRequestContext.request.get(url);
      return response.ok() ? await response.text() : undefined;
    };
    const wikiHash = (pagePath) => `#/wikis/${encodeURIComponent(codeWikiName)}/${encodeURI(pagePath)}`;
    try {
      // Open a page, not the root: the pages API answers "/" (a folder) with
      // JSON even when asked for text.
      frame = await openWikiPage(page, wikiHash("Home"));
      await waitForPageTitle(frame, "Home");
      promptResponse = original;
      await frame.click(".powerwiki-new-page");
      await frame.waitForSelector(`[aria-label="Actions for ${original}"]`, { timeout: 60000 });
      check((await readStored(original)) !== undefined, "code wiki: created a page (stored in Git)");

      // A new page opens straight in the editor.
      await waitForPageTitle(frame, original);
      await frame.waitForSelector(".wiki-editor-mode-select", { timeout: 30000 });
      await frame.selectOption(".wiki-editor-mode-select", "splitCode");
      await frame.waitForSelector(".wiki-editor-split-pane-code .monaco-editor", { timeout: 30000 });
      const marker = `CODE_WIKI_EDIT_${Date.now()}`;
      await frame.evaluate((mk) => {
        const models = (window.monaco && window.monaco.editor && window.monaco.editor.getModels()) || [];
        if (models[0]) models[0].setValue(`# Code wiki\n\n${mk}\n\n`);
      }, marker);
      await frame.click(".wiki-editor-split-pane-code .monaco-editor");
      await page.keyboard.press("Control+End");
      await frame.setInputFiles('input[type="file"]', {
        name: `pw-smoke-cw-${Date.now()}.png`,
        mimeType: "image/png",
        buffer: Buffer.from(PNG_BASE64, "base64"),
      });
      await frame.waitForSelector(".wiki-editor-split-pane-preview .markdown-preview img", { timeout: 60000 });
      await frame.getByRole("button", { name: "Save", exact: true }).click();
      await frame.waitForSelector(".wiki-editor-mode-select", { state: "detached", timeout: 60000 });
      const stored = (await readStored(original)) ?? "";
      check(stored.includes(marker), "code wiki: edit saved to Git");
      check(
        /\]\(\/\.attachments\/pw-smoke-cw-/.test(stored),
        `code wiki: image stored with its wiki path (${JSON.stringify(stored.match(/\]\([^)]*\)/)?.[0] ?? null)})`
      );
      await frame.waitForFunction(
        () => {
          const img = document.querySelector(".powerwiki-content .markdown-preview img");
          return !!img && img.complete && img.naturalWidth > 0;
        },
        undefined,
        { timeout: 60000 }
      ).catch(() => {});
      check(
        await frame.evaluate(() => (document.querySelector(".powerwiki-content .markdown-preview img")?.naturalWidth ?? 0) > 0),
        "code wiki: uploaded image renders on the saved page"
      );
      await page.screenshot({ path: path.join(ARTIFACTS_DIR, "24-code-wiki.png") });

      promptResponse = renamed;
      await frame.click(`[aria-label="Actions for ${original}"]`);
      await frame.getByRole("menuitem", { name: "Rename" }).click();
      await frame.waitForSelector(`[aria-label="Actions for ${renamed}"]`, { timeout: 60000 });
      check((await readStored(renamed)) !== undefined, "code wiki: renamed the page");

      await frame.click(`[aria-label="Actions for ${renamed}"]`);
      await frame.getByRole("menuitem", { name: "Delete" }).click();
      await frame.waitForSelector(`[aria-label="Actions for ${renamed}"]`, { state: "detached", timeout: 60000 });
      check((await readStored(renamed)) === undefined, "code wiki: deleted the page");
    } catch (error) {
      check(false, `code wiki round-trip failed: ${error.message}`);
      await page.screenshot({ path: path.join(ARTIFACTS_DIR, "24-code-wiki-error.png") });
    } finally {
      // The upload went to the code wiki's repository, not the project wiki's.
      await deleteAttachments(authenticatedRequestContext, uploadedAttachments.splice(codeWikiUploads), codeWikiName);
    }
  }
} catch (error) {
  check(false, `unexpected error: ${error.message}`);
} finally {
  const errorNoise = consoleErrors.filter(
    (e) => !/MeProxy|savedusers-proxy|net::ERR_ABORTED 404/.test(e)
  );
  console.log("\n--- iframe/page console errors ---");
  console.log(errorNoise.length ? errorNoise.slice(0, 20).join("\n") : "(none)");
  const relevantFailures = failedResponses.filter((r) => /attachments|\/Items|_apis\/git|_apis\/wiki/.test(r));
  console.log("\n--- failed responses (attachments/wiki/git) ---");
  console.log(relevantFailures.length ? relevantFailures.slice(0, 20).join("\n") : "(none)");
  console.log("\n--- attachments PUT response ---");
  console.log(attachmentResp ? JSON.stringify(attachmentResp) : "(no attachments PUT seen)");
  await deleteAttachments(authenticatedRequestContext, uploadedAttachments);
  await context.close();

  // The speed budget for the first readable page (AB#1983). Last, in a browser
  // of its own: it needs the extension frame in-process to throttle it, and it
  // must not slow the checks above. PW_SPEED=0 skips it.
  if (process.env.PW_SPEED === "0") {
    console.log("\nspeed budget skipped (PW_SPEED=0)");
  } else {
    console.log("\n--- speed budget (first readable text, throttled) ---");
    await runSpeedBudget({ check }).catch((error) => check(false, `speed budget could not run: ${error.message}`));
  }

  fs.writeFileSync(
    path.join(ARTIFACTS_DIR, "summary.json"),
    JSON.stringify({ failures, consoleErrors: errorNoise }, null, 2)
  );
  console.log(`\n${failures.length === 0 ? "ALL CHECKS PASSED" : `${failures.length} CHECK(S) FAILED`}`);
  process.exitCode = failures.length === 0 ? 0 : 1;
}
