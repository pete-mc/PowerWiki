// End-to-end UI tests for the Azure DevOps side of PowerWiki.
//
//   npm run test:e2e
//
// What this is, and why it is not `tools/pw/`:
//
// `tools/pw/verify.mjs` drives a *published* build inside real Azure DevOps. It
// is the right tool for REST-contract drift and host-service behaviour, but it
// needs an interactive sign-in (`npm run pw:auth`), it cannot run unattended in
// CI, and it tests the last release rather than the working tree. So the branch
// of the product that actually changes most — the shell, the tree, rendering,
// the editors, search, export — had no end-to-end coverage at all.
//
// This drives the real application in a real browser against the local sandbox
// (`src/sandbox/`), which mounts the same `App` the hub mounts, behind the same
// `WikiHost` interface, with an in-memory wiki instead of REST. Everything above
// the host boundary is therefore the production code path. What it deliberately
// cannot catch is anything *below* that boundary — REST contracts, permissions,
// the extension SDK handshake — which is what the layered testing in AGENTS.md
// says to use the canary for.
//
// Assertions are on rendered DOM, never on internal state: the point is to fail
// when a user would see something wrong.

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { chromium } from "playwright-core";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const ARTIFACTS = path.join(REPO_ROOT, "tools", "e2e", "artifacts");
const PORT = Number(process.env.PW_E2E_PORT ?? 3123);
const BASE = `http://127.0.0.1:${PORT}`;
const HEADLESS = process.env.PW_E2E_HEADED !== "1";
const CHANNEL = process.env.PW_E2E_CHANNEL;

const results = [];
let failures = 0;

async function test(name, body) {
  try {
    await body();
    results.push(`  PASS  ${name}`);
  } catch (error) {
    failures += 1;
    results.push(`  FAIL  ${name}\n        ${error.message.split("\n")[0]}`);
  }
}

async function main() {
  if (!fs.existsSync(path.join(REPO_ROOT, "dist", "sandbox.js"))) {
    throw new Error(
      "dist/sandbox.js is missing. The sandbox bundle is only built in development mode — " +
        "run `npm run build:dev` first (test:e2e does this for you)."
    );
  }

  fs.mkdirSync(ARTIFACTS, { recursive: true });
  const server = await startServer();

  // The server is a child process holding the event loop open, so anything that
  // throws between here and the `finally` below would leave the run *hanging*
  // rather than failing - which is what a missing browser build did: an
  // immediate launch error, a process that never exited, and no output at all
  // because it is piped. Kill the server on the way out.
  let browser;
  try {
    browser = await launchBrowser();
  } catch (error) {
    server.kill();
    throw error;
  }
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const page = await context.newPage();

  const consoleErrors = [];
  page.on("console", (message) => {
    if (message.type() === "error") {
      // A failed load's text has no URL; its location does (Edge asks for
      // /favicon.ico, which the sandbox server refuses).
      consoleErrors.push(`${message.text()} ${message.location().url ?? ""}`.trim());
    }
  });
  page.on("pageerror", (error) => consoleErrors.push(String(error)));

  try {
    // A deliberate latency so loading states exist to be caught; see the sandbox.
    await page.goto(`${BASE}/dist/sandbox.html?latency=40`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector(".powerwiki-shell", { timeout: 30_000 });

    await runSuite(page);
    await runResponsiveSuite(page);
    await runReadingSuite(page);
    await runDashboardSuite(context);
    await runPhoneNavigationSuite(page);
    await runReviewShareSuite(page);
    await runPhoneEditingSuite(context);

    // Reloads the sandbox, slowly. On the Azure DevOps hub the header (and the
    // drawer's button) is ready seconds before the first page; a drawer opened
    // in that gap closed itself when the page landed.
    await test("at 390px a Pages sheet opened while the first page loads stays open when it lands", async () => {
      await page.setViewportSize({ width: 390, height: 844 });
      try {
        await page.goto(`${BASE}/dist/sandbox.html?latency=600#/Guides`, { waitUntil: "domcontentloaded" });
        const toggle = page.locator(".powerwiki-bottom-bar .powerwiki-bar-pages");
        await toggle.waitFor({ timeout: 30_000 });
        await toggle.click();
        await page.waitForSelector(".powerwiki-nav.drawer.open", { timeout: 10_000 });
        assert(
          (await page.locator(".markdown-preview").count()) === 0,
          "the first page landed before the drawer opened; raise the latency so the check means something"
        );
        await page.waitForSelector(".markdown-preview", { timeout: 30_000 });
        await page.waitForTimeout(1_000);
        assert((await page.locator(".powerwiki-nav.drawer.open").count()) === 1, "the drawer closed when the first page landed");
        // A page chosen from it still puts it away.
        await openPage(page, "Release-process", "/Release-process");
        // Attached, not visible: a closed drawer is hidden once it has slid away.
        await page.waitForSelector(".powerwiki-nav.drawer:not(.open)", { state: "attached", timeout: 10_000 });
      } finally {
        await page.setViewportSize({ width: 1400, height: 900 });
      }
    });

    // Last, because it reloads the sandbox and its in-memory wiki with it. A
    // different query forces the reload: a hash-only change is same-document.
    await test("a link to a missing page shows Page not found, keeping the tree", async () => {
      await page.goto(`${BASE}/dist/sandbox.html?latency=41#/No%20such%20page`, { waitUntil: "domcontentloaded" });
      await page.waitForSelector(".powerwiki-page-not-found", { timeout: 30_000 });
      const message = await page.locator(".powerwiki-page-not-found").innerText();
      assert(message.includes("/No such page"), `the message does not name the page: ${message}`);
      assert((await page.locator(".wiki-page-tree-link").count()) > 0, "the page tree is gone");

      await page.locator(".powerwiki-page-not-found-home").click();
      await page.waitForSelector(".powerwiki-page-not-found", { state: "detached", timeout: 15_000 });
    });

    // AB#1983: a return visit starts from the wiki list and tree kept from the
    // last one (?cache=1 turns that on in the sandbox), and a cold deep link
    // still opens its page, with the tree expanded down to it, at a latency
    // high enough that requests made one after another would show.
    await test("a deep link opens its page cold and again from the kept tree", async () => {
      for (const latency of [400, 401]) {
        await page.goto(`${BASE}/dist/sandbox.html?latency=${latency}&cache=1#/Guides/Diagrams`, {
          waitUntil: "domcontentloaded",
        });
        await page.waitForFunction(
          () => document.querySelector(".powerwiki-header-title h1")?.textContent?.trim() === "Diagrams",
          undefined,
          { timeout: 30_000 }
        );
        await page.waitForSelector(".markdown-preview pre.mermaid-rendered svg", { timeout: 30_000 });
        assert(
          (await page.locator(".wiki-page-tree-link", { hasText: "Editing" }).count()) > 0,
          `the tree is not expanded down to the page (latency ${latency})`
        );
      }
      // The tree is written half a second after it settles.
      const keptTree = await page
        .waitForFunction(() => Object.keys(localStorage).some((key) => key.startsWith("powerwiki:navigation:") && key.includes(":tree:")), undefined, { timeout: 10_000 })
        .then(() => true, () => false);
      const kept = await page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith("powerwiki:navigation:")));
      assert(keptTree && kept.length >= 2, `the wiki list and tree were not kept: ${kept.join(", ")}`);
    });

    // AB#1983, as the hub times it: a link that kept only its ?route= (sign-in
    // drops the hash), a host navigation service that answers late (?hubNav=),
    // and a wiki list slower still (?wikisLatency=), so the kept list and tree
    // from the test above are on screen first. Canary 1.20.0.128 opened
    // something other than the route's page here; the route must win over
    // anything kept or guessed, and the hash must still be followed afterwards.
    await test("with the hub's timing, a ?route= link opens its page over the kept tree, and the hash still navigates", async () => {
      const hubTiming = "latency=150&cache=1&hubNav=1500&wikisLatency=2500";
      await page.goto(`${BASE}/dist/sandbox.html?${hubTiming}&route=/Guides/Diagrams`, { waitUntil: "domcontentloaded" });
      const titles = new Set();
      const deadline = Date.now() + 30_000;
      let title = "";
      while (Date.now() < deadline) {
        title = await page.evaluate(() => document.querySelector(".powerwiki-header-title h1")?.textContent?.trim() ?? "");
        titles.add(title);
        if (title === "Diagrams") break;
        await page.waitForTimeout(50);
      }
      assert(title === "Diagrams", `the route's page did not open (titles seen: ${[...titles].join(" | ")})`);
      assert(!titles.has("Home"), `the kept home page showed before the route's (titles seen: ${[...titles].join(" | ")})`);
      // Past the slow wiki list and a few hash polls.
      await page.waitForTimeout(3_000);
      const after = await page.evaluate(() => ({
        title: document.querySelector(".powerwiki-header-title h1")?.textContent?.trim() ?? "",
        notFound: Boolean(document.querySelector(".powerwiki-page-not-found")),
        route: new URLSearchParams(location.search).get("route"),
        hash: decodeURIComponent(location.hash),
      }));
      assert(after.title === "Diagrams" && !after.notFound, `the page did not stay: ${JSON.stringify(after)}`);
      assert(after.route === "/Guides/Diagrams", `?route= no longer names the page: ${JSON.stringify(after)}`);
      assert(after.hash === "#/Guides/Diagrams", `the hash was not brought into line: ${JSON.stringify(after)}`);

      await page.evaluate(() => {
        window.location.hash = "#/Release-process";
      });
      await page.waitForFunction(
        () => document.querySelector(".powerwiki-header-title h1")?.textContent?.trim() === "Release-process",
        undefined,
        { timeout: 15_000 }
      );
      await page.waitForFunction(() => new URLSearchParams(location.search).get("route") === "/Release-process", undefined, {
        timeout: 5_000,
      });

      // A missing page by ?route= alone: Page not found, the tree kept.
      await page.goto(`${BASE}/dist/sandbox.html?${hubTiming}&route=/No%2520such%2520page`, { waitUntil: "domcontentloaded" });
      await page.waitForSelector(".powerwiki-page-not-found", { timeout: 30_000 });
      const message = await page.locator(".powerwiki-page-not-found").innerText();
      assert(message.includes("/No such page"), `the message does not name the page: ${message}`);
      await page.waitForTimeout(3_000);
      assert((await page.locator(".powerwiki-page-not-found").count()) === 1, "Page not found was replaced");
      assert((await page.locator(".wiki-page-tree-link").count()) > 0, "the page tree is gone");
    });

    // Mermaid 13 sizes each node from its own font metrics rather than by
    // measuring the label in the page, so a browser font wider than Mermaid
    // assumed would overflow its box. Mermaid 12 cut labels off at a fractional
    // device scale (90% zoom, some display scaling); keep checking there. A
    // real device scale is a browser launch flag, so this needs its own browser.
    await test("Mermaid labels fit their shapes at 90% scale", () => checkMermaidLabelsAtScale(0.9));

    await test("no uncaught errors were logged while doing all that", () => {
      // Filter the noise a local static server produces (favicon, source maps)
      // from anything the application itself threw.
      const real = consoleErrors.filter(
        (text) => !/favicon|sourcemap|source map|net::ERR_/i.test(text)
      );
      assert(real.length === 0, `console errors: ${real.slice(0, 3).join(" | ")}`);
    });

    await page.screenshot({ path: path.join(ARTIFACTS, "final.png"), fullPage: false });
  } finally {
    await context.close();
    await browser.close();
    server.kill();
  }

  console.log("\nPowerWiki e2e (Azure DevOps UI, via the sandbox)\n");
  console.log(results.join("\n"));
  console.log(`\n${results.length - failures} passing, ${failures} failing\n`);
  if (failures > 0) {
    process.exitCode = 1;
  }
}

