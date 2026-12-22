// The speed budget for the first readable page (AB#1983), measured against a
// published build with the network and CPU throttled to a mid-range phone on
// a fast 4G connection. Part of pw:verify; also runs on its own:
//
//   PW_EXTENSION=powerwiki-canary node tools/pw/speedBudget.mjs
//
// What is measured: from the start of the top-level navigation to the moment
// the extension frame first has the page's text in its preview (an init
// script in the frame records it with a MutationObserver, so polling adds no
// delay). Cold is a first visit: the browser cache and PowerWiki's own kept
// wiki list and tree are cleared first. Warm is the next visit, with both.
// Each figure is the median of PW_SPEED_RUNS runs (default 3).
//
// How it is judged: each median is reported as an INFO line against its
// budget, and the check fails only when a median is over budget by more than
// the margin, because a throttled run on a shared organisation still varies
// by several hundred milliseconds. The budget and why it is what it is are in
// docs/testing-layers.md ("The speed budget").
//
// The browser is launched with --disable-site-isolation-trials so the
// extension frame shares the page's renderer: the throttling below is applied
// to the page's target, and a cross-origin frame in a process of its own would
// escape it. That matches a typical Android phone, which does not isolate
// sites per process either.
import { pathToFileURL } from "node:url";

import { browserRequestContext, COLLECTION_URL, HUB, launch, openWikiPage, PROJECT, sleep } from "./lib.mjs";

export const SPEED_BUDGET = {
  /** Fast 4G, as Chrome DevTools defines it. */
  network: { downloadKbps: 9000, uploadKbps: 1500, latencyMs: 150 },
  cpuSlowdown: 4,
  /** First readable text, in milliseconds. */
  budgetMs: { cold: 5000, warm: 3000 },
  /** A median fails only when it is over budget by more than this share. */
  margin: 0.3,
};

/** A Pixel 7, as the phone pass in verify.mjs emulates it. */
const PHONE = { width: 412, height: 839 };
const PHONE_USER_AGENT =
  "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36";
const FIRST_TEXT_TIMEOUT_MS = 60000;

// Runs in every frame. Only the PowerWiki frame ever has a preview with text,
// so only it records anything.
const FIRST_TEXT_PROBE = () => {
  const record = () => {
    if (window.__pwFirstText) {
      return true;
    }
    const preview = document.querySelector(".powerwiki-content .markdown-preview");
    if (!preview || (preview.textContent ?? "").trim().length < 20) {
      return false;
    }
    window.__pwFirstText = {
      at: Date.now(),
      title: document.querySelector(".powerwiki-header-title h1")?.textContent?.trim() ?? "",
    };
    return true;
  };
  const shell = () => {
    if (!window.__pwShellAt && document.querySelector(".powerwiki-shell")) {
      window.__pwShellAt = Date.now();
    }
  };
  const observer = new MutationObserver(() => {
    shell();
    if (record()) {
      observer.disconnect();
    }
  });
  const start = () => observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
  if (document.documentElement) {
    start();
  } else {
    document.addEventListener("DOMContentLoaded", start, { once: true });
  }
};

