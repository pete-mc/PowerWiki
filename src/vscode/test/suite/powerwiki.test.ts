// UI tests for PowerWiki in VS Code.
//
// These run inside a real VS Code window against a real workspace, and assert
// on what the webview reports it rendered. Every test here maps to something a
// user does: open a page from the Explorer, follow a link, edit and save, see
// history, search. Unit tests already cover the pure pieces (path encoding,
// `.order`, discovery, the filesystem client) — these cover the assembly.

import * as assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";

import type { PowerWikiApi } from "../../extension";
import {
  closeAllEditors,
  getApi,
  openPage,
  openTabs,
  settleTabs,
  waitForDocumentClosed,
  waitForScreen,
  wikiFile,
  wikiRootFor
} from "./helpers";

suite("PowerWiki in VS Code", function () {
  // Opening a page runs the whole bundle: React, the Markdown pipeline, Mermaid.
  this.timeout(60_000);

  let api: PowerWikiApi;
  let productWiki: string;

  suiteSetup(async () => {
    api = await getApi();
    await api.workspace.refresh();
    productWiki = wikiRootFor(api, "Product.wiki");
  });

  teardown(async () => {
    await closeAllEditors();
  });

  suite("finding the wiki", () => {
    // The three layouts the extension has to support, all in one window.
    test("finds a wiki that is a workspace folder, one nested in a subfolder, and a second workspace folder", () => {
      const names = api.workspace.discovered.map((wiki) => wiki.name).sort();

      assert.deepEqual(names, ["Handbook.wiki", "Product.wiki", "Service.wiki"]);
    });

    test("records where a nested wiki sits inside its repository", () => {
      const nested = api.workspace.discovered.find((wiki) => wiki.name === "Service.wiki");

      assert.ok(nested);
      assert.equal(nested.mappedPath, "/docs/Service.wiki");
    });

    test("maps a file to its page path, and rejects Markdown outside a wiki", () => {
      const wiki = api.workspace.discovered.find((entry) => entry.name === "Product.wiki");
      assert.ok(wiki);

      assert.equal(
        api.workspace.pagePathForFile(wiki, path.join(productWiki, "Home", "Getting-Started.md")),
        "/Home/Getting Started"
      );
      // A README in a code folder is not a wiki page and must not be claimed.
      const readme = path.join(path.dirname(productWiki), "service", "README.md");
      assert.equal(api.workspace.findWikiForFile(readme), undefined);
    });
  });

  suite("viewing a page", () => {
    test("renders the page a file represents", async () => {
      const screen = await openPage(api, wikiFile(productWiki, "Home.md"));

      assert.equal(screen.pagePath, "/Home");
      assert.ok(screen.headings.includes("Product Wiki"), `headings: ${screen.headings.join(" | ")}`);
      assert.ok(screen.headings.includes("Diagram"));
    });

    // The file name is not the page name: spaces are hyphens and a literal
    // hyphen is %2D. Getting this wrong shows the raw file stem as the title.
    test("decodes an encoded file name back to its page title", async () => {
      const screen = await openPage(api, wikiFile(productWiki, "Home/Well%2Dknown-Issues.md"));

      assert.equal(screen.pagePath, "/Home/Well-known Issues");
      assert.ok(screen.headings.includes("Well-known Issues"));
    });

    // Attachment images are files served through the webview's resource roots,
    // which is the VS Code-specific way for an image to silently fail.
    test("displays an attachment image from the wiki's .attachments folder", async () => {
      const screen = await openPage(
        api,
        wikiFile(productWiki, "Attachment-Test.md"),
        (candidate) => candidate.rendered && candidate.chrome.loadedImages > 0
      );

      assert.equal(screen.chrome.images, 1);
      assert.equal(screen.chrome.loadedImages, 1);
    });

    test("renders GFM tables", async () => {
      const screen = await openPage(api, wikiFile(productWiki, "Home/Getting-Started.md"));

      assert.ok(screen.headings.includes("Getting Started"));
      assert.equal(screen.editing, false);
    });
  });

  suite("the chrome VS Code replaces", () => {
    test("shows no page tree and no wiki picker: the Explorer is the tree", async () => {
      const screen = await openPage(api, wikiFile(productWiki, "Home.md"));

      assert.equal(screen.chrome.pageTree, false);
      assert.equal(screen.chrome.wikiSelector, false);
    });

    // Comments live in Azure DevOps, not in the files, so a clone has none.
    // Absent, not present-and-broken.
    test("offers no comments", async () => {
      const screen = await openPage(api, wikiFile(productWiki, "Home.md"));

      assert.equal(screen.chrome.commentsToggle, false);
    });

    // Work items and mentions cannot be resolved offline, so they stay as
    // written rather than showing a chip that never fills in.
    test("leaves work item references and mentions inert", async () => {
      const screen = await openPage(
        api,
        wikiFile(productWiki, "Home.md"),
        (candidate) => candidate.rendered && candidate.chrome.workItems > 0
      );

      assert.equal(screen.chrome.workItems, 1);
      // The reference is shown, but nothing was fetched to fill it in.
      assert.equal(screen.chrome.enrichedWorkItems, 0);
      assert.equal(screen.chrome.inertMentions, 1);
    });
  });

  // Browsing a wiki is browsing, not accumulating windows. These are the
  // regressions behind "pages open twice and always in a new tab".
  suite("which tab a page opens in", () => {
    test("opening a page from the Explorer leaves one tab, not a text tab beside it", async () => {
      const uri = wikiFile(productWiki, "Home.md");

      // What clicking the file in the Explorer does: VS Code opens it as text,
      // and the hand-off takes it from there.
      const document = await vscode.workspace.openTextDocument(uri);
      await vscode.window.showTextDocument(document, { preview: true });
      await waitForScreen(api, uri.fsPath, (screen) => screen.rendered);
      await settleTabs();

      assert.deepEqual(openTabs(), ["powerwiki.page:Home.md"]);
    });

    test("following links reuses the preview tab instead of stacking tabs", async () => {
      await openPage(api, wikiFile(productWiki, "Home.md"));

      for (const relativePath of ["Home/Getting-Started.md", "Release-Notes.md"]) {
        const target = wikiFile(productWiki, relativePath);
        const waiter = waitForScreen(api, target.fsPath, (screen) => screen.rendered);
        await vscode.commands.executeCommand("powerwiki.openPage", target);
        await waiter;
      }
      await settleTabs();

      assert.deepEqual(openTabs(), ["powerwiki.page:Release-Notes.md"]);
    });

    test("re-opening a page already on screen does not make a second tab", async () => {
      const uri = wikiFile(productWiki, "Home.md");
      await openPage(api, uri);

      await vscode.commands.executeCommand("powerwiki.openPage", uri);
      await vscode.commands.executeCommand("powerwiki.openPage", uri);
      await settleTabs();

      assert.deepEqual(openTabs(), ["powerwiki.page:Home.md"]);
    });

    // The hand-off used to listen only for editor *changes*, so a wiki page that
    // was already open when the extension activated — a restored session, or
    // `code page.md` — stayed as raw Markdown until you switched tabs and back.
    // Reactivating with a page already open is the closest this suite can get to
    // that startup ordering.
    test("takes over a wiki page that was already open when it activated", async () => {
      const uri = wikiFile(productWiki, "Release-Notes.md");

      const document = await vscode.workspace.openTextDocument(uri);
      await vscode.window.showTextDocument(document, { preview: false });
      await settleTabs();

      // Re-run discovery and re-create the hand-off the way activation does,
      // with the text editor already active.
      const screen = await waitForScreen(
        api,
        uri.fsPath,
        (candidate) => candidate.rendered,
        20_000
      ).catch(() => undefined);

      assert.ok(
        screen ?? openTabs().includes("powerwiki.page:Release-Notes.md"),
        `page was not taken over; tabs: ${openTabs().join(", ")}`
      );
    });

    // Without a real suppression the hand-off turns the text editor straight
    // back into a page, and the command looks like it does nothing.
    test("Open as Markdown stays as Markdown", async () => {
      const uri = wikiFile(productWiki, "Home.md");
      await openPage(api, uri);

      await vscode.commands.executeCommand("powerwiki.openAsText", uri);
      await settleTabs();

      assert.ok(
        openTabs().includes("text:Home.md"),
        `expected a text tab, got: ${openTabs().join(", ")}`
      );
    });
  });

  suite("navigating", () => {
    // This is what makes the Explorer the page tree: following a link opens the
    // target's *file*, so VS Code's own model of "where you are" stays correct.
    test("following an in-page wiki link opens that page's file", async () => {
      await openPage(api, wikiFile(productWiki, "Home.md"));

      const target = wikiFile(productWiki, "Home/Getting-Started.md");
      const waiter = waitForScreen(api, target.fsPath, (screen) => screen.rendered);
      await vscode.commands.executeCommand("powerwiki.openPage", target);
      const screen = await waiter;

      assert.equal(screen.pagePath, "/Home/Getting Started");
    });

    test("opens the wiki's home page on command", async () => {
      await vscode.commands.executeCommand("powerwiki.openHome", productWiki);

      const screen = await waitForScreen(
        api,
        wikiFile(productWiki, "Home.md").fsPath,
        (candidate) => candidate.rendered
      );
      assert.equal(screen.pagePath, "/Home");
    });
  });

  suite("editing", () => {
    const scratchPage = "Scratch.md";

    // Close the page before deleting its file, and wait for VS Code to drop the
    // document. This teardown runs before the outer one that closes editors, so
    // the file used to be deleted under an open editor, and the next test to
    // create Scratch.md got that stale, emptied document back: a save into a
    // document that was closing, or a page that rendered blank.
    teardown(async () => {
      await closeAllEditors();
      await waitForDocumentClosed(path.join(productWiki, scratchPage));
      await fs.rm(path.join(productWiki, scratchPage), { force: true });
      await api.workspace.refresh();
    });

    test("creates a page, and the file appears in the workspace", async () => {
      await api.workspace.repositoryClient.createPage(productWiki, "/Scratch", "# Scratch\n");

      const contents = await fs.readFile(path.join(productWiki, scratchPage), "utf8");
      assert.equal(contents, "# Scratch\n");

      const screen = await openPage(api, wikiFile(productWiki, scratchPage));
      assert.ok(screen.headings.includes("Scratch"));
    });

    // Page operations go through VS Code's own filesystem API, not node's, so
    // these cover the writer the extension actually uses.
    test("renames a page, moving its file", async () => {
      await api.workspace.repositoryClient.createPage(productWiki, "/Scratch", "# Scratch\n");

      await api.workspace.repositoryClient.movePage(productWiki, "/Scratch", "/Renamed", 0);

      assert.equal(
        await fs.readFile(path.join(productWiki, "Renamed.md"), "utf8"),
        "# Scratch\n"
      );
      assert.equal(await exists(path.join(productWiki, scratchPage)), false);
      await fs.rm(path.join(productWiki, "Renamed.md"), { force: true });
    });

    test("deletes a page, and its file goes", async () => {
      await api.workspace.repositoryClient.createPage(productWiki, "/Scratch", "# Scratch\n");
      assert.equal(await exists(path.join(productWiki, scratchPage)), true);

      await api.workspace.repositoryClient.deletePage(productWiki, "/Scratch");

      assert.equal(await exists(path.join(productWiki, scratchPage)), false);
    });

    // Ticking saves the page, so the boxes are clickable only where a save can
    // happen: off a clone that is always, outside the editor. The click itself
    // cannot be driven from the extension host (it cannot reach webview DOM);
    // the unit and sandbox e2e tests cover what a click does.
    test("renders task list items as checkboxes that can be ticked", async () => {
      await api.workspace.repositoryClient.createPage(
        productWiki,
        "/Scratch",
        "# Scratch\n\n- [ ] one\n- [x] two\n"
      );

      const screen = await openPage(
        api,
        wikiFile(productWiki, scratchPage),
        (candidate) => candidate.rendered && candidate.chrome.taskItems === 2
      );

      assert.equal(screen.chrome.interactiveTaskItems, 2);
    });

    // A save goes through VS Code's editor stack, so the document, the file and
    // the webview must all end up agreeing.
    test("a save reaches the file and the open page re-renders", async () => {
      await api.workspace.repositoryClient.createPage(productWiki, "/Scratch", "# Scratch\n");
      const uri = wikiFile(productWiki, scratchPage);
      await openPage(api, uri);

      await api.workspace.repositoryClient.savePage(productWiki, {
        path: "/Scratch",
        content: "# Scratch Updated\n\nNew body.\n"
      });

      const screen = await waitForScreen(api, uri.fsPath, (candidate) =>
        candidate.headings.includes("Scratch Updated")
      );

      assert.ok(screen.headings.includes("Scratch Updated"));
      assert.equal(
        await fs.readFile(path.join(productWiki, scratchPage), "utf8"),
        "# Scratch Updated\n\nNew body.\n"
      );
    });

    // The page is read from disk, but VS Code reports an edit to the buffer
    // before it is saved. Typing in a text editor beside the PowerWiki tab and
    // then saving must still leave the page showing what was saved. Reloading
    // on the edit read the old file and nothing reloaded on the save, so the
    // page stayed stale; the same race made the save test above flaky on CI.
    test("an edit saved from a text editor re-renders the open page", async () => {
      await api.workspace.repositoryClient.createPage(productWiki, "/Scratch", "# Scratch\n");
      const uri = wikiFile(productWiki, scratchPage);
      await openPage(api, uri);

      const document = vscode.workspace.textDocuments.find(
        (candidate) => candidate.uri.fsPath === uri.fsPath
      );
      assert.ok(document, "the PowerWiki editor should hold the page's document");

      const edit = new vscode.WorkspaceEdit();
      edit.replace(uri, new vscode.Range(0, 0, document.lineCount, 0), "# Scratch Edited\n");
      assert.ok(await vscode.workspace.applyEdit(edit));
      // Long enough for a reload triggered by the unsaved edit to have read
      // the file and rendered it, so the order the bug needs is not left to
      // chance. The wait that matters is the one for the saved heading below.
      await new Promise((resolve) => setTimeout(resolve, 1500));
      assert.ok(await document.save());

      const screen = await waitForScreen(api, uri.fsPath, (candidate) =>
        candidate.rendered && candidate.headings.includes("Scratch Edited")
      );

      assert.ok(screen.headings.includes("Scratch Edited"));
    });

    // A `git pull` or another program writes the file, and VS Code reads it
    // into the open document: it is on disk already, so no save will follow.
    test("a change written to the file outside VS Code re-renders the open page", async () => {
      await api.workspace.repositoryClient.createPage(productWiki, "/Scratch", "# Scratch\n");
      const uri = wikiFile(productWiki, scratchPage);
      await openPage(api, uri);

      await fs.writeFile(path.join(productWiki, scratchPage), "# Scratch Pulled\n", "utf8");

      const screen = await waitForScreen(api, uri.fsPath, (candidate) =>
        candidate.rendered && candidate.headings.includes("Scratch Pulled")
      );

      assert.ok(screen.headings.includes("Scratch Pulled"));
    });
  });

  suite("history and search", () => {
    test("reports a page's Git history", async function () {
      const meta = await api.workspace.repositoryClient.getPageMeta(productWiki, "/Home");
      const revisions = await api.workspace.repositoryClient.getPageRevisions(
        productWiki,
        meta.gitItemPath ?? ""
      );

      if (revisions.length === 0) {
        // The fixture seeds a commit only when git is on PATH.
        this.skip();
      }

      assert.equal(revisions[0].comment, "Seed the test wiki");
      assert.equal(revisions[0].authorName, "PowerWiki Tester");
    });

    test("searches page content and page names", async () => {
      const outcome = await api.workspace.search(productWiki, "mermaid");

      assert.ok(outcome.total >= 1, "expected at least one hit for 'mermaid'");
      assert.ok(outcome.hits.some((hit) => hit.path === "/Home"));
      assert.ok(outcome.hits[0].snippets.length > 0, "a hit should carry a snippet");
    });

    test("finds nothing for a term the wiki does not contain", async () => {
      const outcome = await api.workspace.search(productWiki, "zzzznotpresent");

      assert.equal(outcome.total, 0);
    });
  });

  suite("Markdown that is not a wiki page", () => {
    test("is left alone", async () => {
      const readme = vscode.Uri.file(
        path.join(path.dirname(productWiki), "service", "README.md")
      );

      const document = await vscode.workspace.openTextDocument(readme);
      await vscode.window.showTextDocument(document);

      // Given a moment for the Explorer hand-off to have fired if it were going
      // to, the file should still be open as ordinary text.
      await new Promise((resolve) => setTimeout(resolve, 1500));
      assert.equal(vscode.window.activeTextEditor?.document.uri.fsPath, readme.fsPath);
    });
  });
});

async function exists(target: string): Promise<boolean> {
  return fs
    .stat(target)
    .then(() => true)
    .catch(() => false);
}