async function runSuite(page) {
  await test("the shell renders with a page tree and a page", async () => {
    await page.waitForSelector(".powerwiki-nav-tree", { timeout: 15_000 });
    await page.waitForSelector(".markdown-preview", { timeout: 15_000 });
    const pages = await page.locator(".wiki-page-tree-link").count();
    assert(pages > 0, "the tree rendered no pages");
  });

  await test("expanding a parent and clicking a child renders that page", async () => {
    // Expanding is the chevron, not the page link: clicking the link navigates
    // to the parent, which is a different thing a user does.
    await expandTree(page, "Guides");
    await openPage(page, "Diagrams", "/Guides/Diagrams");

    const heading = await page.locator(".markdown-preview h1").first().innerText();
    assert(/Diagrams/i.test(heading), `unexpected heading: ${heading}`);
  });

  // GitHub #29: a link to a page whose title contains a hyphen surrounded by
  // spaces. Azure DevOps stores that title as `List-%2D-Firewall-rules`, and
  // resolving the link used to destroy the `%2D` escape and 404.
  await test("follows a link to a page whose title contains a hyphen (GitHub #29)", async () => {
    await openPage(page, "Guides", "/Guides");

    await page.locator(".markdown-preview a", { hasText: "List - Firewall rules" }).first().click();

    await page.waitForFunction(
      () =>
        document.querySelector(".powerwiki-content")?.getAttribute("data-powerwiki-page-path") ===
        "/Guides/List - Firewall rules",
      undefined,
      { timeout: 20_000 }
    );

    const heading = await page.locator(".markdown-preview h1").first().innerText();
    assert(/List - Firewall rules/.test(heading), `unexpected heading: ${heading}`);
  });

  await test("Mermaid diagrams render as SVG, not as a code block", async () => {
    await expandTree(page, "Guides");
    await openPage(page, "Diagrams", "/Guides/Diagrams");
    await page.waitForSelector(".markdown-preview svg", { timeout: 60_000 });
    const svgCount = await page.locator(".markdown-preview svg").count();
    assert(svgCount >= 2, `expected both diagrams to render, found ${svgCount} svg`);
  });

  await test("emoji shortcodes render as characters, not as the text that was typed", async () => {
    await openPage(page, "Markdown-reference", "/Guides/Markdown-reference");
    const preview = await page.locator(".markdown-preview").innerText();

    assert(preview.includes("\u{1F7E2}"), "the :green_circle: shortcode did not render");
    assert(!preview.includes(":green_circle:"), `the shortcode was left as text: ${preview}`);
    // A pasted character survives the round trip through the renderer.
    assert(preview.includes("\u{1F680}"), "a pasted emoji character was lost");
    // ASCII emoticons stay as typed - see emojiPlugin.ts.
    assert(preview.includes(":)"), "an ASCII emoticon was converted");
  });

  await test("a task list item can be ticked in the page view, and the tick is saved", async () => {
    await openPage(page, "Markdown-reference", "/Guides/Markdown-reference");
    const item = () =>
      page.locator(".markdown-preview li.task-list-item", { hasText: "Ship the canary pipeline" }).locator("input");
    await item().waitFor({ timeout: 20_000 });
    assert(!(await item().isDisabled()), "the checkbox is read-only in the page view");
    assert(!(await item().isChecked()), "the fixture's open item already shows as ticked");

    await item().click();
    // Saved means re-rendered from the stored Markdown, so the box is checked
    // and clickable again rather than left checked by the click alone.
    await page.waitForFunction(
      () => {
        const box = [...document.querySelectorAll(".markdown-preview li.task-list-item")]
          .find((li) => (li.textContent ?? "").includes("Ship the canary pipeline"))
          ?.querySelector("input");
        return Boolean(box && box.checked && !box.disabled);
      },
      undefined,
      { timeout: 20_000 }
    );

    await openPage(page, "Diagrams", "/Guides/Diagrams");
    await openPage(page, "Markdown-reference", "/Guides/Markdown-reference");
    await item().waitFor({ timeout: 20_000 });
    assert(await item().isChecked(), "the tick was not there after navigating away and back");

    // The editor's own preview must not save behind the author's back.
    await clickMenuItem(page, "Edit page");
    await page.waitForSelector(".wiki-editor-shell", { timeout: 60_000 });
    try {
      await page.selectOption(".wiki-editor-mode-select", "splitCode");
      const editorBoxes = page.locator(".wiki-editor-split-pane-preview input.task-list-item-checkbox");
      await editorBoxes.first().waitFor({ timeout: 20_000 });
      const enabledInEditor = await editorBoxes.evaluateAll((boxes) => boxes.filter((box) => !box.disabled).length);
      assert(enabledInEditor === 0, `${enabledInEditor} checkbox(es) were clickable in the editor's preview`);
    } finally {
      // Leave the editor either way, so a failure here cannot cascade.
      await page.locator(".wiki-editor-toolbar-actions button", { hasText: "Cancel" }).click();
      await page.waitForSelector(".wiki-editor-shell", { state: "detached", timeout: 15_000 });
    }

    // Leave the fixture as it was for the tests that follow.
    await item().click();
    await page.waitForFunction(
      () => {
        const box = [...document.querySelectorAll(".markdown-preview li.task-list-item")]
          .find((li) => (li.textContent ?? "").includes("Ship the canary pipeline"))
          ?.querySelector("input");
        return Boolean(box && !box.checked && !box.disabled);
      },
      undefined,
      { timeout: 20_000 }
    );
  });

  // GitHub feedback: the two split panes scrolled independently, so the preview
  // showed something unrelated to the line being edited.
  await test("the split view's preview follows the editor as it scrolls", async () => {
    await openPage(page, "Markdown-reference", "/Guides/Markdown-reference");
    await clickMenuItem(page, "Edit page");
    await page.waitForSelector(".wiki-editor-shell", { timeout: 60_000 });
    await page.locator(".wiki-editor-mode-select").selectOption("splitCode");
    await page.waitForSelector(".wiki-editor-split-shell", { timeout: 60_000 });

    const previewTop = () =>
      page.locator(".wiki-editor-split-pane-preview").evaluate((pane) => pane.scrollTop);
    assert((await previewTop()) === 0, "the preview did not start at the top");

    // Scroll the editor the way a person does, rather than setting scrollTop:
    // the sync hangs off Monaco's own scroll event.
    await page.locator(".wiki-editor-split-pane-code .monaco-editor").first().click();
    await page.keyboard.press("Control+End");

    await page.waitForFunction(
      () => (document.querySelector(".wiki-editor-split-pane-preview")?.scrollTop ?? 0) > 0,
      undefined,
      { timeout: 20_000 }
    );
    assert((await previewTop()) > 0, "the preview stayed at the top while the editor moved");

    await page.locator(".wiki-editor-toolbar-actions button", { hasText: "Cancel" }).click();
    await page.waitForSelector(".wiki-editor-shell", { state: "detached", timeout: 15_000 });
  });

  // AB#1948: a bare link to an allowlisted service on its own line becomes a
  // frame on the official embed URL; anything else stays a link. DOM only: the
  // embed hosts are blocked so the run stays hermetic.
  await test("a bare YouTube link embeds as a nocookie frame; other links stay links", async () => {
    const embedHosts = /^https:\/\/(www\.youtube-nocookie\.com|www\.loom\.com|embed\.figma\.com|app\.powerbi\.com)\//;
    await page.route(embedHosts, (route) => route.abort());
    try {
      await expandTree(page, "Guides");
      await openPage(page, "Embeds", "/Guides/Embeds");
      const frame = page.locator(".markdown-preview figure.powerwiki-embed iframe");
      await frame.first().waitFor({ state: "attached", timeout: 20_000 });
      assert((await frame.count()) === 1, `expected exactly one embed frame, found ${await frame.count()}`);

      const src = await frame.getAttribute("src");
      assert(src === "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ", `unexpected frame src: ${src}`);
      const sandbox = (await frame.getAttribute("sandbox")) ?? "";
      assert(sandbox.includes("allow-scripts") && !sandbox.includes("allow-top-navigation"), `unexpected sandbox: ${sandbox}`);

      const open = page.locator(".markdown-preview figure.powerwiki-embed figcaption a");
      assert((await open.getAttribute("href")) === "https://www.youtube.com/watch?v=dQw4w9WgXcQ", "the Open original link is wrong");

      const plain = page.locator('.markdown-preview a[href="https://example.com/watch?v=dQw4w9WgXcQ"]');
      assert((await plain.count()) === 1, "a non-allowlisted link did not stay a link");
      const titled = page.locator('.markdown-preview a[href="https://youtu.be/dQw4w9WgXcQ"]', { hasText: "the same video" });
      assert((await titled.count()) === 1, "a link with its own text did not stay a link");
    } finally {
      await page.unroute(embedHosts);
    }
  });

  // AB#1947: rich content pasted into the Markdown editor arrives as clean
  // Markdown. The paste is synthetic (the clipboard itself is out of reach),
  // and the edit is discarded rather than saved.
  await test("pasting Word HTML into the Markdown editor inserts clean Markdown", async () => {
    await openPage(page, "Markdown-reference", "/Guides/Markdown-reference");
    await clickMenuItem(page, "Edit page");
    await page.waitForSelector(".wiki-editor-shell", { timeout: 60_000 });
    try {
      await page.locator(".wiki-editor-mode-select").selectOption("code");
      const editor = page.locator(".wiki-editor-shell .monaco-editor").first();
      await editor.waitFor({ timeout: 60_000 });
      await editor.click();
      await page.keyboard.press("Control+End");
      await page.keyboard.press("Enter");
      await page.evaluate(() => {
        const data = new DataTransfer();
        data.setData(
          "text/html",
          "<html><body><!--StartFragment--><p class=MsoNormal><span style='color:#1F3864'>Pasted <b>from Word</b><o:p></o:p></span></p>" +
            "<p class=MsoListParagraph style='mso-list:l0 level1 lfo1'><![if !supportLists]><span style='mso-list:Ignore'>\u00b7<span>&nbsp;&nbsp;</span></span><![endif]>First pasted item<o:p></o:p></p>" +
            "<!--EndFragment--></body></html>"
        );
        data.setData("text/plain", "Pasted from Word\n\u00b7 First pasted item");
        document.activeElement?.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
      });
      await page.waitForFunction(
        () => (document.querySelector(".wiki-editor-shell .view-lines")?.textContent ?? "").replace(/\u00a0/g, " ").includes("- First pasted item"),
        undefined,
        { timeout: 20_000 }
      );
      const text = (await page.locator(".wiki-editor-shell .view-lines").first().innerText()).replace(/\u00a0/g, " ");
      assert(text.includes("Pasted **from Word**"), `the bold was not converted: ${text}`);
      assert(!/mso|o:p|\u00b7/.test(text), `Word markup leaked into the page: ${text}`);
    } finally {
      page.once("dialog", (dialog) => void dialog.accept());
      await page.locator(".wiki-editor-toolbar-actions button", { hasText: "Cancel" }).click();
      await page.waitForSelector(".wiki-editor-shell", { state: "detached", timeout: 15_000 });
    }
  });

  await test("the tree filter narrows the page list", async () => {
    const filter = page.locator(".powerwiki-nav-search-input");
    await filter.fill("diagram");

    // The filter can only match pages the app knows about, and the whole page
    // list arrives on a background prefetch a moment after load — so this waits
    // for the match rather than assuming the list is complete.
    // A nested match keeps its parent visible for context, so the assertion is
    // that the non-matching branches are gone — not that every row matches.
    await page.waitForFunction(
      () => {
        const links = [...document.querySelectorAll(".wiki-page-tree-link")];
        return (
          links.some((link) => /Diagrams/i.test(link.textContent ?? "")) &&
          !links.some((link) => /Release/i.test(link.textContent ?? ""))
        );
      },
      undefined,
      { timeout: 20_000 }
    );

    const shown = await page.locator(".wiki-page-tree-link").allInnerTexts();
    assert(shown.some((text) => /Diagrams/i.test(text)), `filter hid the match: ${shown.join(", ")}`);
    // The matched run is marked up so the reason for the match is visible.
    assert(
      (await page.locator(".wiki-page-tree-match").count()) > 0,
      "the matched text was not highlighted"
    );
    await filter.fill("");
  });

  await test("full-text search returns hits with highlighted snippets", async () => {
    await page.locator(".powerwiki-header-search-input").fill("mermaid");
    await page.waitForSelector(".powerwiki-content mark, .powerwiki-search-result", {
      timeout: 20_000
    });
    const body = await page.locator(".powerwiki-content").innerText();
    assert(/mermaid/i.test(body), "the results did not mention the term");
    await page.locator(".powerwiki-header-search-clear").click();
    await page.waitForSelector(".markdown-preview", { timeout: 15_000 });
  });

  // Diagramming needs room: Maximize takes the draw.io dialog edge to edge.
  // (The sandbox has no host chrome to hide; that half is pw:verify's.)
  await test("the draw.io editor dialog maximizes to fill the window, and restores", async () => {
    // The editor itself is diagrams.net's, and nothing here needs it to load.
    await page.route("https://embed.diagrams.net/**", (route) => route.abort());
    await openPage(page, "Markdown-reference", "/Guides/Markdown-reference");
    await clickMenuItem(page, "Edit page");
    await page.waitForSelector(".wiki-editor-shell", { timeout: 60_000 });
    try {
      await page.locator(".wiki-editor-mode-select").selectOption("splitCode");
      await page.locator('.wiki-format-toolbar button[title*="draw.io"]').click();
      await page.waitForSelector(".powerwiki-drawio-maximize", { timeout: 15_000 });

      const dialog = page.locator(".powerwiki-drawio-dialog");
      const viewport = page.viewportSize();
      const normal = await dialog.boundingBox();
      assert(normal.width < viewport.width - 8, `the dialog started full width (${normal.width}px)`);

      await page.locator(".powerwiki-drawio-maximize").click();
      const maximized = await dialog.boundingBox();
      await page.screenshot({ path: path.join(ARTIFACTS, "drawio-maximized.png") });
      assert(
        maximized.width === viewport.width && maximized.height === viewport.height,
        `the maximized dialog is ${maximized.width}x${maximized.height}, not the whole ${viewport.width}x${viewport.height} window`
      );

      await page.keyboard.press("Escape");
      const restored = await dialog.boundingBox();
      assert(restored.width === normal.width, "Escape did not restore the dialog");
    } finally {
      // Leave the shell as the next test expects it, even after a failure.
      for (let i = 0; i < 3 && (await page.$(".powerwiki-drawio-dialog")); i += 1) {
        await page.keyboard.press("Escape");
      }
      await page.locator(".wiki-editor-toolbar-actions button", { hasText: "Cancel" }).click();
      await page.waitForSelector(".wiki-editor-shell", { state: "detached", timeout: 15_000 });
      await page.unroute("https://embed.diagrams.net/**");
    }
  });

  await test("a page can be edited and saved, and the preview shows the change", async () => {
    await expandTree(page, "Guides");
    await openPage(page, "Diagrams", "/Guides/Diagrams");
    await clickMenuItem(page, "Edit page");
    await page.waitForSelector(".wiki-editor-shell", { timeout: 60_000 });

    // Through Monaco, the way a person edits, rather than by setting state.
    await page.locator(".wiki-editor-shell .monaco-editor").first().click();
    await page.keyboard.press("Control+End");
    await page.keyboard.type("\n\n## Added by the e2e run\n\n::: query-table e2e-query :::\n");

    await page.locator(".wiki-editor-toolbar-actions button", { hasText: "Save" }).click();
    await page.waitForSelector(".wiki-editor-shell", { state: "detached", timeout: 30_000 });
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll(".markdown-preview h2")].some((heading) =>
          (heading.textContent ?? "").includes("Added by the e2e run")
        ),
      undefined,
      { timeout: 20_000 }
    );
  });

  await test("the saved change is still there after navigating away and back", async () => {
    await expandTree(page, "Guides");
    await openPage(page, "Editing", "/Guides/Editing");
    await openPage(page, "Diagrams", "/Guides/Diagrams");
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll(".markdown-preview h2")].some((heading) =>
          (heading.textContent ?? "").includes("Added by the e2e run")
        ),
      undefined,
      { timeout: 20_000 }
    );
  });

  await test("saving converts a one-line query table to the form the built-in wiki reads", async () => {
    const saved = await page.evaluate((path) => window.powerWikiSandbox.pageContent(path), "/Guides/Diagrams");
    assert(
      /^:::query-table e2e-query\r?\n:::$/m.test(saved) && !saved.includes("::: query-table e2e-query :::"),
      `the saved page holds ${JSON.stringify(saved.slice(-80))}`
    );
  });

  // AB#1953: someone else saves the page while it is being edited (in the hub,
  // the built-in wiki). The save is refused, the two edits are merged, and the
  // result is shown for review before anything is written.
  await test("a save that collides with someone else's merges both changes after review", async () => {
    const pagePath = "/Guides/Editing";
    await expandTree(page, "Guides");
    await openPage(page, "Editing", pagePath);
    await clickMenuItem(page, "Edit page");
    await page.waitForSelector(".wiki-editor-shell .monaco-editor", { timeout: 60_000 });

    try {
      // Our change, at the top. Set on the editor's model rather than typed:
      // typing into Monaco was flaky in CI.
      const original = await page.evaluate((path) => window.powerWikiSandbox.pageContent(path), pagePath);
      await setEditorText(page, original.trim().split(/\r?\n/)[0], { prefix: "Mine: edited in PowerWiki by the e2e run.\n\n" });

      // Their change, at the bottom, saved while the editor is open.
      await page.evaluate(async (path) => {
        const sandbox = window.powerWikiSandbox;
        const current = await sandbox.pageContent(path);
        await sandbox.saveAsSomeoneElse(path, `${current}\nTheirs: saved elsewhere by the e2e run.\n`);
      }, pagePath);

      await page.locator(".wiki-editor-toolbar-actions button", { hasText: "Save" }).click();
      const review = page.locator(".wiki-merge-review-dialog");
      await review.waitFor({ timeout: 20_000 });
      // The diff is a real Monaco diff editor, not an empty frame.
      await review.locator(".monaco-diff-editor").first().waitFor({ timeout: 30_000 });
      await review.locator("button", { hasText: "Save merged" }).click();
      await page.waitForSelector(".wiki-editor-shell", { state: "detached", timeout: 30_000 });
    } finally {
      if (await page.locator(".wiki-editor-shell").count()) {
        page.once("dialog", (dialog) => void dialog.accept());
        await page.locator(".wiki-editor-toolbar-actions button", { hasText: "Cancel" }).click();
      }
    }

    await page.waitForFunction(
      () => {
        const text = document.querySelector(".markdown-preview")?.textContent ?? "";
        return text.includes("Mine: edited in PowerWiki") && text.includes("Theirs: saved elsewhere");
      },
      undefined,
      { timeout: 20_000 }
    );
    const stored = await page.evaluate((path) => window.powerWikiSandbox.pageContent(path), pagePath);
    assert(
      stored.startsWith("Mine: edited in PowerWiki by the e2e run.") && stored.includes("Theirs: saved elsewhere by the e2e run."),
      `the stored page does not hold both changes: ${JSON.stringify(stored.slice(0, 120))}`
    );
  });

  await test("a comment on selected text is highlighted, threaded, replied to and resolved", async () => {
    const phrase = "renaming and moving a subtree";
    await openPage(page, "Guides", "/Guides");
    await selectInPreview(page, phrase);

    await page.locator(".powerwiki-anchored-offer").click({ timeout: 10_000 });
    await page.locator(".powerwiki-anchored-compose textarea").fill("Does this cover drag and drop?");
    await page.locator(".powerwiki-anchored-compose .powerwiki-comments-submit").click();

    const thread = page.locator(".powerwiki-comments .powerwiki-comment-thread", { hasText: "drag and drop" });
    await thread.waitFor({ timeout: 15_000 });
    const quote = await thread.locator(".powerwiki-comment-quote").innerText();
    assert(quote === phrase, `the thread quotes "${quote}"`);
    const body = await thread.locator(".powerwiki-comment-text").first().innerText();
    assert(!body.includes("pw-anchor") && !body.includes(phrase), `the anchor or quote leaked into the body: ${body}`);

    await page.waitForFunction(() => (CSS.highlights?.get("pw-comment")?.size ?? 0) === 1, undefined, { timeout: 10_000 });
    const highlighted = await page.evaluate(() => [...CSS.highlights.get("pw-comment")][0].toString());
    assert(highlighted === phrase, `the highlight covers "${highlighted}"`);

    // Clicking the passage opens its thread.
    await page.locator(".powerwiki-comments .powerwiki-sidecar-close").click();
    const box = await page.evaluate(() => {
      const rect = [...CSS.highlights.get("pw-comment")][0].getClientRects()[0];
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    });
    await page.mouse.click(box.x, box.y);
    await page.locator(".powerwiki-comment-thread-active", { hasText: "drag and drop" }).waitFor({ timeout: 10_000 });

    await thread.getByRole("button", { name: "Reply" }).click();
    await thread.locator(".powerwiki-comment-reply-compose textarea").fill("Yes, it does.");
    await thread.locator(".powerwiki-comment-reply-compose .powerwiki-comments-submit").click();
    await thread.locator(".powerwiki-comment-reply", { hasText: "Yes, it does." }).waitFor({ timeout: 10_000 });

    await thread.getByRole("button", { name: "Resolve" }).click();
    await page
      .locator(".powerwiki-comment-group-resolved .powerwiki-comment-thread", { hasText: "drag and drop" })
      .waitFor({ state: "attached", timeout: 10_000 });
    await page.waitForFunction(() => (CSS.highlights?.get("pw-comment")?.size ?? 0) === 0, undefined, { timeout: 10_000 });
  });

  // AB#1952: a reader suggests a change from a text selection; it is posted as
  // a comment with a diff, the page untouched. Applying it merges it with a
  // change saved since, shows the result for review, saves, then answers and
  // resolves the thread.
  await test("a suggested edit is posted as a comment, then applied, reviewed, saved and resolved", async () => {
    const pagePath = "/Guides";
    await openPage(page, "Guides", pagePath);
    const before = await page.evaluate((path) => window.powerWikiSandbox.pageContent(path), pagePath);
    await selectInPreview(page, "renaming and moving a subtree");

    await page.locator(".powerwiki-anchored-suggest").click({ timeout: 10_000 });
    await page.waitForSelector(".wiki-editor-suggestion-banner", { timeout: 30_000 });
    await page.waitForSelector(".wiki-editor-shell .monaco-editor", { timeout: 60_000 });
    try {
      await setEditorText(page, "renaming and moving a subtree", { prefix: "Suggested: a line proposed by the e2e run.\n\n" });
      await page.locator('.wiki-editor-suggestion-banner input[aria-label="Summary of the suggestion"]').fill("Add an intro line");
      await page.locator(".wiki-editor-toolbar-actions button", { hasText: "Submit suggestion" }).click();
      await page.waitForSelector(".wiki-editor-shell", { state: "detached", timeout: 30_000 });
    } finally {
      if (await page.locator(".wiki-editor-shell").count()) {
        page.once("dialog", (dialog) => void dialog.accept());
        await page.locator(".wiki-editor-toolbar-actions button", { hasText: "Cancel" }).click();
      }
    }

    const stored = await page.evaluate((path) => window.powerWikiSandbox.pageContent(path), pagePath);
    assert(stored === before, "submitting a suggestion changed the page");

    const thread = page.locator(".powerwiki-comments .powerwiki-comment-thread", { hasText: "Add an intro line" });
    const card = thread.locator(".powerwiki-suggestion-card");
    await card.waitFor({ timeout: 15_000 });
    await card.locator(".powerwiki-compact-diff ins").first().waitFor({ timeout: 15_000 });

    // Someone saves another change before it is applied: a real three-way merge.
    await page.evaluate(async (path) => {
      const sandbox = window.powerWikiSandbox;
      const current = await sandbox.pageContent(path);
      await sandbox.saveAsSomeoneElse(path, `${current}\nTheirs: saved before the suggestion was applied.\n`);
    }, pagePath);

    await card.locator("button", { hasText: "Apply" }).click();
    const review = page.locator(".wiki-merge-review-dialog");
    await review.waitFor({ timeout: 20_000 });
    assert((await review.innerText()).includes("Apply suggestion"), "the review is not titled for a suggestion");
    await review.locator(".monaco-diff-editor").first().waitFor({ timeout: 30_000 });
    await review.locator("button", { hasText: "Save page" }).click();
    await page.waitForSelector(".wiki-editor-shell", { state: "detached", timeout: 30_000 });

    const saved = await page.evaluate((path) => window.powerWikiSandbox.pageContent(path), pagePath);
    assert(
      saved.startsWith("Suggested: a line proposed by the e2e run.") &&
        saved.includes("Theirs: saved before the suggestion was applied."),
      `the saved page does not hold both changes: ${JSON.stringify(saved.slice(0, 120))}`
    );

    if (!(await page.locator(".powerwiki-comments").count())) {
      await page.locator('[aria-label="Show comments"]').first().click();
    }
    const resolved = page.locator(".powerwiki-comment-group-resolved .powerwiki-comment-thread", { hasText: "Add an intro line" });
    await resolved.waitFor({ state: "attached", timeout: 15_000 });
    // Inside the collapsed Resolved group, so read text content, not rendered text.
    const replies = await resolved.locator(".powerwiki-comment-reply").allTextContents();
    assert(replies.some((reply) => reply.includes("Applied")), `no "Applied" reply: ${replies.join(" | ")}`);
  });

  // Azure DevOps lets only a comment's creator resolve it (VS403664), and the
  // sandbox enforces the same rule. Someone else's thread offers no Resolve;
  // dismissing their suggestion answers it and shows it settled, unresolved.
  await test("someone else's threads offer no Resolve, and their suggestion settles on Dismiss", async () => {
    const pagePath = "/Release-process";
    const suggestion = [
      "**Suggested edit:** From someone else",
      "",
      "```diff",
      "@@ -1,1 +1,1 @@",
      "-# Release process",
      "+# Release process, revised",
      "```",
      "",
      '[pw-suggestion]: # "eyJ2IjoxfQ"',
    ].join("\n");
    await page.evaluate(
      async ({ path, text }) => {
        await window.powerWikiSandbox.commentAsSomeoneElse(path, "A page comment from someone else");
        await window.powerWikiSandbox.commentAsSomeoneElse(path, text);
      },
      { path: pagePath, text: suggestion }
    );
    await openPage(page, "Home", "/Home");
    await openPage(page, "Release-process", pagePath);
    if (!(await page.locator(".powerwiki-comments").count())) {
      await page.locator('[aria-label="Show comments"]').first().click();
    }

    const theirs = page.locator(".powerwiki-comments .powerwiki-comment-thread", { hasText: "A page comment from someone else" });
    await theirs.waitFor({ timeout: 15_000 });
    assert((await theirs.locator("button", { hasText: "Resolve" }).count()) === 0, "Resolve is offered on someone else's thread");

    const card = page.locator(".powerwiki-comments .powerwiki-comment-thread", { hasText: "From someone else" }).locator(".powerwiki-suggestion-card");
    await card.waitFor({ timeout: 15_000 });
    page.once("dialog", (dialog) => void dialog.accept(""));
    await card.locator("button", { hasText: "Dismiss" }).click();
    const settled = page.locator(".powerwiki-comment-group-resolved .powerwiki-suggestion-card-outcome", { hasText: "Dismissed" });
    await settled.waitFor({ state: "attached", timeout: 15_000 });
    assert(
      (await page.locator(".powerwiki-comments [role='alert']").count()) === 0,
      `an error was shown: ${await page.locator(".powerwiki-comments [role='alert']").allInnerTexts()}`
    );
    await page.locator(".powerwiki-comments .powerwiki-sidecar-close").click();
  });

  await test("creating a page opens it ready to edit", async () => {
    page.once("dialog", (dialog) => void dialog.accept("E2E Scratch"));
    await page.locator(".powerwiki-new-page").click();
    await page.waitForFunction(
      () =>
        document.querySelector(".powerwiki-content")?.getAttribute("data-powerwiki-page-path") ===
        "/E2E Scratch",
      undefined,
      { timeout: 20_000 }
    );
    // A new page is empty, so it opens in the editor rather than showing a blank
    // preview and making the user find "Edit".
    await page.waitForSelector(".wiki-editor-shell", { timeout: 30_000 });

    await page.locator(".wiki-editor-toolbar-actions button", { hasText: "Cancel" }).click();
    await page.waitForSelector(".wiki-editor-shell", { state: "detached", timeout: 15_000 });
  });

  await test("the export dialog offers Word and PDF", async () => {
    await clickMenuItem(page, "Export");
    await page.waitForSelector(".wiki-export-dialog", { timeout: 15_000 });
    const text = await page.locator(".wiki-export-dialog").innerText();
    assert(/Word/i.test(text), "Word export was not offered");
    assert(/PDF/i.test(text), "PDF export was not offered");

    // Word styling can come from the customer's own template (AB#593). The file
    // picker appears only once "Template file" is chosen, so it does not clutter
    // the common case.
    assert(/PowerWiki styling/i.test(text), "the Word template choice was not offered");
    assert(
      (await page.locator('.wiki-export-template input[type="file"]').count()) === 0,
      "the template file picker showed before it was chosen"
    );
    await page.locator(".wiki-export-template label", { hasText: "Template file" }).locator("input").check();
    await page.waitForSelector('.wiki-export-template input[type="file"]', { timeout: 10_000 });

    await page.locator(".wiki-export-dialog .wiki-export-close").click();
    await page.waitForSelector(".wiki-export-dialog", { state: "detached", timeout: 10_000 });
  });

  await test("history opens for the current page", async () => {
    await clickMenuItem(page, "History");
    await page.waitForSelector(".wiki-history-dialog", { timeout: 20_000 });
    await page.locator(".wiki-history-dialog .wiki-export-close").click();
    await page.waitForSelector(".wiki-history-dialog", { state: "detached", timeout: 10_000 });
  });

  // The two entries added for the Azure DevOps host; VS Code turns them off.
  await test("the VS Code hand-off entries are offered", async () => {
    await openHeaderMenu(page);
    const labels = await page.locator('[role="menu"] [role="menuitem"]').allInnerTexts();
    assert(
      labels.some((label) => /Install the VS Code extension/i.test(label)),
      `no install entry; menu was: ${labels.join(", ")}`
    );
    assert(
      labels.some((label) => /Clone wiki in VS Code/i.test(label)),
      `no clone entry; menu was: ${labels.join(", ")}`
    );

    // 1.3.10 shipped this action pointing at the wiki's *web* URL
    // (`.../_wiki/wikis/<guid>`), which git cannot clone — it follows the
    // redirect to a sign-in page and dies with "unable to update url base from
    // redirection". Assert the handler actually hands over a Git URL.
    const cloneUrl = await page.evaluate(async () => {
      const opened = [];
      const original = window.open;
      window.open = (url) => {
        opened.push(String(url));
        return null;
      };
      const items = [...document.querySelectorAll('[role="menu"] [role="menuitem"]')];
      items.find((item) => /Clone wiki in VS Code/i.test(item.textContent ?? ""))?.click();
      await new Promise((resolve) => setTimeout(resolve, 200));
      window.open = original;
      return opened[0] ?? "";
    });

    assert(
      cloneUrl.startsWith("vscode://vscode.git/clone?url="),
      `clone action opened an unexpected URL: ${cloneUrl}`
    );
    const target = decodeURIComponent(cloneUrl.split("url=")[1] ?? "");
    assert(/\/_git\//.test(target), `clone URL is not a Git URL: ${target}`);
    assert(!/\/_wiki\//.test(target), `clone URL points at the wiki web UI: ${target}`);
    await closeHeaderMenu(page);
  });
}

/** Opens the Diagrams page at a forced device scale and checks every flowchart label fits its shape. */
async function checkMermaidLabelsAtScale(scale) {
  const scaled = await launchBrowser([`--force-device-scale-factor=${scale}`]);
  try {
    const page = await scaled.newPage({ viewport: { width: 1400, height: 900 } });
    await page.goto(`${BASE}/dist/sandbox.html?latency=40`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector(".powerwiki-shell", { timeout: 30_000 });
    await expandTree(page, "Guides");
    await openPage(page, "Diagrams", "/Guides/Diagrams");
    await page.waitForFunction(
      () => document.querySelectorAll(".markdown-preview pre.mermaid-rendered svg").length >= 3,
      undefined,
      { timeout: 60_000 }
    );

    const htmlLabels = await page.locator(".markdown-preview pre.mermaid-rendered foreignObject").count();
    assert(htmlLabels === 0, `${htmlLabels} Mermaid labels are HTML in a <foreignObject>, not SVG text`);

    const clipped = await page.evaluate(() =>
      [...document.querySelectorAll(".markdown-preview pre.mermaid-rendered svg.mermaid-flowchart")].flatMap((svg) =>
        [...svg.querySelectorAll("g.node, g.edgeLabel")].flatMap((group) => {
          const shape = group.querySelector(":scope > rect, :scope > polygon, :scope > path, :scope > circle");
          if (!shape) {
            return [];
          }
          const box = shape.getBBox();
          return [...group.querySelectorAll("text")].flatMap((text) => {
            const label = text.getBBox();
            // Allow a pixel for anti-aliasing and rounding.
            const over = Math.max(box.x - label.x, label.x + label.width - (box.x + box.width)) - 1;
            return over > 0 ? [`"${text.textContent}" overflows its shape by ${over.toFixed(1)}px`] : [];
          });
        })
      )
    );
    assert(clipped.length === 0, `labels cut off: ${clipped.join("; ")}`);
  } finally {
    await scaled.close();
  }
}

/**
 * Replaces the text of the Monaco model that holds `marker`. Typing into
 * Monaco was flaky (keystrokes landed before the cursor was placed, or were
 * cut short), so the model is set directly, as tools/pw/verify.mjs does.
 */
async function setEditorText(page, marker, { prefix = "", suffix = "" }) {
  await page.waitForFunction(
    (needle) => (window.monaco?.editor?.getModels() ?? []).some((model) => model.getValue().includes(needle)),
    marker,
    { timeout: 60_000 }
  );
  const expected = await page.evaluate(
    ({ needle, before, after }) => {
      const model = window.monaco.editor.getModels().find((candidate) => candidate.getValue().includes(needle));
      const next = `${before}${model.getValue()}${after}`;
      model.setValue(next);
      return next;
    },
    { needle: marker, before: prefix, after: suffix }
  );
  await page.waitForFunction(
    (value) => (window.monaco?.editor?.getModels() ?? []).some((model) => model.getValue() === value),
    expected,
    { timeout: 10_000 }
  );
}

/**
 * Selects the first occurrence of `text` in the page view and releases the
 * mouse there, which is what offers the "Comment" button.
 */
async function selectInPreview(page, text) {
  // Comments load after the page; until they have, nothing is offered.
  await page.waitForSelector('.powerwiki-anchored-layer[data-anchored-comments="on"]', { timeout: 15_000 });
  await page.evaluate((needle) => {
    const preview = document.querySelector(".powerwiki-anchored-layer .markdown-preview");
    const walker = document.createTreeWalker(preview, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.data.indexOf(needle);
      if (at >= 0) {
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + needle.length);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        node.parentElement.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
        return;
      }
    }
    throw new Error(`"${needle}" is not on the page`);
  }, text);
}

/**
 * AB#1977: the layout follows the app's own width. Wide docks the tree and the
 * comments drawer; medium overlays the drawer; narrow is one column with the
 * tree as a slide-in drawer, comments as a sheet, and no sideways scrolling.
 * Runs last but one, and puts the viewport back however it ends.
 */
async function runResponsiveSuite(page) {
  await test("a suggestion card shows a compact diff, and View full diff opens the full diff", async () => {
    await openPage(page, "Guides", "/Guides");
    await selectInPreview(page, "easy to exercise");
    await page.locator(".powerwiki-anchored-suggest").click({ timeout: 10_000 });
    await page.waitForSelector(".wiki-editor-shell .monaco-editor", { timeout: 60_000 });
    try {
      await setEditorText(page, "easy to exercise", { suffix: "\nA closing line proposed for the responsive check." });
      await page.locator('.wiki-editor-suggestion-banner input[aria-label="Summary of the suggestion"]').fill("Responsive card");
      await page.locator(".wiki-editor-toolbar-actions button", { hasText: "Submit suggestion" }).click();
      await page.waitForSelector(".wiki-editor-shell", { state: "detached", timeout: 30_000 });
    } finally {
      if (await page.locator(".wiki-editor-shell").count()) {
        page.once("dialog", (dialog) => void dialog.accept());
        await page.locator(".wiki-editor-toolbar-actions button", { hasText: "Cancel" }).click();
      }
    }

    const card = page.locator(".powerwiki-comments .powerwiki-comment-thread", { hasText: "Responsive card" }).locator(".powerwiki-suggestion-card");
    await card.waitFor({ timeout: 15_000 });
    await card.locator(".powerwiki-compact-diff ins").first().waitFor({ timeout: 10_000 });
    assert((await card.locator(".monaco-diff-editor").count()) === 0, "the card still holds a Monaco editor");
    const added = await card.locator(".powerwiki-compact-diff ins").allInnerTexts();
    assert(added.some((line) => line.includes("A closing line proposed")), `the added line is missing: ${added.join(" | ")}`);
    await card.screenshot({ path: path.join(ARTIFACTS, "suggestion-card.png") });

    await card.locator("button", { hasText: "View full diff" }).click();
    const dialog = page.locator(".powerwiki-suggestion-diff-dialog");
    await dialog.locator(".monaco-diff-editor").first().waitFor({ timeout: 30_000 });
    await page.screenshot({ path: path.join(ARTIFACTS, "suggestion-full-diff.png") });
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached", timeout: 10_000 });
    await page.locator(".powerwiki-comments .powerwiki-sidecar-close").click();
  });

  const viewports = [
    { width: 1366, height: 768, layout: "wide", maxHeader: 90 },
    { width: 1024, height: 768, layout: "medium", maxHeader: 90 },
    // The hub's iframe at a 1024px window: the tree docked leaves the header
    // about 520px, where the byline used to wrap onto a second row.
    { width: 764, height: 768, layout: "medium", maxHeader: 90 },
    { width: 390, height: 844, layout: "narrow", maxHeader: 100 },
  ];
  try {
    for (const viewport of viewports) {
      await test(`at ${viewport.width}px: ${viewport.layout} layout, no sideways scroll, a compact header clear of search`, async () => {
        await page.setViewportSize({ width: viewport.width, height: viewport.height });
        await page.waitForSelector(`.powerwiki-shell[data-layout="${viewport.layout}"]`, { timeout: 10_000 });
        await openPageAnyLayout(page, "Markdown-reference", "/Guides/Markdown-reference");
        await page.waitForTimeout(500);
        await assertLayoutSound(page, viewport);
        await page.screenshot({ path: path.join(ARTIFACTS, `responsive-${viewport.width}.png`) });

        // On a phone the Comments button is on the bottom bar, not the byline.
        await (viewport.layout === "narrow"
          ? page.locator(".powerwiki-bottom-bar .powerwiki-bar-comments")
          : page.locator('[aria-label="Show comments"]').first()
        ).click();
        const sidecar = page.locator(".powerwiki-comments");
        await sidecar.waitFor({ timeout: 10_000 });
        const sidecarBox = await sidecar.boundingBox();
        const contentBox = await page.locator(".powerwiki-content").boundingBox();
        if (viewport.layout === "narrow") {
          assert(Math.round(sidecarBox.width) === viewport.width, `the comments sheet is ${sidecarBox.width}px wide`);
        } else if (viewport.layout === "medium") {
          // Overlaid, not squeezed: the page keeps its width under the drawer.
          assert(contentBox.x + contentBox.width > sidecarBox.x + 10, "the comments drawer squeezes the page");
        }
        await assertNoSidewaysScroll(page);
        await page.screenshot({ path: path.join(ARTIFACTS, `responsive-${viewport.width}-comments.png`) });
        await page.locator(".powerwiki-comments .powerwiki-sidecar-close").click();
        await sidecar.waitFor({ state: "detached", timeout: 10_000 });
      });
    }

    // A drawer left open over the page would hide the next page entirely on a
    // phone (canary 1.20.0.121: the comments sheet from one page covered the
    // next). Docked beside the page in the wide layout, it stays open.
    await test("an open comments drawer stays open across pages when wide, and closes when narrow", async () => {
      await page.setViewportSize({ width: 1366, height: 768 });
      await page.waitForSelector('.powerwiki-shell[data-layout="wide"]', { timeout: 10_000 });
      await openPageAnyLayout(page, "Markdown-reference", "/Guides/Markdown-reference");
      await page.locator('[aria-label="Show comments"]').first().click();
      await page.locator(".powerwiki-comments").waitFor({ timeout: 10_000 });
      await openPageAnyLayout(page, "Diagrams", "/Guides/Diagrams");
      await page.waitForTimeout(300);
      assert((await page.locator(".powerwiki-comments").count()) === 1, "the docked comments drawer closed on a page change");

      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForSelector('.powerwiki-shell[data-layout="narrow"]', { timeout: 10_000 });
      assert((await page.locator(".powerwiki-comments").count()) === 1, "narrowing the window closed the comments sheet");
      await page.locator(".powerwiki-comments .powerwiki-sidecar-close").click();
      await page.locator(".powerwiki-bottom-bar .powerwiki-bar-comments").click();
      await page.locator(".powerwiki-comments").waitFor({ timeout: 10_000 });
      try {
        // The comments sheet covers the bottom bar, so the page changes the way
        // the hub changes it under the sheet (a route from outside): the bar's
        // Pages button is pressed programmatically, then a page picked in the
        // Pages sheet, which lies above the comments sheet.
        await page.locator(".powerwiki-bottom-bar .powerwiki-bar-pages").dispatchEvent("click");
        await page.waitForSelector(".powerwiki-nav.drawer.open", { timeout: 10_000 });
        await openPage(page, "Markdown-reference", "/Guides/Markdown-reference");
        await page.locator(".powerwiki-comments").waitFor({ state: "detached", timeout: 10_000 });
        await page.screenshot({ path: path.join(ARTIFACTS, "responsive-390-comments-page-change.png") });
      } finally {
        // Never leave the sheet over the page for the tests after this one.
        await page.screenshot({ path: path.join(ARTIFACTS, "responsive-390-comments-page-change-end.png") });
        if (await page.locator(".powerwiki-comments").count()) {
          await page.locator(".powerwiki-comments .powerwiki-sidecar-close").click();
        }
      }
    });

    await test("at 390px the pages are a sheet from the bottom bar: it opens, navigates, and closes on Escape", async () => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForSelector('.powerwiki-shell[data-layout="narrow"]', { timeout: 10_000 });
      const toggle = page.locator(".powerwiki-bottom-bar .powerwiki-bar-pages");
      assert((await toggle.getAttribute("aria-expanded")) === "false", "the sheet starts open");

      await toggle.click();
      await page.waitForSelector(".powerwiki-nav.drawer.open", { timeout: 10_000 });
      assert((await toggle.getAttribute("aria-expanded")) === "true", "aria-expanded did not follow");
      await page.waitForTimeout(300);
      const drawerBox = await page.locator(".powerwiki-nav.drawer").boundingBox();
      assert(drawerBox.x >= 0 && drawerBox.x + drawerBox.width <= 390, `the sheet is off screen: ${JSON.stringify(drawerBox)}`);
      assert(Math.round(drawerBox.y + drawerBox.height) === 844, `the sheet does not rise from the bottom: ${JSON.stringify(drawerBox)}`);
      await page.screenshot({ path: path.join(ARTIFACTS, "responsive-390-tree.png") });

      await page.keyboard.press("Escape");
      await page.waitForSelector(".powerwiki-nav.drawer:not(.open)", { timeout: 10_000 });

      await toggle.click();
      await page.waitForSelector(".powerwiki-nav.drawer.open", { timeout: 10_000 });
      await openPage(page, "Diagrams", "/Guides/Diagrams");
      await page.waitForSelector(".powerwiki-nav.drawer:not(.open)", { timeout: 10_000 });
      await page.waitForSelector(".markdown-preview svg", { timeout: 60_000 });
      await assertNoSidewaysScroll(page);
    });

    await test("at 390px the AI assistants page fits without sideways scroll", async () => {
      await clickMenuItem(page, "Use with AI assistants");
      await page.waitForSelector(".powerwiki-ai-setup", { timeout: 15_000 });
      await assertNoSidewaysScroll(page);
      await page.screenshot({ path: path.join(ARTIFACTS, "responsive-390-ai-setup.png") });
      // Back to a page, the way a reader leaves it.
      await openPageAnyLayout(page, "Home", "/Home");
    });

    await test("at 390px Search on the bottom bar opens a field over the header", async () => {
      assert((await page.locator(".powerwiki-header-search-toggle").count()) === 0, "the header still has its own search icon");
      await page.locator(".powerwiki-bottom-bar .powerwiki-bar-search").click();
      const input = page.locator(".powerwiki-header-search-overlay input");
      await input.waitFor({ timeout: 10_000 });
      await input.fill("mermaid");
      await page.waitForSelector(".powerwiki-search-results, .powerwiki-search-note", { timeout: 15_000 });
      await assertNoSidewaysScroll(page);
      await page.keyboard.press("Escape");
      await page.waitForSelector(".powerwiki-header-search-overlay", { state: "detached", timeout: 10_000 });
    });
  } finally {
    await page.setViewportSize({ width: 1400, height: 900 });
  }
}