function routeHash(pagePath) {
  return "#" + pagePath.split("/").map((segment) => encodeURIComponent(segment)).join("/");
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/** The deepest page of the wiki the hub opens by default, at most five levels down. */
async function findDeepPage(page) {
  if (process.env.PW_SPEED_DEEP_PAGE) {
    return process.env.PW_SPEED_DEEP_PAGE;
  }
  const api = browserRequestContext(page).request;
  const wikis = (await (await api.get(`${COLLECTION_URL}/${PROJECT}/_apis/wiki/wikis?api-version=7.1`)).json()).value ?? [];
  const wiki = wikis[0];
  if (!wiki) {
    return undefined;
  }
  const tree = await (
    await api.get(
      `${COLLECTION_URL}/${PROJECT}/_apis/wiki/wikis/${encodeURIComponent(wiki.id)}/pages?path=/&recursionLevel=full&api-version=7.1`
    )
  ).json();
  const paths = [];
  const collect = (node) => {
    for (const child of node.subPages ?? []) {
      paths.push(child.path);
      collect(child);
    }
  };
  collect(tree);
  const depth = (path) => path.split("/").filter(Boolean).length;
  // Not a page an earlier verify run may have left behind.
  const candidates = paths.filter((path) => depth(path) <= 5 && !/PW[A-Z][A-Za-z]*\d{6,}/.test(path));
  candidates.sort((a, b) => depth(b) - depth(a) || a.localeCompare(b));
  return candidates[0];
}

async function readProbe(page) {
  for (const frame of page.frames()) {
    const found = await frame
      .evaluate(() => {
        if (!window.__pwFirstText) {
          return null;
        }
        // The REST calls the frame made before its first text, for the INFO
        // line: where the time between the shell and the text went.
        const calls = performance
          .getEntriesByType("resource")
          .filter((entry) => /\/_apis\//.test(entry.name))
          .map((entry) => ({
            start: Math.round(performance.timeOrigin + entry.startTime),
            end: Math.round(performance.timeOrigin + entry.responseEnd),
          }))
          .filter((call) => call.start <= window.__pwFirstText.at);
        return {
          ...window.__pwFirstText,
          shellAt: window.__pwShellAt,
          firstApiAt: calls.length ? Math.min(...calls.map((call) => call.start)) : undefined,
          apiCalls: calls.length,
          // The header names the page a render after its text appears.
          title: document.querySelector(".powerwiki-header-title h1")?.textContent?.trim() ?? "",
        };
      })
      .catch(() => null);
    if (found) {
      return { ...found, frame };
    }
  }
  return null;
}

async function clearKeptNavigation(page) {
  for (const frame of page.frames()) {
    await frame
      .evaluate(() => {
        for (const key of Object.keys(localStorage)) {
          if (key.startsWith("powerwiki:navigation:")) {
            localStorage.removeItem(key);
          }
        }
      })
      .catch(() => {});
  }
}

/** One timed visit: from navigation start to the page's first text. */
async function timeVisit(page, cdp, hash, kind) {
  if (kind === "cold") {
    await clearKeptNavigation(page);
  }
  await page.goto("about:blank");
  if (kind === "cold") {
    await cdp.send("Network.clearBrowserCache");
  }
  const started = Date.now();
  await page.goto(HUB + hash, { waitUntil: "commit" });
  const deadline = started + FIRST_TEXT_TIMEOUT_MS;
  let probe = null;
  while (!probe && Date.now() < deadline) {
    await sleep(100);
    probe = await readProbe(page);
  }
  if (!probe) {
    throw new Error(`no page text within ${FIRST_TEXT_TIMEOUT_MS / 1000}s`);
  }
  // The header follows the text by a render; wait for it before judging which
  // page opened (this does not change the time measured).
  let title = probe.title;
  for (let tries = 0; (title === "" || title === "Loading wiki") && tries < 50; tries += 1) {
    await sleep(100);
    title = await probe.frame
      .evaluate(() => document.querySelector(".powerwiki-header-title h1")?.textContent?.trim() ?? "")
      .catch(() => title);
  }
  return {
    firstText: probe.at - started,
    shell: probe.shellAt ? probe.shellAt - started : undefined,
    firstApi: probe.firstApiAt ? probe.firstApiAt - started : undefined,
    apiCalls: probe.apiCalls,
    title,
  };
}

/**
 * Measures the budget's pages and reports through `check` (verify's PASS/FAIL
 * line), with INFO lines for every figure.
 */
export async function runSpeedBudget({ check, headless = process.env.PW_HEADED !== "1" } = {}) {
  const runs = Math.max(1, Number(process.env.PW_SPEED_RUNS ?? 3) || 3);
  const { context, page } = await launch({ headless, extraArgs: ["--disable-site-isolation-trials"] });
  let cdp;
  try {
    await context.addInitScript(FIRST_TEXT_PROBE);
    // Signed in and on the hub before anything is timed (openWikiPage waits
    // out, or completes, a sign-in).
    await openWikiPage(page, "#/Home");
    let ready = null;
    for (let waited = 0; !ready && waited < 60; waited += 1) {
      ready = await readProbe(page);
      await sleep(1000);
    }
    if (!ready) {
      throw new Error("the hub did not show Home's text");
    }
    const deep = await findDeepPage(page).catch(() => undefined);

    cdp = await context.newCDPSession(page);
    await cdp.send("Network.enable");
    await cdp.send("Emulation.setUserAgentOverride", {
      userAgent: PHONE_USER_AGENT,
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
    await page.setViewportSize(PHONE);
    const { network, cpuSlowdown } = SPEED_BUDGET;
    await cdp.send("Network.emulateNetworkConditions", {
      offline: false,
      latency: network.latencyMs,
      downloadThroughput: (network.downloadKbps * 1000) / 8,
      uploadThroughput: (network.uploadKbps * 1000) / 8,
    });
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: cpuSlowdown });
    console.log(
      `INFO: speed: ${network.downloadKbps / 1000} Mbps down, ${network.uploadKbps / 1000} Mbps up, ` +
        `${network.latencyMs} ms RTT, CPU x${cpuSlowdown}, ${PHONE.width}x${PHONE.height} phone; median of ${runs}`
    );

    const targets = [{ label: "Home", path: "/Home" }];
    if (deep && deep !== "/Home") {
      targets.push({ label: `${deep.split("/").filter(Boolean).length} levels deep`, path: deep });
    } else {
      console.log("INFO: speed: no deeper page found; measuring Home only");
    }

    for (const target of targets) {
      const expectedTitle = target.path.split("/").filter(Boolean).at(-1) ?? "Home";
      const results = { cold: [], warm: [] };
      for (let run = 0; run < runs; run += 1) {
        for (const kind of ["cold", "warm"]) {
          const result = await timeVisit(page, cdp, routeHash(target.path), kind);
          if (result.title && result.title !== expectedTitle) {
            check(false, `speed ${target.label} ${kind}: opened "${result.title}" instead of "${expectedTitle}"`);
          }
          results[kind].push(result);
          console.log(
            `INFO: speed: ${target.label} ${kind} run ${run + 1}: first text ${result.firstText} ms` +
              (result.shell !== undefined ? `, shell ${result.shell} ms` : "") +
              (result.firstApi !== undefined ? `, first REST call ${result.firstApi} ms` : "") +
              `, ${result.apiCalls} REST call(s) before the text`
          );
        }
      }
      for (const kind of ["cold", "warm"]) {
        const value = median(results[kind].map((result) => result.firstText));
        const budget = SPEED_BUDGET.budgetMs[kind];
        const limit = Math.round(budget * (1 + SPEED_BUDGET.margin));
        const shell = median(results[kind].map((result) => result.shell ?? 0));
        console.log(
          `INFO: speed: ${target.label} ${kind}: first text ${value} ms (shell ${shell} ms); ` +
            `budget ${budget} ms, fails over ${limit} ms` +
            (value > budget ? ` - OVER BUDGET by ${value - budget} ms` : "")
        );
        check(value <= limit, `speed: ${target.label} ${kind} first text in ${value} ms (budget ${budget} ms + ${SPEED_BUDGET.margin * 100}%)`);
      }
    }
  } finally {
    await cdp?.send("Emulation.setCPUThrottlingRate", { rate: 1 }).catch(() => {});
    await cdp?.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }).catch(() => {});
    await cdp?.send("Emulation.setUserAgentOverride", { userAgent: "" }).catch(() => {});
    await cdp?.send("Emulation.setTouchEmulationEnabled", { enabled: false }).catch(() => {});
    await cdp?.detach().catch(() => {});
    await page.setViewportSize({ width: 1600, height: 1000 }).catch(() => {});
    await context.close().catch(() => {});
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let failed = 0;
  const check = (condition, message) => {
    console.log(`${condition ? "PASS" : "FAIL"}: ${message}`);
    if (!condition) {
      failed += 1;
    }
  };
  try {
    await runSpeedBudget({ check });
  } catch (error) {
    check(false, `speed budget could not run: ${error.message}`);
  }
  process.exitCode = failed === 0 ? 0 : 1;
}