/**
 * AB#1980: reading on a phone. At 390x844 a wide table is cards with a toggle,
 * "On this page" jumps to a heading and puts it in the address, a tap on a
 * diagram opens the full-screen viewer, and Copy works where the Clipboard API
 * is blocked. At 1400 none of it shows. Puts the viewport back however it ends.
 */
async function runReadingSuite(page) {
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForSelector('.powerwiki-shell[data-layout="narrow"]', { timeout: 10_000 });

    await test("at 390px a wide table is cards, and the toggle switches it to a table and back", async () => {
      await openPageAnyLayout(page, "Markdown-reference", "/Guides/Markdown-reference");
      const cards = page.locator('.markdown-preview table[data-pw-view="cards"]');
      await cards.first().waitFor({ timeout: 10_000 });
      assert((await cards.count()) === 1, `${await cards.count()} tables are cards; only the nine-column one should be`);
      await assertNoSidewaysScroll(page);
      // Each value has its header's label beside it.
      const cell = cards.locator("tbody tr").first().locator("td").nth(1);
      assert((await cell.getAttribute("data-pw-label")) === "Column two", "the second cell is not labelled Column two");
      const label = await cell.evaluate((element) => getComputedStyle(element, "::before").content);
      assert(label.includes("Column two"), `the card shows no label: ${label}`);
      await cards.first().scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(ARTIFACTS, "reading-390-cards.png") });

      const toggle = page.locator(".powerwiki-table-view-toggle");
      assert((await toggle.innerText()) === "Show as table", `the toggle says ${await toggle.innerText()}`);
      await toggle.click();
      await page.waitForSelector('.markdown-preview table[data-pw-view="table"]', { timeout: 5_000 });
      assert((await toggle.innerText()) === "Show as cards", "the toggle did not change");
      // As a table it scrolls inside itself, never the page.
      await assertNoSidewaysScroll(page);
      await toggle.click();
      await page.waitForSelector('.markdown-preview table[data-pw-view="cards"]', { timeout: 5_000 });
    });

    await test("at 390px On this page jumps to a heading and sets the anchor", async () => {
      const button = page.locator(".powerwiki-outline-button");
      await button.click();
      const sheet = page.locator(".powerwiki-outline-sheet");
      await sheet.waitFor({ timeout: 5_000 });
      const items = await sheet.locator(".powerwiki-outline-item").allInnerTexts();
      assert(items.includes("Wide table") && items.includes("Code"), `the sheet lists: ${items.join(" | ")}`);
      await page.screenshot({ path: path.join(ARTIFACTS, "reading-390-on-this-page.png") });
      await sheet.locator(".powerwiki-outline-item", { hasText: "Wide table" }).click();
      await sheet.waitFor({ state: "detached", timeout: 5_000 });
      await page.waitForFunction(() => window.location.href.includes("anchor=wide-table"), undefined, { timeout: 5_000 });
      await page.waitForFunction(
        () => {
          const top = document.getElementById("wide-table")?.getBoundingClientRect().top;
          return top !== undefined && top >= -2 && top < 200;
        },
        undefined,
        { timeout: 5_000 }
      );
    });

    // The last heading of a page cannot come to the top: the page's scroller
    // ends first. The jump must still show it, scrolling only that scroller,
    // never the document (which lifts the whole app, bar and all, #190).
    await test("at 390px On this page shows the last heading without lifting the app", async () => {
      await page.locator(".powerwiki-outline-button").click();
      const sheet = page.locator(".powerwiki-outline-sheet");
      await sheet.waitFor({ timeout: 5_000 });
      const last = sheet.locator(".powerwiki-outline-item").last();
      const label = await last.innerText();
      await last.click();
      await sheet.waitFor({ state: "detached", timeout: 5_000 });
      const slug = await page.evaluate(() => /anchor=([^&#]+)/.exec(window.location.href)?.[1]);
      assert(slug, `no anchor in the address after jumping to ${label}: ${page.url()}`);
      const measure = () =>
        page.evaluate((id) => {
          const heading = document.getElementById(decodeURIComponent(id))?.getBoundingClientRect();
          const content = document.querySelector(".powerwiki-content");
          return {
            top: heading ? Math.round(heading.top) : null,
            bottom: heading ? Math.round(heading.bottom) : null,
            visibleTop: Math.round(content.getBoundingClientRect().top),
            visibleBottom: Math.round(document.querySelector(".powerwiki-bottom-bar").getBoundingClientRect().top),
            atEnd: content.scrollTop >= content.scrollHeight - content.clientHeight - 2,
            documentScrolled: Math.round(document.scrollingElement.scrollTop),
            shellTop: Math.round(document.querySelector(".powerwiki-shell").getBoundingClientRect().top),
          };
        }, slug);
      let jump = await measure();
      const shown = (m) =>
        m.top !== null && m.top >= m.visibleTop - 2 && m.bottom <= m.visibleBottom + 2 && (m.top < m.visibleTop + 200 || m.atEnd);
      for (let attempt = 0; attempt < 20 && !shown(jump); attempt += 1) {
        await page.waitForTimeout(150);
        jump = await measure();
      }
      assert(shown(jump), `"${label}" is not on screen after the jump: ${JSON.stringify(jump)}`);
      assert(jump.documentScrolled === 0 && jump.shellTop === 0, `the jump lifted the app: ${JSON.stringify(jump)}`);
    });

    await test("at 390px Copy copies a code block where the Clipboard API is blocked", async () => {
      // The hub frame refuses the async Clipboard API; the tap's execCommand
      // fallback must do the copy.
      await page.evaluate(() => {
        window.__pwCopied = undefined;
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: { writeText: () => Promise.reject(new DOMException("blocked", "NotAllowedError")) },
        });
        document.addEventListener(
          "copy",
          () => {
            const active = document.activeElement;
            window.__pwCopied = active && "value" in active ? active.value : String(document.getSelection());
          },
          { once: true }
        );
      });
      const copy = page.locator(".markdown-preview pre", { hasText: "export function greet" }).locator(".powerwiki-copy-code");
      const box = await copy.boundingBox();
      assert(box.height >= 36 && (await copy.evaluate((element) => getComputedStyle(element).opacity)) === "1", "Copy is not a visible, thumb-sized button");
      await copy.click();
      await copy.filter({ hasText: "Copied" }).waitFor({ timeout: 5_000 });
      const copied = await page.evaluate(() => window.__pwCopied ?? "");
      assert(copied.includes("export function greet"), `copied: ${JSON.stringify(copied)}`);
      // The block scrolls inside itself; the button stays where it is.
      await assertNoSidewaysScroll(page);
    });

    await test("at 390px diagrams fit, and a tap opens the full-screen viewer, which closes", async () => {
      await openPageAnyLayout(page, "Diagrams", "/Guides/Diagrams");
      const diagram = page.locator(".markdown-preview pre.mermaid-rendered").nth(1);
      await diagram.locator("svg").waitFor({ timeout: 60_000 });
      await assertNoSidewaysScroll(page);
      const fits = await page.evaluate(() =>
        [...document.querySelectorAll(".markdown-preview pre.mermaid-rendered")].every((pre) => pre.scrollWidth <= pre.clientWidth + 1)
      );
      assert(fits, "a diagram scrolls sideways in its frame");
      await diagram.scrollIntoViewIfNeeded();
      await diagram.click();
      const overlay = page.locator(".powerwiki-mermaid-zoom");
      await overlay.waitFor({ timeout: 5_000 });
      const box = await overlay.boundingBox();
      assert(Math.round(box.width) === 390 && Math.round(box.height) === 844, `the viewer is ${box.width}x${box.height}`);
      await page.screenshot({ path: path.join(ARTIFACTS, "reading-390-diagram.png") });
      await overlay.locator('[aria-label="Close"]').click();
      await overlay.waitFor({ state: "detached", timeout: 5_000 });
    });

    await test("at 1400px reading is unchanged: no cards, no On this page, hover tools", async () => {
      await page.setViewportSize({ width: 1400, height: 900 });
      await page.waitForSelector('.powerwiki-shell[data-layout="wide"]', { timeout: 10_000 });
      await openPageAnyLayout(page, "Markdown-reference", "/Guides/Markdown-reference");
      assert((await page.locator(".powerwiki-outline-button").count()) === 0, "On this page shows in the wide layout");
      const table = page.locator(".markdown-preview table").nth(1);
      const display = await table.evaluate((element) => [getComputedStyle(element).display, getComputedStyle(element.querySelector("thead")).position]);
      assert(display[0] === "block" && display[1] !== "absolute", `the wide table is drawn as ${display.join(", ")}`);
      assert((await page.locator(".powerwiki-table-view-toggle:visible").count()) === 0, "a card toggle shows in the wide layout");
      const opacity = await page.locator(".powerwiki-copy-code").first().evaluate((element) => getComputedStyle(element).opacity);
      assert(opacity === "0", `Copy shows without hover (opacity ${opacity})`);
    });
  } finally {
    await page.setViewportSize({ width: 1400, height: 900 });
  }
}

/** Opens a page from the tree, through the drawer when the tree is one. */
/**
 * A dashboard page over the sandbox's fake Azure Boards and Repos
 * (`?fakeBoards=1`, src/sandbox/fakeBoards.ts), in its own tab so the main
 * tab's in-memory wiki is left as it was.
 */
async function runDashboardSuite(context) {
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  try {
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.goto(`${BASE}/dist/sandbox.html?latency=40&fakeBoards=1#/Dashboard`, { waitUntil: "domcontentloaded" });

    await test("a dashboard lays its widgets out in three columns, with live tiles, chart and pull requests", async () => {
      await page.waitForSelector('.powerwiki-dashboard[data-powerwiki-dashboard="3"]', { timeout: 30_000 });
      await page.waitForFunction(
        () => document.querySelectorAll(".powerwiki-query-tile-count").length === 2,
        undefined,
        { timeout: 20_000 }
      );
      const state = await page.evaluate(() => {
        const grid = document.querySelector(".powerwiki-dashboard-grid");
        const tiles = [...grid.querySelectorAll(":scope > .powerwiki-dashboard-tile")];
        return {
          columns: getComputedStyle(grid).gridTemplateColumns.split(" ").length,
          kinds: tiles.map((tile) => tile.className.replace("powerwiki-dashboard-tile powerwiki-dashboard-", "")),
          counts: [...document.querySelectorAll(".powerwiki-query-tile")].map((tile) => [
            tile.querySelector(".powerwiki-query-tile-count")?.textContent,
            tile.getAttribute("data-powerwiki-tile-level"),
          ]),
          spanWidth: tiles.find((tile) => tile.getAttribute("data-powerwiki-dashboard-span") === "2")?.getBoundingClientRect().width,
          oneWidth: tiles[0].getBoundingClientRect().width,
          afterOutside: [...document.querySelectorAll(".markdown-preview p")].some(
            (paragraph) => paragraph.textContent === "After the dashboard." && !paragraph.closest(".powerwiki-dashboard")
          ),
          text: document.querySelector(".powerwiki-dashboard")?.textContent ?? "",
        };
      });
      assert(state.columns === 3, `the grid has ${state.columns} columns`);
      assert(
        JSON.stringify(state.kinds) === JSON.stringify(["widget", "widget", "text", "widget", "widget", "widget"]),
        `tiles: ${state.kinds.join(", ")}`
      );
      assert(JSON.stringify(state.counts) === JSON.stringify([["7", "warn"], ["3", "normal"]]), `tiles: ${JSON.stringify(state.counts)}`);
      assert(state.spanWidth > state.oneWidth * 1.8, `the span=2 chart is ${state.spanWidth}px beside ${state.oneWidth}px`);
      assert(state.afterOutside, "the paragraph after the end comment is inside the grid");
      assert(!state.text.includes("powerwiki:"), "a marker comment shows as text");

      await page.waitForSelector(".powerwiki-dashboard .powerwiki-query-chart svg", { timeout: 20_000 });
      await page.waitForFunction(() => document.querySelectorAll(".powerwiki-pull-request").length === 3, undefined, {
        timeout: 20_000,
      });
      const states = await page.locator(".powerwiki-pull-request-state").allInnerTexts();
      assert(states.join("|") === "Approved|Draft|Waiting for author", `pull request states: ${states.join("|")}`);
      assert(await page.locator(".powerwiki-pull-requests-link").isHidden(), "the fallback link still shows beside the list");
      await page.waitForSelector(".powerwiki-dashboard-tile [data-powerwiki-query-id] table", { timeout: 20_000 });

      const card = page.locator(".powerwiki-dashboard-card a.powerwiki-dashboard-card-open");
      assert((await card.innerText()) === "Open dashboard", "no dashboard link card");
      assert(
        (await card.getAttribute("href")) ===
          "https://dev.azure.com/sandbox/Sandbox/_dashboards/dashboard/22222222-bbbb-4bbb-8bbb-000000000001",
        "the card links somewhere else"
      );
    });

    await test("at 390px a dashboard is one column with nothing scrolling sideways", async () => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForFunction(
        () => getComputedStyle(document.querySelector(".powerwiki-dashboard-grid")).gridTemplateColumns.split(" ").length === 1,
        undefined,
        { timeout: 10_000 }
      );
      const lefts = await page.evaluate(() =>
        [...document.querySelectorAll(".powerwiki-dashboard-grid > .powerwiki-dashboard-tile")].map((tile) =>
          Math.round(tile.getBoundingClientRect().left)
        )
      );
      assert(new Set(lefts).size === 1, `tiles start at ${lefts.join(", ")}px`);
      // The phone layout and the redrawn chart settle a moment after the resize.
      await page
        .waitForFunction(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth, undefined, {
          timeout: 10_000,
        })
        .catch(() => undefined);
      await assertNoSidewaysScroll(page);
      await page.screenshot({ path: path.join(ARTIFACTS, "dashboard-390.png"), fullPage: false });
    });

    await test("the dashboard tab threw no errors", async () => {
      assert(errors.length === 0, errors.slice(0, 3).join(" | "));
    });
  } finally {
    await page.close();
  }
}

/**
 * AB#1979: finding and moving between pages one-handed in the narrow layout.
 * The bottom bar (Pages, Search, Comments, Edit), the Pages sheet (find by
 * name, Favourites, Recent, the tree), the breadcrumb above the title, and the
 * bar getting out of the way on scroll, in light and dark. Reloads the
 * sandbox (a favourite must survive one), so it runs after the suites that
 * depend on the in-memory wiki, and puts the viewport back however it ends.
 */
async function runPhoneNavigationSuite(page) {
  const bar = page.locator(".powerwiki-bottom-bar");
  const sheet = page.locator(".powerwiki-pages-sheet");
  const openSheet = async () => {
    await bar.locator(".powerwiki-bar-pages").click();
    await page.waitForSelector(".powerwiki-pages-sheet.open", { timeout: 10_000 });
    await page.waitForTimeout(250);
  };
  const clearBookmarks = () =>
    page.evaluate(() => {
      for (const key of Object.keys(window.localStorage)) {
        if (key.startsWith("powerwiki-sandbox:user-data:")) {
          window.localStorage.removeItem(key);
        }
      }
    });

  await page.setViewportSize({ width: 390, height: 844 });
  try {
    await page.waitForSelector('.powerwiki-shell[data-layout="narrow"]', { timeout: 10_000 });
    await clearBookmarks();

    await test("at 390px the bottom bar has Pages, Search, Comments and Edit, each a 44px target", async () => {
      await openPageAnyLayout(page, "Markdown-reference", "/Guides/Markdown-reference");
      const labels = (await bar.locator("button").allInnerTexts()).map((text) => text.trim().split("\n")[0]);
      assert(
        JSON.stringify(labels) === JSON.stringify(["Pages", "Search", "Comments", "Edit"]),
        `the bar offers ${labels.join(" · ")}`
      );
      for (const box of await bar.locator("button").evaluateAll((buttons) =>
        buttons.map((button) => button.getBoundingClientRect().toJSON())
      )) {
        assert(box.width >= 44 && box.height >= 44, `a bar button is ${box.width}x${box.height}`);
      }
      const barBox = await bar.boundingBox();
      assert(Math.round(barBox.y + barBox.height) === 844 && Math.round(barBox.width) === 390, `the bar is not along the bottom: ${JSON.stringify(barBox)}`);
      const header = await page.locator(".powerwiki-header").boundingBox();
      assert(header.height <= 100, `the header is ${header.height}px tall`);
      // The page is padded so its end scrolls clear of the bar.
      const content = page.locator(".powerwiki-content");
      await content.evaluate((element) => (element.scrollTop = element.scrollHeight));
      await page.waitForTimeout(300);
      const lastBottom = await content.evaluate((element) => {
        const blocks = element.querySelectorAll(".markdown-preview > *");
        return blocks[blocks.length - 1].getBoundingClientRect().bottom;
      });
      const barTop = (await bar.boundingBox()).y;
      assert(lastBottom <= barTop, `the end of the page (${lastBottom}px) is under the bar (${barTop}px)`);
      await assertNoSidewaysScroll(page);
      await content.evaluate((element) => (element.scrollTop = 0));
      await page.screenshot({ path: path.join(ARTIFACTS, "phone-nav-bar.png") });
    });

    await test("at 390px the bar hides on scroll down and comes back on scroll up", async () => {
      const content = page.locator(".powerwiki-content");
      await content.evaluate((element) => (element.scrollTop = 0));
      await page.waitForTimeout(200);
      assert((await bar.getAttribute("data-hidden")) === null, "the bar starts hidden");
      for (const top of [120, 300, 500]) {
        await content.evaluate((element, value) => (element.scrollTop = value), top);
        await page.waitForTimeout(80);
      }
      await page.waitForTimeout(300);
      assert((await bar.getAttribute("data-hidden")) === "true", "scrolling down left the bar showing");
      const hiddenBox = await bar.boundingBox();
      assert(hiddenBox.y >= 844, `the hidden bar is still on screen at y=${hiddenBox.y}`);
      await page.screenshot({ path: path.join(ARTIFACTS, "phone-nav-bar-hidden.png") });
      await content.evaluate((element) => (element.scrollTop = 420));
      await page.waitForTimeout(300);
      assert((await bar.getAttribute("data-hidden")) === null, "scrolling up did not bring the bar back");
      await content.evaluate((element) => (element.scrollTop = 0));
    });

    await test("at 390px the Pages sheet finds a page by name and opens it", async () => {
      await openSheet();
      const box = await sheet.boundingBox();
      assert(box.x === 0 && Math.round(box.width) === 390, `the sheet is ${JSON.stringify(box)}`);
      await assertNoSidewaysScroll(page);
      await page.screenshot({ path: path.join(ARTIFACTS, "phone-nav-sheet.png") });
      await sheet.locator('input[aria-label="Filter pages by name"]').fill("diagr");
      await sheet.locator(".powerwiki-sheet-search-all", { hasText: "diagr" }).waitFor({ timeout: 10_000 });
      await sheet.locator(".wiki-page-tree-link", { hasText: "Diagrams" }).first().click();
      await page.waitForSelector(".powerwiki-pages-sheet:not(.open)", { state: "attached", timeout: 10_000 });
      await page.waitForFunction(
        () => document.querySelector(".powerwiki-content")?.getAttribute("data-powerwiki-page-path") === "/Guides/Diagrams",
        undefined,
        { timeout: 20_000 }
      );
    });

    await test("at 390px the Pages sheet lists Recent pages and opens one", async () => {
      await openSheet();
      // The filter typed last time is still there; clear it to see the lists.
      const filter = sheet.locator('input[aria-label="Filter pages by name"]');
      if (await filter.inputValue()) {
        await sheet.locator('[aria-label="Clear filter"]').click();
      }
      const recent = sheet.locator(".powerwiki-bookmarks-recent .powerwiki-sheet-link");
      await recent.first().waitFor({ timeout: 10_000 });
      const titles = await recent.locator(".powerwiki-sheet-link-title").allInnerTexts();
      assert(titles[0] === "Markdown-reference", `Recent is ${titles.join(", ")}`);
      assert(!titles.includes("Diagrams"), "Recent offers the page already on screen");
      await recent.first().click();
      await page.waitForSelector(".powerwiki-pages-sheet:not(.open)", { state: "attached", timeout: 10_000 });
      await page.waitForFunction(
        () => document.querySelector(".powerwiki-content")?.getAttribute("data-powerwiki-page-path") === "/Guides/Markdown-reference",
        undefined,
        { timeout: 20_000 }
      );
    });

    await test("at 390px a favourite added from the ⋮ menu is in the sheet and survives a reload", async () => {
      await clickMenuItem(page, "Add to favourites");
      await openSheet();
      const favourite = sheet.locator(".powerwiki-bookmarks-favourites .powerwiki-sheet-link", { hasText: "Markdown-reference" });
      await favourite.waitFor({ timeout: 10_000 });
      await page.keyboard.press("Escape");
      await page.waitForSelector(".powerwiki-pages-sheet:not(.open)", { state: "attached", timeout: 10_000 });
      // A change is written after a short pause (usePageBookmarks).
      await page.waitForTimeout(2_000);

      await page.goto(`${BASE}/dist/sandbox.html?latency=42#/Home`, { waitUntil: "domcontentloaded" });
      await page.waitForSelector(".markdown-preview", { timeout: 30_000 });
      await openSheet();
      await favourite.waitFor({ timeout: 10_000 });
      await favourite.click();
      await page.waitForFunction(
        () => document.querySelector(".powerwiki-content")?.getAttribute("data-powerwiki-page-path") === "/Guides/Markdown-reference",
        undefined,
        { timeout: 20_000 }
      );
      await openHeaderMenu(page);
      const labels = await page.locator('[role="menu"] [role="menuitem"]').allInnerTexts();
      assert(labels.some((label) => label.includes("Remove from favourites")), `the menu offers ${labels.join(" | ")}`);
      await closeHeaderMenu(page);
    });

    // The sandbox has no host route service and does not follow its own hash
    // back, so Back itself is checked on the canary (tools/pw/verify.mjs); here
    // the crumb must write the route the way the tree does, as a new entry.
    await test("at 390px the breadcrumb opens the page above as a new history entry", async () => {
      const crumb = page.locator(".powerwiki-header .powerwiki-breadcrumb");
      await crumb.waitFor({ timeout: 10_000 });
      // The separators are drawn by CSS, so read the steps.
      const trail = (await crumb.locator("li").allInnerTexts()).map((text) => text.trim()).join(" / ");
      assert(trail === "Guides / Markdown-reference", `the breadcrumb reads "${trail}"`);
      const entries = await page.evaluate(() => window.history.length);
      await crumb.locator(".powerwiki-breadcrumb-link", { hasText: "Guides" }).click();
      await page.waitForFunction(
        () => document.querySelector(".powerwiki-content")?.getAttribute("data-powerwiki-page-path") === "/Guides",
        undefined,
        { timeout: 20_000 }
      );
      const route = await page.evaluate(() => [decodeURIComponent(window.location.hash), window.history.length]);
      assert(route[0] === "#/Guides", `the route is ${route[0]}`);
      assert(route[1] > entries, "opening a page from the breadcrumb replaced the history entry");
      // A top-level page has no trail.
      assert((await crumb.count()) === 0, "a top-level page shows a breadcrumb");
    });

    await test("at 390px the sheet hands a name to full-text search", async () => {
      await openSheet();
      await sheet.locator('input[aria-label="Filter pages by name"]').fill("mermaid");
      await sheet.locator(".powerwiki-sheet-search-all").click();
      const input = page.locator(".powerwiki-header-search-overlay input");
      await input.waitFor({ timeout: 10_000 });
      assert((await input.inputValue()) === "mermaid", "the query did not carry over");
      await page.waitForSelector(".powerwiki-search-results, .powerwiki-search-note", { timeout: 15_000 });
      await assertNoSidewaysScroll(page);
      await page.keyboard.press("Escape");
      await page.waitForSelector(".powerwiki-header-search-overlay", { state: "detached", timeout: 10_000 });
      await openSheet();
      await sheet.locator('[aria-label="Clear filter"]').click();
      await page.keyboard.press("Escape");
    });

    // The sandbox has no theme switcher; set the variables Azure DevOps injects
    // and announce the change the way it does.
    await test("at 390px the bar and the sheet follow a dark theme", async () => {
      const setTheme = (dark) =>
        page.evaluate((isDark) => {
          const style = document.documentElement.style;
          for (const [name, value] of Object.entries({
            "--background-color": "rgb(30, 30, 30)",
            "--callout-background-color": "rgb(37, 37, 38)",
            "--text-primary-color": "rgb(240, 240, 240)",
            "--text-secondary-color": "rgb(200, 200, 200)",
          })) {
            if (isDark) {
              style.setProperty(name, value);
            } else {
              style.removeProperty(name);
            }
          }
          document.body.style.background = isDark ? "rgb(30, 30, 30)" : "";
          window.dispatchEvent(new Event("themeChanged"));
        }, dark);
      try {
        await setTheme(true);
        await page.waitForTimeout(300);
        const barColours = await bar.evaluate((element) => [
          getComputedStyle(element).backgroundColor,
          getComputedStyle(element.querySelector("button")).color,
        ]);
        assert(barColours[0] === "rgb(37, 37, 38)", `the dark bar is ${barColours[0]}`);
        assert(barColours[1] === "rgb(200, 200, 200)", `the dark bar's labels are ${barColours[1]}`);
        await page.screenshot({ path: path.join(ARTIFACTS, "phone-nav-bar-dark.png") });
        await openSheet();
        const sheetBackground = await sheet.evaluate((element) => getComputedStyle(element).backgroundColor);
        assert(sheetBackground === "rgb(37, 37, 38)", `the dark sheet is ${sheetBackground}`);
        await page.screenshot({ path: path.join(ARTIFACTS, "phone-nav-sheet-dark.png") });
        await page.keyboard.press("Escape");
      } finally {
        await setTheme(false);
      }
    });

    await test("the wide layout has no bottom bar and no breadcrumb", async () => {
      await page.setViewportSize({ width: 1400, height: 900 });
      await page.waitForSelector('.powerwiki-shell[data-layout="wide"]', { timeout: 10_000 });
      assert((await bar.count()) === 0, "the bottom bar shows when wide");
      assert((await page.locator(".powerwiki-breadcrumb").count()) === 0, "the breadcrumb shows when wide");
      assert((await page.locator(".powerwiki-pages-sheet").count()) === 0, "the tree is a sheet when wide");
    });
  } finally {
    await clearBookmarks().catch(() => {});
    await page.setViewportSize({ width: 1400, height: 900 });
  }
}

/**
 * AB#1981: reviewing and sharing from a phone, at 390x844. Needs your review
 * (from the Pages sheet) lists a seeded suggestion and an unanswered thread on
 * recent pages; Reply, Dismiss and Apply work from the list, Apply through the
 * page's own merge review and save. The comments sheet is the whole frame and
 * has reactions; Share falls back to Copy link with a `?route=` URL; task
 * boxes are 40px targets; the selection's Comment sits in a tray above the bar.
 */
async function runReviewShareSuite(page) {
  const bar = page.locator(".powerwiki-bottom-bar");
  const suggestionText = (summary, firstLine) =>
    [
      `**Suggested edit:** ${summary}`,
      "",
      "```diff",
      "@@ -1,1 +1,1 @@",
      `-${firstLine}`,
      `+${firstLine} (reviewed on a phone)`,
      "```",
      "",
      '[pw-suggestion]: # "eyJ2IjoxfQ"',
    ].join("\n");
  const openReview = async () => {
    await bar.locator(".powerwiki-bar-pages").click();
    await page.waitForSelector(".powerwiki-pages-sheet.open", { timeout: 10_000 });
    await page.locator(".powerwiki-pages-sheet .powerwiki-sheet-review").click();
    await page.waitForSelector(".powerwiki-review", { timeout: 10_000 });
    await page.waitForSelector(".powerwiki-review-list, .powerwiki-review-status", { timeout: 20_000 });
  };
  const entry = (text) => page.locator(".powerwiki-review-entry", { hasText: text });

  await page.setViewportSize({ width: 390, height: 844 });
  try {
    await page.waitForSelector('.powerwiki-shell[data-layout="narrow"]', { timeout: 10_000 });
    await page.evaluate(async () => {
      const sandbox = window.powerWikiSandbox;
      const first = async (path) => (await sandbox.pageContent(path)).split(/\r?\n/)[0];
      window.__pwFirstLines = { guides: await first("/Guides"), release: await first("/Release-process") };
    });
    const firstLines = await page.evaluate(() => window.__pwFirstLines);
    await page.evaluate(
      async ({ apply, dismiss }) => {
        const sandbox = window.powerWikiSandbox;
        await sandbox.commentAsSomeoneElse("/Guides", "Review queue: a question from someone else");
        await sandbox.commentAsSomeoneElse("/Guides", dismiss);
        await sandbox.commentAsSomeoneElse("/Release-process", apply);
        await sandbox.commentAsSomeoneElse("/Release-process", "Review queue: a comment to like");
      },
      {
        apply: suggestionText("Review queue: apply me", firstLines.release),
        dismiss: suggestionText("Review queue: dismiss me", firstLines.guides),
      }
    );
    // Both pages into Recent.
    await openPageAnyLayout(page, "Release-process", "/Release-process");
    await openPageAnyLayout(page, "Guides", "/Guides");

    await test("at 390px Needs your review lists a suggestion and an unanswered thread from recent pages", async () => {
      await openReview();
      await entry("Review queue: apply me").waitFor({ timeout: 20_000 });
      assert((await entry("Review queue: apply me").getAttribute("data-review-kind")) === "suggestion", "the suggestion is not listed as one");
      assert(
        (await entry("Review queue: a question from someone else").getAttribute("data-review-kind")) === "unanswered",
        "the unanswered thread is missing"
      );
      await assertNoSidewaysScroll(page);
      await page.screenshot({ path: path.join(ARTIFACTS, "phone-review-queue.png") });
    });

    await test("at 390px Reply from the list answers the thread, which then leaves the list", async () => {
      const question = entry("Review queue: a question from someone else");
      await question.locator(".powerwiki-review-reply").click();
      await question.locator('textarea[aria-label="Reply"]').fill("Answered from the review list");
      await question.locator(".powerwiki-comments-submit", { hasText: "Reply" }).click();
      await question.waitFor({ state: "detached", timeout: 15_000 });
      await page.locator(".powerwiki-review-back", { hasText: "Refresh" }).click();
      await entry("Review queue: apply me").waitFor({ timeout: 20_000 });
      assert((await entry("Review queue: a question from someone else").count()) === 0, "the answered thread is still listed");
    });

    await test("at 390px Dismiss from the list settles the suggestion", async () => {
      const dismiss = entry("Review queue: dismiss me");
      await dismiss.waitFor({ timeout: 10_000 });
      page.once("dialog", (dialog) => void dialog.accept(""));
      await dismiss.locator(".powerwiki-suggestion-card button", { hasText: "Dismiss" }).click();
      await dismiss.waitFor({ state: "detached", timeout: 15_000 });
      await page.locator(".powerwiki-review-back", { hasText: "Refresh" }).click();
      await entry("Review queue: apply me").waitFor({ timeout: 20_000 });
      assert((await entry("Review queue: dismiss me").count()) === 0, "the dismissed suggestion is still listed");
    });

    await test("at 390px Apply from the list goes through the merge review, saves, and marks the thread Applied", async () => {
      const apply = entry("Review queue: apply me");
      await apply.locator(".powerwiki-suggestion-card button", { hasText: "Apply" }).click();
      await page.waitForFunction(
        () => document.querySelector(".powerwiki-content")?.getAttribute("data-powerwiki-page-path") === "/Release-process",
        undefined,
        { timeout: 20_000 }
      );
      const review = page.locator(".wiki-merge-review-dialog");
      await review.waitFor({ timeout: 30_000 });
      assert((await review.innerText()).includes("Apply suggestion"), "the review is not titled for a suggestion");
      await review.locator(".monaco-diff-editor").first().waitFor({ timeout: 30_000 });
      await review.locator("button", { hasText: "Save page" }).click();
      await page.waitForSelector(".wiki-editor-shell", { state: "detached", timeout: 30_000 });
      const saved = await page.evaluate(() => window.powerWikiSandbox.pageContent("/Release-process"));
      assert(saved.split(/\r?\n/)[0].endsWith("(reviewed on a phone)"), `the page was not saved with the suggestion: ${saved.slice(0, 80)}`);

      await bar.locator(".powerwiki-bar-comments").click();
      const resolved = page.locator(".powerwiki-comment-group-resolved .powerwiki-comment-thread", { hasText: "Review queue: apply me" });
      await resolved.waitFor({ state: "attached", timeout: 15_000 });
      const replies = await resolved.locator(".powerwiki-comment-reply").allTextContents();
      assert(replies.some((reply) => reply.includes("Applied")), `no "Applied" reply: ${replies.join(" | ")}`);
    });

    await test("at 390px the comments sheet is the whole frame, and a comment can be liked", async () => {
      const sheet = page.locator(".powerwiki-comments");
      try {
        if (!(await sheet.count())) {
          await bar.locator(".powerwiki-bar-comments").click();
        }
        await sheet.waitFor({ timeout: 10_000 });
        await page.waitForTimeout(300);
        const box = await sheet.boundingBox();
        assert(
          Math.round(box.x) === 0 && Math.round(box.y) === 0 && Math.round(box.width) === 390 && Math.round(box.height) === 844,
          `the sheet is ${JSON.stringify(box)}`
        );
        const like = sheet.locator('.powerwiki-comment-reaction[data-reaction="like"]:visible').first();
        await like.waitFor({ timeout: 10_000 });
        const likeBox = await like.boundingBox();
        assert(likeBox.height >= 36 && likeBox.width >= 44, `the Like button is ${likeBox.width}x${likeBox.height}`);
        const count = async () => Number((await like.innerText()).replace(/\D/g, "") || 0);
        const pressed = (value) =>
          page.waitForFunction(
            (expected) =>
              [...document.querySelectorAll('.powerwiki-comments .powerwiki-comment-reaction[data-reaction="like"]')].find(
                (button) => button.offsetParent !== null
              )?.getAttribute("aria-pressed") === expected,
            value,
            { timeout: 10_000 }
          );
        const before = await count();
        await like.click();
        await pressed("true");
        const after = await count();
        assert(after === before + 1, `the like count went from ${before} to ${after}`);
        await page.screenshot({ path: path.join(ARTIFACTS, "phone-comments-sheet.png") });
        // Take it back, so a rerun starts the same.
        await like.click();
        await pressed("false");
      } catch (error) {
        await page.screenshot({ path: path.join(ARTIFACTS, "phone-comments-sheet-failed.png") });
        throw error;
      } finally {
        if (await sheet.count()) {
          await sheet.locator(".powerwiki-sidecar-close").click();
        }
      }
    });

    await test("at 390px Share falls back to Copy link, which copies a ?route= link", async () => {
      // Like the hub frame: no share sheet, and the async clipboard refused,
      // so the copy goes through execCommand. Catch what it copies.
      await page.evaluate(() => {
        Object.defineProperty(navigator, "share", { configurable: true, value: undefined });
        if (navigator.clipboard) {
          Object.defineProperty(navigator.clipboard, "writeText", {
            configurable: true,
            value: () => Promise.reject(new DOMException("Blocked by permissions policy", "NotAllowedError")),
          });
        }
        window.__pwCopied = undefined;
        document.addEventListener("copy", (event) => {
          window.__pwCopied = event.target?.value ?? document.getSelection()?.toString();
        }, true);
      });
      // A page change rebuilds the ⋮ menu with what the browser offers now.
      await openPageAnyLayout(page, "Guides", "/Guides");
      await clickMenuItem(page, "Copy link");
      await page.locator(".powerwiki-share-toast", { hasText: "Link copied" }).waitFor({ timeout: 10_000 });
      const copied = await page.evaluate(() => window.__pwCopied);
      assert(typeof copied === "string" && copied.length > 0, "nothing was copied");
      const url = new URL(copied);
      assert(url.searchParams.get("route") === "/Guides", `the copied link's route is ${url.searchParams.get("route")}: ${copied}`);
      assert(decodeURIComponent(url.hash) === "#/Guides", `the copied link's hash is ${url.hash}`);
    });

    await test("at 390px task boxes are 40px targets, ticked from their edge", async () => {
      await openPageAnyLayout(page, "Markdown-reference", "/Guides/Markdown-reference");
      const box = () =>
        page.locator(".markdown-preview li.task-list-item", { hasText: "Ship the canary pipeline" }).locator("input");
      await box().waitFor({ timeout: 20_000 });
      const sizes = await page
        .locator(".markdown-preview li.task-list-item input.powerwiki-task-interactive")
        .evaluateAll((inputs) => inputs.map((input) => input.getBoundingClientRect().toJSON()));
      assert(sizes.length >= 2, `${sizes.length} interactive task boxes`);
      for (const size of sizes) {
        assert(size.width >= 40 && size.height >= 40, `a task box is ${size.width}x${size.height}`);
      }
      for (let index = 1; index < sizes.length; index += 1) {
        assert(sizes[index].top >= sizes[index - 1].bottom - 0.5, "two task targets overlap");
      }
      // In view and clear of the bottom bar, so the point is really on screen.
      await box().evaluate((input) => input.scrollIntoView({ block: "center" }));
      await page.waitForTimeout(300);
      const target = await box().boundingBox();
      const wasChecked = await box().isChecked();
      const edge = { x: target.x + 3, y: target.y + 3 };
      const hit = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.className ?? "", edge);
      assert(String(hit).includes("task-list-item-checkbox"), `the edge of the target is ${hit}`);
      const settled = (checked) =>
        page.waitForFunction(
          (expected) => {
            const input = [...document.querySelectorAll(".markdown-preview li.task-list-item")]
              .find((li) => (li.textContent ?? "").includes("Ship the canary pipeline"))
              ?.querySelector("input");
            return Boolean(input && input.checked === expected && !input.disabled);
          },
          checked,
          { timeout: 20_000 }
        );
      await page.mouse.click(edge.x, edge.y);
      await settled(!wasChecked);
      const stored = await page.evaluate(() => window.powerWikiSandbox.pageContent("/Guides/Markdown-reference"));
      assert(stored.includes(`- [${wasChecked ? " " : "x"}] Ship the canary pipeline`), "the tick was not saved");
      await page.screenshot({ path: path.join(ARTIFACTS, "phone-task-targets.png") });
      // Leave the fixture as it was.
      const again = await box().boundingBox();
      await page.mouse.click(again.x + again.width / 2, again.y + again.height / 2);
      await settled(wasChecked);
    });

    await test("at 390px the selection's Comment sits in a tray above the bar, and above a keyboard", async () => {
      const offer = page.locator(".powerwiki-anchored-tray .powerwiki-anchored-offer");
      // The last tick's save can still re-render the page, which drops a
      // selection made a moment before it: select again if nothing is offered.
      for (let attempt = 1; ; attempt += 1) {
        await selectInPreview(page, "Ship the canary pipeline");
        const offered = await offer
          .waitFor({ timeout: 5_000 })
          .then(() => true)
          .catch(() => false);
        if (offered) {
          break;
        }
        assert(attempt < 3, "selecting text offered no Comment in the tray");
      }
      const barTop = (await bar.boundingBox()).y;
      const offerBox = await offer.boundingBox();
      assert(offerBox.y + offerBox.height <= barTop, `the Comment button (${offerBox.y + offerBox.height}px) is under the bar (${barTop}px)`);
      assert(offerBox.height >= 44, `the Comment button is ${offerBox.height}px tall`);
      // What useKeyboardInset publishes when a keyboard covers 300px.
      await page.evaluate(() => document.querySelector(".powerwiki-shell").style.setProperty("--pw-keyboard-inset", "300px"));
      const raised = await offer.boundingBox();
      assert(raised.y + raised.height <= 844 - 300, `the Comment button (${raised.y + raised.height}px) is under the keyboard`);
      await page.evaluate(() => {
        document.querySelector(".powerwiki-shell").style.removeProperty("--pw-keyboard-inset");
        window.getSelection().removeAllRanges();
      });
      await offer.waitFor({ state: "detached", timeout: 10_000 });
    });
  } finally {
    await page.keyboard.press("Escape").catch(() => {});
    await page.setViewportSize({ width: 1400, height: 900 });
  }
}

// AB#1982: editing one section on a phone. A fresh tab, so the in-memory wiki
// is its own; the page is seeded with CRLF line breaks, a fence holding a `##`
// and two headings with the same text, which is where splitting goes wrong.
const SECTION_PAGE = "/Guides/Editing";
const SECTION_SEED = [
  "# Editing",
  "",
  "Intro paragraph.",
  "",
  "## Steps",
  "",
  "Old step text.",
  "",
  "```",
  "## not a heading",
  "```",
  "",
  "## Notes",
  "",
  "First notes.",
  "",
  "## Notes",
  "",
  "Second notes.",
  "",
].join("\r\n");

async function runPhoneEditingSuite(context) {
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  const stored = () => page.evaluate((target) => window.powerWikiSandbox.pageContent(target), SECTION_PAGE);
  const seed = async () => {
    await page.evaluate(
      ([target, content]) => window.powerWikiSandbox.saveAsSomeoneElse(target, content),
      [SECTION_PAGE, SECTION_SEED]
    );
    // Away and back, so the page on screen is the seeded one. Through the
    // drawer, which a chosen page puts away (attached, not visible, once shut).
    for (const [label, target] of [["Guides", "/Guides"], ["Editing", SECTION_PAGE]]) {
      await page.locator(".powerwiki-bottom-bar .powerwiki-bar-pages, .powerwiki-nav-toggle").first().click();
      await page.waitForSelector(".powerwiki-nav.drawer.open", { timeout: 10_000 });
      await openPage(page, label, target);
      await page.waitForSelector(".powerwiki-nav.drawer:not(.open)", { state: "attached", timeout: 10_000 });
    }
    await page.waitForFunction(
      () => (document.querySelector(".markdown-preview")?.textContent ?? "").includes("Second notes."),
      undefined,
      { timeout: 20_000 }
    );
  };
  const sectionButton = (heading, index = 0) =>
    page.locator(`.markdown-preview .powerwiki-section-edit[aria-label="Edit section: ${heading}"]`).nth(index);
  const leaveSectionEditor = async () => {
    if (await page.locator(".wiki-section-editor").count()) {
      page.once("dialog", (dialog) => void dialog.accept());
      await page.locator(".wiki-section-editor-actions button", { hasText: "Cancel" }).click();
      await page.waitForSelector(".wiki-section-editor", { state: "detached", timeout: 10_000 });
    }
  };

  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${BASE}/dist/sandbox.html?latency=40`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector('.powerwiki-shell[data-layout="narrow"] .markdown-preview', { timeout: 30_000 });

    await test("at 390px each heading has an edit button, but not a # inside a code fence", async () => {
      await seed();
      const labels = await page.locator(".markdown-preview .powerwiki-section-edit").evaluateAll((buttons) =>
        buttons.map((button) => button.getAttribute("aria-label"))
      );
      assert(
        JSON.stringify(labels) ===
          JSON.stringify(["Edit section: Editing", "Edit section: Steps", "Edit section: Notes", "Edit section: Notes"]),
        `the buttons are ${JSON.stringify(labels)}`
      );
      await page.screenshot({ path: path.join(ARTIFACTS, "phone-section-buttons.png") });
    });

    await test("at 390px one section is edited and saved; the stored page differs only in that section", async () => {
      await sectionButton("Notes", 1).click();
      const textarea = page.locator(".wiki-section-editor-text");
      await textarea.waitFor({ timeout: 10_000 });
      try {
        const value = await textarea.inputValue();
        assert(value === "## Notes\n\nSecond notes.\n", `the editor holds ${JSON.stringify(value)}`);
        const toolbar = await page.locator(".wiki-section-editor-toolbar").boundingBox();
        assert(toolbar && toolbar.y + toolbar.height <= 844 && toolbar.width <= 390, `the toolbar is off screen: ${JSON.stringify(toolbar)}`);
        await assertNoSidewaysScroll(page);

        await textarea.fill("## Notes\n\nSecond notes, edited on a phone.\n");
        // Bold from the toolbar, on a selection: the textarea keeps its focus.
        await textarea.evaluate((element) => {
          const start = element.value.indexOf("phone");
          element.focus();
          element.setSelectionRange(start, start + "phone".length);
        });
        await page.locator(".wiki-section-toolbar-bold").click();
        await page.waitForFunction(
          () => document.querySelector(".wiki-section-editor-text")?.value.includes("**phone**"),
          undefined,
          { timeout: 5_000 }
        );
        await page.screenshot({ path: path.join(ARTIFACTS, "phone-section-editor.png") });
        await page.locator(".wiki-section-editor-primary", { hasText: "Save" }).click();
        await page.waitForSelector(".wiki-section-editor", { state: "detached", timeout: 20_000 });
      } finally {
        await leaveSectionEditor();
      }

      const expected = SECTION_SEED.replace("Second notes.", "Second notes, edited on a **phone**.");
      const saved = await stored();
      assert(saved === expected, `the stored page is ${JSON.stringify(saved)}`);
      await page.waitForFunction(
        () => (document.querySelector(".markdown-preview")?.textContent ?? "").includes("edited on a phone"),
        undefined,
        { timeout: 20_000 }
      );
    });

    await test("at 390px Add photo uploads a resized photo and inserts its link at the cursor", async () => {
      const before = (await page.evaluate(() => window.powerWikiSandbox.uploadedAttachments())).length;
      await sectionButton("Steps").click();
      const textarea = page.locator(".wiki-section-editor-text");
      await textarea.waitFor({ timeout: 10_000 });
      try {
        // A 3000x2000 PNG: over the 2048px edge, so it is redrawn as a JPEG.
        const png = Buffer.from(
          await page.evaluate(() => {
            const canvas = document.createElement("canvas");
            canvas.width = 3000;
            canvas.height = 2000;
            const context = canvas.getContext("2d");
            context.fillStyle = "#3a7";
            context.fillRect(0, 0, 3000, 2000);
            return canvas.toDataURL("image/png").split(",")[1];
          }),
          "base64"
        );
        await textarea.evaluate((element) => {
          const at = element.value.indexOf("Old step text.");
          element.focus();
          element.setSelectionRange(at, at);
        });
        // The button opens a file chooser (a camera on a phone); the photo is chosen there.
        const chooser = page.waitForEvent("filechooser", { timeout: 10_000 });
        await page.locator(".wiki-section-toolbar-photo").click();
        await (await chooser).setFiles({ name: "IMG_0001.png", mimeType: "image/png", buffer: png });
        await page
          .waitForFunction(
            () => /!\[[^\]]*\]\(\/\.attachments\/IMG_0001-[a-z0-9]+\.jpg\)\nOld step text\./.test(
              document.querySelector(".wiki-section-editor-text")?.value ?? ""
            ),
            undefined,
            { timeout: 20_000 }
          )
          .catch(async () => {
            const status = await page.locator(".wiki-section-editor-photo-status").allInnerTexts();
            throw new Error(`no photo link: ${JSON.stringify(await textarea.inputValue())} ${status.join(" | ")}`);
          });
        const uploads = await page.evaluate(() => window.powerWikiSandbox.uploadedAttachments());
        assert(uploads.length === before + 1, `${uploads.length - before} uploads`);
        assert(/^IMG_0001-[a-z0-9]+\.jpg$/.test(uploads.at(-1).name), `uploaded as ${uploads.at(-1).name}`);
      } finally {
        await leaveSectionEditor();
      }
    });

    await test("at 390px a section change posted as a suggestion shows as a suggestion, and the page is unchanged", async () => {
      const pageBefore = await stored();
      await sectionButton("Steps").click();
      const textarea = page.locator(".wiki-section-editor-text");
      await textarea.waitFor({ timeout: 10_000 });
      try {
        await page.locator(".wiki-section-editor-suggest input[type=checkbox]").check();
        await textarea.fill("## Steps\n\nA step suggested from a phone.\n\n```\n## not a heading\n```\n\n");
        await page.locator('.wiki-section-editor-suggest input[aria-label="Summary of the suggestion"]').fill("Phone suggestion");
        await page.locator(".wiki-section-editor-primary", { hasText: "Suggest" }).click();
        await page.waitForSelector(".wiki-section-editor", { state: "detached", timeout: 20_000 });
      } finally {
        await leaveSectionEditor();
      }
      assert((await stored()) === pageBefore, "suggesting changed the page");

      // Posting may already have opened the comments; open them if not.
      await page.waitForTimeout(500);
      if (!(await page.locator(".powerwiki-comments").count())) {
        const barComments = page.locator(".powerwiki-bottom-bar .powerwiki-bar-comments");
        await ((await barComments.count()) ? barComments : page.locator('[aria-label="Show comments"]').first()).click();
      }
      const card = page
        .locator(".powerwiki-comments .powerwiki-comment-thread", { hasText: "Phone suggestion" })
        .locator(".powerwiki-suggestion-card");
      try {
        await card.waitFor({ timeout: 15_000 });
        await card.locator(".powerwiki-compact-diff ins").first().waitFor({ timeout: 15_000 });
      } finally {
        if (await page.locator(".powerwiki-comments").count()) {
          await page.locator(".powerwiki-comments .powerwiki-sidecar-close").click();
        }
      }
    });

    await test("at 390px a section save that collides with someone else's merges both after review", async () => {
      await sectionButton("Steps").click();
      const textarea = page.locator(".wiki-section-editor-text");
      await textarea.waitFor({ timeout: 10_000 });
      try {
        await textarea.fill("## Steps\n\nMine: a step changed on a phone.\n\n```\n## not a heading\n```\n\n");
        await page.evaluate(async (target) => {
          const current = await window.powerWikiSandbox.pageContent(target);
          await window.powerWikiSandbox.saveAsSomeoneElse(target, current.replace("Intro paragraph.", "Theirs: intro changed elsewhere."));
        }, SECTION_PAGE);
        await page.locator(".wiki-section-editor-primary", { hasText: "Save" }).click();
        const review = page.locator(".wiki-merge-review-dialog");
        await review.waitFor({ timeout: 20_000 });
        await review.locator("button", { hasText: "Save merged" }).click();
        await page.waitForSelector(".wiki-editor-shell, .wiki-section-editor", { state: "detached", timeout: 30_000 });
      } finally {
        if (await page.locator(".wiki-editor-shell").count()) {
          page.once("dialog", (dialog) => void dialog.accept());
          await page.locator(".wiki-editor-toolbar-actions button", { hasText: "Cancel" }).click();
        }
        await leaveSectionEditor();
      }
      const saved = await stored();
      assert(
        saved.includes("Mine: a step changed on a phone.") && saved.includes("Theirs: intro changed elsewhere."),
        `the stored page does not hold both changes: ${JSON.stringify(saved.slice(0, 200))}`
      );
    });

    await test("at 1400px headings have no edit button", async () => {
      await page.setViewportSize({ width: 1400, height: 900 });
      await page.waitForSelector('.powerwiki-shell[data-layout="wide"]', { timeout: 10_000 });
      await page.waitForTimeout(200);
      assert((await page.locator(".markdown-preview .powerwiki-section-edit").count()) === 0, "a wide layout shows section buttons");
    });

    await test("the phone editing tab threw no errors", async () => {
      assert(errors.length === 0, errors.slice(0, 3).join(" | "));
    });
  } finally {
    await page.close();
  }
}

async function openPageAnyLayout(page, label, expectedPath) {
  const toggle = page.locator(".powerwiki-bottom-bar .powerwiki-bar-pages");
  if (await toggle.count()) {
    await toggle.click();
    await page.waitForSelector(".powerwiki-nav.drawer.open", { timeout: 10_000 });
  }
  await openPage(page, label, expectedPath);
  if (await toggle.count()) {
    await page.waitForSelector(".powerwiki-nav.drawer:not(.open)", { timeout: 10_000 });
  }
}

async function assertNoSidewaysScroll(page) {
  const [scrollWidth, clientWidth] = await page.evaluate(() => [
    document.documentElement.scrollWidth,
    document.documentElement.clientWidth,
  ]);
  assert(scrollWidth <= clientWidth, `the page scrolls sideways: ${scrollWidth}px of content in ${clientWidth}px`);
}

async function assertLayoutSound(page, viewport) {
  await assertNoSidewaysScroll(page);
  const header = await page.locator(".powerwiki-header").boundingBox();
  assert(header.height <= viewport.maxHeader, `the header is ${header.height}px tall (limit ${viewport.maxHeader})`);

  if (viewport.layout === "narrow") {
    // The header has no search of its own on a phone: it is on the bottom bar.
    assert((await page.locator(".powerwiki-bottom-bar .powerwiki-bar-search").count()) === 1, "the bottom bar has no Search");
    assert((await page.locator(".powerwiki-nav-toggle, .powerwiki-header-search-toggle").count()) === 0, "the header kept its ☰ or search icon");
  }
  const title = await page.locator(".powerwiki-header-title h1").boundingBox();
  const search = viewport.layout === "narrow" ? undefined : await page
    .locator(".powerwiki-header-search, .powerwiki-header-search-toggle")
    .first()
    .boundingBox();
  const overlaps =
    search &&
    title.x < search.x + search.width &&
    search.x < title.x + title.width &&
    title.y < search.y + search.height &&
    search.y < title.y + title.height;
  assert(!overlaps, `search overlaps the title: ${JSON.stringify({ search, title })}`);

  if (viewport.layout === "narrow") {
    const content = await page.locator(".powerwiki-content").boundingBox();
    assert(content.width >= 300, `the page is only ${content.width}px wide`);
    // A wide table scrolls; it must not squeeze its columns to a letter a line.
    const narrowest = await page.evaluate(() =>
      Math.min(
        // A table shown as cards (AB#1980) has no columns to squeeze.
        ...[...document.querySelectorAll('.markdown-preview table:not(.powerwiki-query-table table):not([data-pw-view="cards"]) :is(th, td)')].map(
          (cell) => cell.getBoundingClientRect().width
        )
      )
    );
    assert(narrowest >= 60, `a table column is squeezed to ${Math.round(narrowest)}px`);
  }
}

/** A page link in the tree, by its visible label. */
function treeLink(page, label) {
  return page.locator(".wiki-page-tree-link").filter({ hasText: label }).first();
}

/** Expands a parent node if it is not already expanded. */
async function expandTree(page, label) {
  const row = page.locator(".wiki-page-tree-row").filter({ hasText: label }).first();
  const toggle = row.locator(".wiki-page-tree-toggle");
  if ((await toggle.getAttribute("aria-label"))?.startsWith("Expand")) {
    await toggle.click();
  }
  await page.waitForTimeout(200);
}

/**
 * Clicks a page in the tree and waits for the content area to actually show it.
 *
 * Expands the parent first if the page is not on screen: saving reloads a
 * folder's children, which can collapse it, and the test is about navigation
 * rather than about what the tree happened to have expanded.
 */
async function openPage(page, label, expectedPath) {
  const link = treeLink(page, label);
  if ((await link.count()) === 0) {
    const parent = expectedPath.split("/").filter(Boolean).slice(-2, -1)[0];
    if (parent) {
      await expandTree(page, parent);
    }
  }
  await link.click({ timeout: 20_000 });
  await page.waitForFunction(
    (target) =>
      document.querySelector(".powerwiki-content")?.getAttribute("data-powerwiki-page-path") ===
      target,
    expectedPath,
    { timeout: 20_000 }
  );
}

/**
 * Opens the page-actions menu and clicks an entry.
 *
 * Reports the entries it *did* find when the one asked for is missing — a bare
 * click timeout tells you nothing about whether the menu failed to open or the
 * label changed.
 */
async function clickMenuItem(page, label) {
  await openHeaderMenu(page);
  const items = page.locator('[role="menu"] [role="menuitem"]');
  const labels = await items.allInnerTexts();
  const index = labels.findIndex((text) => text.includes(label));
  if (index < 0) {
    throw new Error(`no "${label}" entry; the menu offered: ${labels.join(" | ")}`);
  }
  await items.nth(index).click();
}

async function openHeaderMenu(page) {
  if (await page.locator('[role="menu"]').count()) {
    return;
  }
  await page.locator(".powerwiki-header-menu-button").click();
  await page.waitForSelector('[role="menu"]', { timeout: 10_000 });
}

/** The menu closes on a pointerdown outside it, which is how a user dismisses it. */
async function closeHeaderMenu(page) {
  // The title, not the corner of its box, where a breadcrumb may be.
  await page.locator(".powerwiki-header-title h1").click({ position: { x: 5, y: 5 } });
  await page.waitForSelector('[role="menu"]', { state: "detached", timeout: 10_000 });
}

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

/** Serves dist/ and media/ exactly as the development loop does. */
function startServer() {
  const server = spawn(
    process.execPath,
    [path.join(REPO_ROOT, "tools", "serve", "serve.mjs"), "--port", String(PORT)],
    { cwd: REPO_ROOT, stdio: ["ignore", "pipe", "pipe"] }
  );

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("the sandbox server did not start")), 20_000);
    const ready = () => {
      clearTimeout(timer);
      resolve(server);
    };
    server.stdout.on("data", (chunk) => {
      if (String(chunk).includes(String(PORT))) {
        ready();
      }
    });
    server.on("error", reject);
    // Some versions print nothing useful; poll as a fallback.
    const poll = setInterval(async () => {
      try {
        const response = await fetch(`${BASE}/dist/sandbox.html`);
        if (response.ok) {
          clearInterval(poll);
          ready();
        }
      } catch {
        // Not up yet.
      }
    }, 300);
    server.on("exit", () => clearInterval(poll));
  });
}

/**
 * Chromium, preferring the Playwright-managed build.
 *
 * This box deliberately has no system Chrome (see the note in `tools/pw/`), and
 * a version-namespaced Playwright build is what several projects can share
 * without fighting over one apt-managed browser.
 */
async function launchBrowser(extraArgs = []) {
  const options = { headless: HEADLESS, args: ["--no-sandbox", "--disable-gpu", ...extraArgs] };
  // An installed browser instead, e.g. PW_E2E_CHANNEL=msedge where the
  // Playwright build cannot run.
  if (CHANNEL) {
    options.channel = CHANNEL;
  }
  try {
    return await chromium.launch(options);
  } catch (error) {
    throw new Error(
      `Could not launch Chromium: ${error.message}\n` +
        "Run `npx playwright install chromium` (not `install chrome`, which is a global apt install)."
    );
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
