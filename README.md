# PowerWiki

[![CI](https://github.com/pete-mc/PowerWiki/actions/workflows/ci.yml/badge.svg)](https://github.com/pete-mc/PowerWiki/actions/workflows/ci.yml)
[![Azure DevOps](https://img.shields.io/badge/Azure%20DevOps-PowerWiki-0078d4)](https://marketplace.visualstudio.com/items?itemName=dataversepowertools.powerwiki)
[![VS Code](https://img.shields.io/badge/VS%20Code-ADO%20PowerWiki-007acc)](https://marketplace.visualstudio.com/items?itemName=dataversepowertools.powerwiki-vscode)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

PowerWiki is an Azure DevOps extension that adds a **Power Wiki** menu experience alongside the default Azure DevOps Wiki while continuing to use the standard Azure DevOps Wiki repositories as the source of truth.

The goal is feature parity with the built-in Azure DevOps Wiki, plus modern Markdown and Mermaid rendering that can track current upstream capabilities instead of being limited to the renderer versions embedded in Azure DevOps. Users should be able to choose either the standard Wiki experience or the Power Wiki experience.

## Objectives

- Provide an alternate Power Wiki screen inside Azure DevOps without removing the default Wiki.
- Read from and write to the existing Azure DevOps Wiki Git repositories.
- Preserve expected Azure DevOps Wiki workflows, including browsing pages, page hierarchy, editing, previewing, saving, comments, history-oriented workflows, links, attachments, and search where extension APIs allow it.
- Render Markdown with a current CommonMark/GFM-compatible pipeline.
- Render Mermaid diagrams with a current Mermaid runtime.
- Follow Azure DevOps light, dark, and custom themes without requiring a separate PowerWiki theme setting.
- Keep repository content portable by storing normal Markdown files and wiki assets rather than introducing a proprietary page format.

## Non-Goals

- Replacing Azure DevOps Wiki storage.
- Removing or hiding the default Azure DevOps Wiki experience.
- Forking wiki content into a separate service.
- Requiring teams to migrate away from their existing Azure DevOps Wiki repositories.
- Adding syntax that cannot degrade gracefully when viewed in the standard Azure DevOps Wiki.

## Architecture

PowerWiki is built as an Azure DevOps web extension that contributes an additional Power Wiki menu item and screen. The extension authenticates through Azure DevOps extension mechanisms and interacts with the existing project wiki repositories through Azure DevOps REST APIs, Wiki APIs, Git APIs, Comments APIs, and Work Item Tracking APIs.

The renderer is isolated behind a clear boundary so Markdown and Mermaid dependencies can be upgraded without rewriting wiki navigation, editing, or persistence code.

The current implementation follows the Microsoft Azure DevOps web extension structure with:

- `vss-extension.json` as the root extension manifest.
- `azure-devops-extension-sdk` for host initialization.
- `azure-devops-extension-api` for Azure DevOps service clients.
- Webpack and TypeScript for a production-style bundled hub page.
- React for the wiki screen shell.
- Monaco Editor for Markdown editing.
- Markdown and Mermaid rendering isolated under `src/rendering`.

The manifest contributes Power Wiki as a project-level hub group and also under the Azure DevOps project Overview menu. It intentionally does not replace or hide the default Azure DevOps Wiki, so teams can choose either experience.

### Two hosts

The same UI also runs as a **VS Code extension** (`vscode/`) against a cloned wiki
repository, with no Azure DevOps connection at all. Both hosts render the same
React app; everything host-specific sits behind one interface,
`WikiHost` (`src/host/WikiHost.ts`), which the Azure DevOps hub, VS Code, and the
local sandbox each implement. Nothing under `src/app/`, `src/rendering/`, or
`src/export/` imports a host SDK, so a feature is written once and appears in
both. See [`vscode/README.md`](vscode/README.md) for what a local clone can and
cannot do, and `AGENTS.md` for the boundary rules.

### Permissions

The extension requests these scopes in `vss-extension.json`:

- `vso.wiki_write` — read and write wiki pages, page moves, and comments.
- `vso.work` — read work items and saved queries for inline badges, embedded query tables, query charts, work item trees and dashboard tiles.
- `vso.code` — read the wiki's backing Git repository. This is used to read each page's last commit so the byline can show who last edited the page and when, and to list a repository's pull requests in a dashboard's pull requests widget (read-only); adding it requires a one-time re-authorization by an organization administrator.

## Getting Started

Prerequisites:

- Node.js 24.15 or later.
- npm.
- An Azure DevOps organization for testing.
- Access to the `dataversepowertools` publisher — **only** needed to publish to the Marketplace. Building, testing, and contributing require none of it.

Install dependencies:

```bash
npm install
```

The manifest uses the `dataversepowertools` publisher and the shared Dataverse PowerTools PNG logo asset from `media/logo_new.png`.

## Build and Test

Run TypeScript validation:

```bash
npm run typecheck
```

Build the extension assets into `dist/`:

```bash
npm run build
```

Run the test suite (TypeScript validation + Vitest unit tests):

```bash
npm test
```

`npm test` runs `tsc --noEmit` followed by the Vitest unit tests. The unit tests
(`npm run test:unit`) cover the Markdown rendering pipeline and Azure Boards
plugins with fixtures under `src/rendering/*.test.ts`, plus the shell error
boundary, so CommonMark/GFM and Mermaid upgrades stay deliberate.

For end-to-end verification against the published extension inside Azure DevOps,
use the Playwright harness (`npm run pw:verify`) — see `tools/pw/README.md` and
the "Verifying in the browser" section of `AGENTS.md`.

To run the UI locally with no Azure DevOps organization at all — no install, no
sign-in — use `npm run dev:sandbox`, which serves the whole interface against an
in-memory wiki at <http://localhost:3000/dist/sandbox.html>. See "Testing before
release" in `AGENTS.md` for how that fits alongside the private dev and canary
builds used before a public release.

Create a VSIX package:

```bash
npm run package:vsix
```

The package command uses `tfx-cli` and `vss-extension.json`, matching the Microsoft Azure DevOps extension packaging flow.

## Current Functionality

The current implementation provides a working Power Wiki experience:

- Initializes inside Azure DevOps using the extension SDK.
- Loads the current project context.
- Lists available project wikis through the Azure DevOps Wiki client.
- Lists wiki pages and builds a navigable, collapsible page tree with lazy-loaded children.
- Supports URL hash deep links and browser back/forward navigation for wiki pages.
- Links between wiki pages, heading permalinks and "Open in new window" use absolute dev.azure.com URLs, so they work in a new tab or when copied. Shareable links also carry the page in a `?route=` query parameter, because Azure DevOps sign-in drops the `#` part of a URL; PowerWiki reads it on load and removes it.
- Searches the wiki from the page-tree rail: page titles match locally as you type, and page content comes from the same Azure DevOps Search service the built-in wiki uses. When an organization's index is still building, that service answers a valid query with zero results and a reason code — PowerWiki shows the reason rather than reporting that nothing matched.
- Loads selected page Markdown from the standard Azure DevOps Wiki backing store.
- Renders Markdown through the PowerWiki Markdown pipeline.
- Renders named Markdown footnotes (`[^note]` and `[^note]: ...`) with links to the notes and back. The editor toolbar can insert a new footnote or reference an existing one in Code, Split Code, and Rich Text modes. Rich Text displays and edits existing footnotes. Newly inserted notes can be edited after switching away from and back to Rich Text. The footnote editor accepts Markdown. Switching editing modes resets the Rich Text undo history. Word exports include links between footnote references and notes. In the built-in Wiki on Azure DevOps Server and Services, footnote syntax appears as literal text.
- Renders Mermaid diagrams through the bundled Mermaid 13 runtime, including standard fenced blocks and Azure DevOps `::: mermaid` blocks. Diagrams follow the Azure DevOps light or dark theme and keep the dagre layout, so existing pages do not re-flow. A diagram can opt in to the ELK layout (`config: { layout: elk }`) or the hand-drawn look (`look: handDrawn`) in its own front matter, and `$$…$$` in a label is typeset as maths; each of these downloads its engine only when a diagram uses it. Mermaid 13 draws every label as SVG text: `<br>`, `<b>`, `<i>` and Markdown strings format the label, while other HTML tags in a label are shown as written. Mermaid 13 has no `neo` look; a diagram that asks for it is drawn in the standard style. Diagrams look different from the built-in wiki's older Mermaid, but the stored Markdown is unchanged.
- Renders inline work item references such as `#1234` as Azure Boards badges that open the native work item form.
- Renders embedded saved query tables written as `:::query-table <query-id>` with the closing `:::` on the next line (the form the built-in wiki reads), with a native Azure DevOps query link when hosted by Azure DevOps Services.
- Renders saved queries as pie or bar charts written as `::: query-chart <query-id> type=pie groupBy=System.State :::`, counted in the browser and drawn through Mermaid, so they follow the theme, zoom, and export to Word and PDF. See [Query charts](#query-charts).
- Draws a work item and its children as a live diagram written as `::: workitem-tree 1234 depth=2 :::`, through Mermaid, with each work item opening its form. See [Work item trees](#work-item-trees).
- Opens a Monaco-powered Markdown editor from the page actions menu and saves page content back through the Azure DevOps Wiki API with ETag-based concurrency.
- Provides editor formatting helpers for headings, emphasis, code, lists, links, and starter Mermaid diagrams.
- Creates new pages, opens them directly in edit mode, deletes pages, moves pages, and supports drag-and-drop tree reordering through Azure DevOps Wiki page APIs.
- Resolves relative wiki images and Azure DevOps-hosted image URLs back to the wiki Git repository item API.
- Shows the last known page edit author/date from Git history when available.
- Lists and adds page comments through the Azure DevOps comments APIs, with replies and **Resolve**, and **comments on selected text**: select a passage in the page view, choose **Comment**, and the passage stays highlighted with its thread in the comments panel. They are ordinary wiki page comments. See [Anchored comments](#anchored-comments).
- **Suggested edits**: anyone who can comment can propose a change from the page menu (**Suggest edit**) or a text selection. The editor opens in suggestion mode and the change is posted as a comment holding a diff; whoever edits the page sees it side by side and can **Apply** (merged with later changes, reviewed, then saved) or **Dismiss** it. See [Suggested edits](#suggested-edits).
- Page history from Git commits with a side-by-side Monaco diff and restore-through-edit. History follows renames, so a page's revisions from before it was renamed stay visible and restorable (see [Page history across renames](#page-history-across-renames)).
- Follow/unfollow pages via Azure DevOps notification subscriptions (same contract as the built-in wiki).
- Attachment management: browse and insert existing attachments with image previews.
- Inbound-link updates on page rename/move, with a preview/confirm dialog.
- Word (.docx) and PDF export: single page or an ordered multi-page set, with native Word heading styles, native Word math (OMML), Mermaid images, query tables, query charts, work item trees, and embedded HTML. The Word path rasterizes each diagram through a canvas; PDF/print embeds the SVG directly.
- Word export through a customer's own template, chosen per export or stored once per wiki. See [Word export templates](#word-export-templates).
- A **Power Wiki** tab on the work item form listing that item's linked wiki pages, with full rendering, editing, linking and unlinking. In the other direction, a **Linked work items** panel on the page byline lists the work items that link to the page. See [Power Wiki on the work item form](#power-wiki-on-the-work-item-form).
- draw.io diagrams: draw one with the editor's **Diagram** button (or `/Diagram`), and reopen any stored diagram from the **Edit diagram** button — on hover in the preview, or in the zoom overlay's toolbar. See [draw.io diagrams](#drawio-diagrams).
- Editor power tools: slash-command palette, keyboard shortcuts, page-link and attachment pickers, autosave draft recovery, and in-context rich-text table editing.
- Paste from Word, Outlook, Google Docs, Confluence or a web page into the Markdown editor and get clean Markdown: headings, bold and italic, links, nested lists (including Word's numbered and bulleted paragraphs), tables, inline code and code blocks, with fonts, colours and Office markup stripped. A simple table becomes a GFM table with its first row as the header; a table whose cells hold lists or code blocks is kept as a plain HTML table. Images embedded in the clipboard upload as attachments; images Word and Outlook only reference as local files (`file:///`, `cid:`) cannot be read by the browser, so they are left out with a notice rather than written as broken links. Ctrl+Shift+V, a plain-text clipboard, text copied from a code editor, or a cursor inside a fenced code block still paste plain text. The rich text editor applies the same clean-up to Office and Google Docs HTML.
- Split view scrolls in step: the pane you scroll moves the other to the matching place, interpolating across tall blocks so a Mermaid diagram or a long table does not throw the alignment out.
- Resize images by dragging their handles in the rich text editor (GitHub #35). Corners keep the proportions, edges squash deliberately, and the size is written back as Azure DevOps' own `=WIDTHxHEIGHT` suffix, so the page still renders correctly in the built-in wiki.
- Resolves `@<identity-guid>` mentions to display names, matching the built-in wiki, and offers an **`@` picker** in both editors to write them. See [Mentions](#mentions).
- Supports the Azure DevOps image-size suffix, `![alt](image.png =500x250)`.
- Renders emoji shortcodes such as `:green_circle:` and `:tada:` — the full GitHub shortcode set, plus the emoji standardised since it was published (Unicode 15.1 and 16.0). ASCII emoticons (`:)`, `:/`) are deliberately not converted, so paths and ranges in technical pages stay as typed, and saving from the rich text editor keeps the shortcode in the file rather than replacing it with the character.
- Resizable page tree rail (drag its edge, double-click to reset), and an editor that fills the available height.
- Renders GFM task lists (`- [ ]` / `- [x]`) as checkboxes, and lets readers tick and untick them in the page view, in Azure DevOps and in VS Code. See [Task lists](#task-lists).
- Embeds YouTube, Loom, Figma and Power BI: a bare link to one of them on a line of its own shows as an embedded frame in the page view, with an "Open original" link beneath. The stored Markdown is just the link, so the built-in wiki shows it as a link. See [Embeds](#embeds).
- Merges instead of failing when someone else saved the page while you were editing it, in PowerWiki or in the built-in wiki. Edits to different parts of the page are combined and shown as a diff for review before anything is saved; overlapping edits are marked in the Markdown editor for you to resolve. See [Saving when someone else saved first](#saving-when-someone-else-saved-first).

## Task lists

Task list items are standard GitHub-flavoured Markdown — `- [ ] To do` and
`- [x] Done` — so pages stay exactly as the built-in wiki stores them; PowerWiki
adds no syntax.

Clicking a checkbox in the page view saves the page straight away. Only the
character between the brackets on that item's line changes; the rest of the
file is left byte-for-byte as it was. Each tick is an ordinary page save, so it
appears in the page's history like any other edit.

- **Concurrency.** The save carries the version the page was shown at (the same
  ETag check the editor uses), and PowerWiki re-reads the page first. If the
  page changed since it was shown, nothing is overwritten: the latest version is
  loaded and a message says the tick was not saved.
- **Permissions.** PowerWiki has no way to ask in advance whether you may edit a
  page without an extra extension scope, so the checkboxes are clickable
  wherever **Edit page** is offered. If Azure DevOps refuses the save, the
  checkbox is put back and the reason is shown.
- **While editing,** the editor's preview shows the checkboxes read-only, so a
  click there cannot save behind your back. Word exports show them as ☐ and ☒.

## Anchored comments

Select text in the page view and a **Comment** button appears beside it. What you
write is posted as an ordinary Azure DevOps wiki page comment — no new
permission and no storage of PowerWiki's own — and the passage is highlighted on
the page. Clicking a highlight opens its thread; clicking a thread's quote in
the comments panel scrolls to the passage and flashes it.

- **What is stored.** The comment's text is readable Markdown: the passage as a
  blockquote, then your comment, then one line that tells PowerWiki where the
  passage is:

  ```markdown
  > the deployment runs nightly

  Is this still true after the move to the new cluster?

  [pw-anchor]: # "eyJ2IjoxLCJleGFjdCI6InRoZSBkZXBsb3ltZW50IHJ1bnMgbmlnaHRseSJ9"
  ```

  The last line is a Markdown *link reference definition* that nothing refers
  to, which CommonMark renders as nothing. It holds the selected text, up to 32
  characters either side of it, the nearest heading, and the page version, as
  base64url JSON (in the spirit of the W3C Web Annotation `TextQuoteSelector`).
  PowerWiki hides the line and the quote it already shows above the thread.
- **In the built-in wiki** the comment appears with the quote and your text.
  The anchor line is expected to be invisible there too, because the comment is
  rendered as Markdown; if a renderer ever shows it, it reads as a short
  bracketed line at the end of the comment and nothing else is affected. The
  built-in wiki does not highlight the passage.
- **After the page is edited,** PowerWiki looks for the passage again: the exact
  text with its surroundings, then the exact text where it occurs once (or the
  occurrence that fits best), then a close match under the same heading, so a
  lightly reworded passage keeps its comment. If the passage has gone, the
  thread is listed under **Detached comments** instead of being lost. A
  selection inside a table or a Mermaid diagram comments on the whole table or
  diagram.
- **Replies and Resolve.** Threads take replies, and **Resolve** sets the
  comment's state (Active / Resolved) through the same comments API. Resolved
  threads collapse under **Resolved** and their highlights disappear; **Reopen**
  brings them back. Azure DevOps lets only a comment's creator change its
  state, so **Resolve** and **Reopen** appear only on threads you started
  (where the host cannot say who you are, they appear on every thread and the
  service decides). Should the service still refuse, PowerWiki says so on that
  thread alone.
- Comments on a page as a whole work as before. Highlighting uses the browser's
  CSS Custom Highlight API; where it is missing the threads still work from the
  panel without the highlight. Very long selections are stored up to 1,000
  characters. VS Code has no comments (they are Azure DevOps service state, not
  files), so none of this appears there.

## Suggested edits

Anyone who can comment on a page can suggest a change to it, and anyone who can
edit it applies or dismisses the suggestion. There is no new permission and no
storage of PowerWiki's own: a suggestion is an ordinary page comment.

- **Suggesting.** Choose **Suggest edit** in the page menu, or select text and
  choose **Suggest edit** beside **Comment**. The Markdown editor opens in
  *suggestion mode*: it is labelled as such, takes a one-line summary, and its
  button is **Submit suggestion**. Nothing is saved to the page. Submitting
  posts a comment anchored to the selected text (or to the first passage the
  change touches), so it is highlighted like any anchored comment.
- **What is stored, and how it reads in the built-in wiki.** The comment is
  readable Markdown: the summary, then the change as a unified diff with two
  lines of context, then two hidden lines (Markdown link reference definitions,
  rendered as nothing):

  ````markdown
  **Suggested edit:** Install as a dev dependency

  ```diff
  @@ -12,4 +12,4 @@
   ## Install

  -npm install powerwiki
  +npm install --save-dev powerwiki

  ```

  [pw-anchor]: # "eyJ2IjoxLC…"
  [pw-suggestion]: # "eyJ2IjoxLC…"
  ````

  In the built-in wiki it is a comment with a diff, which anyone can read and
  apply by hand. `[pw-anchor]` is the anchor described under
  [Anchored comments](#anchored-comments); `[pw-suggestion]` records the page
  version the suggestion was made against and, when it fits, the whole page as
  suggested (base64url JSON).
- **Size.** A suggestion is stored in at most 20,000 characters. The whole
  suggested page is left out of the hidden line when it would not fit, and a
  change whose diff alone is larger than that is refused with a message: make
  it as an edit instead. Attachments are not used.
- **Reviewing.** In the comments panel a suggestion shows a **Suggested change**
  card: the summary and the change as a compact unified diff (removed lines
  tinted red, added lines green, the changed words highlighted, two dimmed lines
  of context). **View full diff** opens it in a large side-by-side diff (inline
  in a narrow window). **Apply** and **Dismiss** are on the card; replies work
  as on any thread.
- **Applying** never saves on its own. PowerWiki merges the suggestion with the
  page as it is now (a three-way merge, as when two saves collide; see
  [Saving when someone else saved first](#saving-when-someone-else-saved-first)),
  so changes saved since the suggestion are kept. A clean merge opens a review
  of the result against the saved page, and **Save page** saves it through the
  normal conditional save. Where the suggestion overlaps a later change, the
  editor opens with the conflicts marked, suggested text first, and saving is
  blocked until they are resolved. Once the page is saved the thread is
  answered **Applied**, and resolved if you made the suggestion.

  The merge needs the page as it was when the suggestion was made. PowerWiki
  rebuilds it by reversing the diff onto the stored suggested page, which needs
  no service call. For a page too large to store whole, it reads that version
  from the page's history where the version is a commit id, and otherwise
  applies the diff to the current page directly, matching its context; if the
  changed lines have since been rewritten, it says the suggestion cannot be
  applied automatically.
- **Dismissing** asks for an optional reason and answers the thread
  **Dismissed** (with the reason), resolving it if you made the suggestion.
- **Who resolves.** Only a comment's creator can resolve it in Azure DevOps, so
  applying or dismissing someone else's suggestion leaves it active in the
  service. PowerWiki treats a suggestion answered with exactly **Applied**,
  **Dismissed** or **Dismissed: *reason*** (by anyone) as settled: it moves
  under **Resolved** with an Applied or Dismissed label, loses its Apply and
  Dismiss buttons and its highlight on the page. Its author can still
  **Resolve** it properly.
- VS Code has no comments, so there are no suggestions there.

## Embeds

Paste a link on a line of its own and PowerWiki shows it as an embedded frame
in the page view. There is no new syntax: the page stores the link, and the
built-in wiki (and any other Markdown viewer) shows it as an ordinary link.

| Service | Links that embed | Embedded from |
| --- | --- | --- |
| YouTube | `youtube.com/watch?v=…`, `youtu.be/…`, `youtube.com/shorts/…` (a `t=` start time is kept) | `www.youtube-nocookie.com` (privacy-enhanced mode) |
| Loom | `loom.com/share/…` | `www.loom.com/embed/…` |
| Figma | `figma.com/file/…`, `/design/…`, `/proto/…`, `/board/…` | `embed.figma.com` |
| Power BI | `app.powerbi.com/groups/<workspace>/reports/<report>/…` and `app.powerbi.com/reportEmbed?reportId=…` | Power BI secure embed (`reportEmbed?…&autoAuth=true`) |

- **Only a bare link embeds:** a paragraph that is nothing but one `https://`
  link whose text is its own URL (pasted, `<https://…>`, or `[url](url)`). A
  link with its own text, or a URL inside a sentence, stays a link. Anything
  not on the list above stays a link.
- **Power BI asks the viewer to sign in.** PowerWiki passes no tokens: the
  frame is Power BI's own secure embed, and each viewer signs in to Power BI
  (allow the sign-in pop-up) and sees only what their own Power BI permissions,
  licence and row-level security allow. Figma and Loom likewise show private
  content only to viewers signed in to those services.
- **Frames are locked down.** Each is sandboxed with only what the service needs,
  loads lazily, and is allowed only for the exact embed hosts above; any other
  `<iframe>` written as raw HTML in a page is removed, as before.
- **Where embeds are not shown:** the editor's live preview shows an "Open
  original" link in place of the frame (a frame would reload on every
  keystroke), and Word and PDF exports show the same link with the service's
  name. In VS Code, links stay links: a webview cannot send the Referer YouTube
  requires, and Power BI's sign-in does not work inside desktop applications.
- The page view in Azure DevOps cannot make a frame full screen (the extension's
  iframe does not allow it), so a player's full-screen button may do nothing;
  "Open original" opens the service in a new tab.

## Saving when someone else saved first

Every save carries the version of the page the edit started from (the page's
ETag in Azure DevOps, a hash of the file in VS Code). If someone saved the page
in between — in PowerWiki, in the built-in wiki, or through the REST API — the
save is refused rather than overwriting their change, and PowerWiki merges the
two edits line by line against the version you started from:

- **Different parts of the page:** the edits are combined and a side-by-side
  diff shows the page as it is saved now against the merged result. **Save
  merged** saves it; **Back to editing** leaves the merged text in the editor.
  Nothing is saved without that review.
- **The same lines:** each overlapping block is written into the Markdown
  editor and highlighted, with your text above theirs:

  ```text
  <<<<<<< Your changes
  your version
  =======
  their version
  >>>>>>> Saved by someone else
  ```

  Keep the text you want, delete the marker lines, then save. Saving is blocked
  while any marker remains, and the editor switches out of Rich Text (which
  would rewrite the markers) until they are resolved. The next save is checked
  against the version you merged with, so a third save in between is merged
  the same way.
- **The same change on both sides:** there is nothing left to save, so the
  editor closes and says so.

Edits to adjacent lines count as overlapping, as they do in Git. The autosaved
draft keeps the version it started from, so restoring a draft after a reload
and saving it still merges rather than overwriting a newer page.

**Difference from the built-in wiki:** the built-in wiki does not merge — a
save over a newer version is refused and the edit has to be reapplied by hand —
so this flow is PowerWiki's own. What is stored is still ordinary Markdown, saved as one normal
page edit with the usual history.

## Built-in Wiki refresh behavior

PowerWiki and the built-in Wiki store pages in the same backing repository, but
the built-in Wiki can keep its page tree in its own browser cache. If a page is
added elsewhere, for example in PowerWiki in another tab or by another person,
someone with the built-in Wiki already open may need to refresh it to see the
new page. This also happens for pages added through the Azure DevOps REST API.
On Azure DevOps Server, this was also observed after switching between the two
Wiki hubs in one tab; on Services, the new page appeared when returning to the
built-in Wiki through the project menu.
PowerWiki cannot trigger this selectively: the native Wiki is a separate Azure
DevOps hub outside the extension iframe, and Azure DevOps provides no supported
page-tree cache-invalidation API.

## Word export templates

Word exports can carry a customer's own styling instead of PowerWiki's. Two
mechanisms, and which applies is decided by the template's contents rather than
by asking the user, because they deliver different amounts:

| Template contains | What you get |
| --- | --- |
| `{{PowerWikiContent}}` | The pages are patched into that spot in the real `.docx`, so its cover page, headers, footers and page setup survive around them |
| no marker | The template's `styles.xml` is applied to a generated document, so headings and body text adopt its fonts — its layout cannot come across |

Pick a template per export, or commit one to the wiki as
`/.attachments/powerwiki-template.docx` and every export from that project
offers it as the default.

The fallback is load-bearing rather than a nicety. `docx`'s `patchDocument`
does **not** fail on a template with no placeholder — it returns the template
with the content silently dropped, which would export a cover page and nothing
else. PowerWiki detects the placeholder itself first, stripping markup before
matching because Word splits a typed token across runs whenever formatting or a
spell-check boundary falls inside it.

## Power Wiki on the work item form

A `ms.vss-work-web.work-item-form-page` contribution puts a **Power Wiki** tab
beside Details, History and Links. It is a full page tab, so it gets the whole
form area — the same `WikiBrowser` as the hub, rendering and editing at full
size.

The only differences are declared as host capabilities: the rail lists the work
item's linked pages instead of the page tree (`linkedPages`), and the wiki
picker, full-text search, and VS Code hand-off are off.

Links are Azure DevOps' own — an `ArtifactLink` relation whose `attributes.name`
is `Wiki Page`, the same links the work item's Links tab shows. Note the URL
only *looks* slash-separated: everything after `vstfs:///Wiki/WikiPage/` is a
single URL-encoded `projectId/wikiId/pagePath`, so parsing must decode before
splitting or it breaks on the first nested page.

**This needs no additional scope.** Reading, adding and removing links go
through `IWorkItemFormService`, which acts on the open form as the signed-in user
rather than through the extension's REST token, so `vso.work` stays read-only and
no installed organization has to re-authorize. Adding and unlinking leave the
form dirty instead of saving, so an accidental change is discarded like any other
unsaved one. Unlinking hands back the relation objects the service reported
rather than rebuilding them: a rebuilt relation lacks whatever the service
attached to it and silently removes nothing.

**The tab must not write the browser's URL.** The host navigation service writes
the *top page's* URL, and Azure DevOps keeps an open work item dialog in that same
URL (`..._backlogs/backlog/<team>/Issues?workitem=601`). A hash written from the
tab is therefore a route change on the page the dialog belongs to, and it
dismisses the dialog — which presented as the work item closing at random.
`getNavigation()` returns `undefined` on this surface for that reason; see
`AGENTS.md` for the measurements.

**The tab cannot carry an icon.** `icon`/`iconName` work for hubs, menus and
toolbars, not for tab contributions, so the tab is text-only however the manifest
is written.

### The other direction: work items linked to a page

The hub shows the reverse view — a **Linked work items** count on the page byline
that opens a panel of the work items linking to that page.

Azure DevOps stores the relationship on the work item, so there is no wiki-side
index to read. The list comes from `ArtifactUriQuery`
(`queryWorkItemsForArtifactUris`), which resolves an artifact URI to the work
items referencing it. That is a read covered by the `vso.work` scope already
declared, so the reverse view costs no new permission either. The query matches
URIs case-insensitively and echoes back whatever casing it was sent, so
`workItemIdsForArtifactUri` looks the response up case-insensitively rather than
indexing it with the string it sent.

Open items sort first, newest first within each group; closed ones are dimmed and
sorted last. "Closed" is a state *category* (`Completed`, `Removed`), not a state
name, because every process names its states differently — and an item whose
category cannot be resolved counts as open rather than being buried.

It is deliberately read-only. Creating a link from the wiki side means writing to
the work item, which needs `vso.work_write` — a scope every installed
organization would have to re-consent to.

## Mentions

Azure DevOps stores an identity mention as `@<identity-guid>` and resolves the
display name at render time. PowerWiki reads and writes that same format, so a
mention is portable between the two wikis in both directions.

**Searching costs no scope.** Both the lookup and the search go through
`ms.vss-features.identity-service`, the contribution behind Azure DevOps' own
people picker. The host runs them in the parent frame under the signed-in user's
session, so the extension never needs `vso.identity` or `vso.graph` — asking for
either would park the extension in "Pending review" until every installed
organization's administrator re-approved it. The only difference between
resolving a mention and searching for one is the `queryTypeHint`: `"uid"` treats
the query as an identity id, omitting it treats it as a name.

**Two editors, one trigger.** `matchMentionTrigger` (`src/app/wiki/mentionTrigger.ts`)
decides what counts as a mention being typed, and both editors ask it, so the
Markdown and rich text modes cannot disagree about when the picker opens. It
requires an `@` at the start of a line or after whitespace, which is what stops
`someone@example.com` opening a picker, and it declines inside an unclosed code
span.

**Monaco ends a completion session on an empty answer.** The `@` picker searches
from the *first* character, which looks over-eager and is not a choice: a
provider that returns `{ suggestions: [] }` is not asked again for that session,
`incomplete: true` or not. A "wait until two characters" guard therefore kills
the trigger rather than deferring it — the provider was observed firing for `@`
and `@p` and never again. The result cache in `mentionCompletions.ts` is what
keeps searching-from-one-character from costing a request per keystroke.

**In the rich text editor a mention is atomic.** The chip carries
`contenteditable="false"`, because without it the caret can sit inside the span —
which is exactly where `Ctrl+End` lands when a mention ends the document — and
anything typed there joins the chip. The Turndown rule then writes the chip out
as its identity and the typed words are gone. `richTextTurndown.ts` is extracted
from the component and tested for this reason: every rule in it decides what gets
written back to the wiki file on save.

## Narrow windows and phones

PowerWiki lays itself out from its own width, not the browser window's, so the
same rules apply in an Azure DevOps tab beside its navigation, on a phone, and
in a narrow VS Code panel:

- **Wide (1100 px and up):** the page tree and the comments drawer sit beside
  the page.
- **Medium (760–1099 px):** the comments drawer opens over the page instead of
  squeezing it. The tree stays beside the page and can be collapsed; PowerWiki
  remembers that choice in the browser, like the tree's width. A breadcrumb
  above the title shows where the page sits; tap a step to open it.
- **Narrow (under 760 px):** one column, with a bar along the bottom within
  reach of a thumb: **Pages**, **Search**, **Comments** (where the host has
  comments) and **Edit**. The bar slides away while you scroll down and comes
  back when you scroll up. **Pages** opens a sheet with a box to find a page by
  name (and to pass the name to a full-text search), your **Favourites** and
  **Recent** pages, and the whole tree. Add or remove a favourite from the page
  menu (**⋮**). A long breadcrumb shortens to "… / parent / page"; tap **…** for
  the rest. Comments open as a full-width sheet. Nothing scrolls the page
  sideways: code blocks and query tables scroll inside themselves.

Favourites and Recent (the last 12 pages) are yours alone, kept per wiki: in
Azure DevOps in its extension data service, as user-scoped documents (no extra
permission is needed, and nothing is written to the wiki); in VS Code in the
workspace's state. A page deleted or renamed outside PowerWiki drops out of
both lists the next time the wiki's page list loads.

### Reading on a phone

In the narrow layout a page is set up for reading on a small screen. The wide
layout, Word and PDF export, and the stored Markdown are unchanged.

- **Text** is a little larger, with spacing and line length for a narrow
  screen, in the Azure DevOps theme's colours.
- **On this page**, above the page, lists its headings in a sheet (on a page
  with two or more). Choosing one scrolls to it and puts it in the address
  (`&anchor=`), so the link can be shared.
- **Wide tables** (more than three columns, or too wide for the screen) show
  as one card per row, each value beside its column's header. **Show as table**
  switches back. Query tables are left as tables and scroll inside themselves.
- **Diagrams** (Mermaid, query charts, work item tree diagrams, draw.io) fit
  the width. A tap opens one full screen inside PowerWiki, where you pinch to
  zoom and drag to pan; a swipe that starts on a diagram still scrolls the
  page.
- **Code blocks** scroll sideways inside themselves under a large **Copy**
  button. Where copying is blocked, the code is selected instead so you can
  use the phone's own Copy.

The PowerWiki version is shown at the foot of the page menu (**⋮**).

### Editing on a phone

Monaco, the full editor, handles touch selection badly, so on a phone each
heading in the page has a small pencil button. It opens just that section —
from the heading to the next heading of the same or a higher level — in a
plain text box, where touch selection, autocorrect and the keyboard's own
dictation work as usual. A toolbar above the keyboard has bold, italic, a
bulleted list, a task, a link, a heading (each tap goes one level deeper, then
back to plain text) and **Add photo**.

- **Saving** puts the section back into the page and saves it like any edit, so
  if someone else saved in the meantime the two are merged and shown for review
  (see [Saving when someone else saved first](#saving-when-someone-else-saved-first)).
  Nothing outside the section changes: the rest of the page is written back
  byte for byte, line endings included.
- **Suggest instead of saving** (where the host has comments) posts the change
  as a [suggested edit](#suggested-edits) rather than saving it.
- **Add photo** opens the camera where the phone offers it, and the file picker
  otherwise. The photo is shrunk on the phone to at most 2048 pixels on its long
  edge and stored as a JPEG; a small image (within that size and under 1 MB)
  goes up as it is, so a screenshot stays a PNG. It is uploaded to the wiki's
  attachments like any other image, and its link goes where the cursor was.
  Uploaded attachments cannot be deleted from the wiki, so take care what you
  choose.
- **Edit the whole page instead** continues in the full editor, keeping what
  you typed; the page menu's **Edit page** opens the full editor too.

The buttons appear in the narrow layout, and in the medium layout on a touch
screen (a phone on its side, a tablet). A heading inside a list or a quote, or
in YAML front matter at the top of the page, is part of the section around it
and has no button of its own.

### Reviewing and sharing from a phone

- **Needs your review** lists the open suggested edits and the comment threads
  waiting for you on the pages you read lately. Open it from the top of the
  **Pages** sheet, or from the page menu (**⋮**, which is also the bottom bar's
  **More**) in any width. Each entry has **Reply**, and a suggestion also has
  **Apply** and **Dismiss**. **Apply** opens the page and does exactly what
  **Apply** in the comments panel does: the change is merged with the page as
  it is saved now, shown for review, and saved only when you say so, with the
  same check that nobody saved in between.
  - *What is listed.* An open suggestion (not resolved, applied or dismissed),
    whoever wrote it. An ordinary thread that is still active and whose last
    comment, the first one or the latest reply, is not yours: once you reply,
    it drops off until someone answers you.
  - *Which pages.* Azure DevOps has no wiki-wide comments query, so PowerWiki
    asks page by page, and only about your **Recent** pages, then your
    **Favourites**, at most 15 pages and four at a time. A page deleted since
    is skipped; one whose comments cannot be read is named so you know the
    list may be incomplete. The list is read when you open it and when you
    press **Refresh**, never in the background.
  - VS Code has no comments, so the list is not offered there.
- **Comments** open as a sheet over the whole frame on a phone. Reply, Resolve
  (on threads you started, as everywhere) and the reactions below work there
  without leaving the page. While you type, the sheet stops above an on-screen
  keyboard that covers the page.
- **Like and heart.** Every comment has 👍 and ❤️ with their counts. They are
  Azure DevOps comment reactions, the same ones the built-in wiki keeps, set
  through the comments API under the permission PowerWiki already has. Tap
  again to take yours back.
- **Comment and Suggest edit on a selection** sit in a bar along the bottom on a
  phone, above the bottom bar, and above the on-screen keyboard while you write
  (PowerWiki follows the frame's `visualViewport`). A long-press selection
  offers them once it settles.
- **Share.** The page menu has **Share page…** where the browser lets
  PowerWiki open the phone's share sheet, and **Copy link** where it does not.
  Inside Azure DevOps it does not: Azure DevOps' frame does not allow
  `web-share` (measured), so on a phone you get **Copy link** and a "Link
  copied" note. The link carries the page in `?route=` as well as after `#`,
  so it still opens the page when the person who opens it has to sign in
  first.
- **Task lists.** On a phone each checkbox is a 40 px target, though the box
  drawn stays small. Ticking one saves the page exactly as on a wide screen.

## Theming

PowerWiki follows the active Azure DevOps theme. The extension styles the UI through `--pw-*` tokens in `src/app/styles.css`, which map to host variables such as `--background-color`, `--text-primary-color`, and `--communication-foreground`.

For components that need a binary theme decision, `src/app/themeMode.ts` infers light or dark mode from the luminance of the host CSS variables instead of matching specific theme names. That keeps built-in and custom Azure DevOps themes working. Monaco switches between `vs` and `vs-dark`, and Markdown preview re-renders Mermaid diagrams with the matching Mermaid light or dark theme when Azure DevOps raises theme change events.

## draw.io diagrams

PowerWiki can draw and edit [draw.io](https://www.drawio.com/) diagrams without
leaving the wiki. Create one with the **Diagram** button in the editor toolbar
(or the `/Diagram` slash command); reopen an existing one from the **Edit
diagram** button that appears when you hover it in the preview.

The **Maximize** button (⤢) in the editor dialog's title bar gives the canvas
the whole window. In the Azure DevOps hub it also switches Azure DevOps to its
full-screen mode, which hides the header and project navigation around
PowerWiki. **Restore** (or Esc) switches it back, and so does closing the
dialog. If Azure DevOps was already full screen, it stays that way. On a work
item's PowerWiki tab, the dialog fills only the tab.

### How diagrams are stored

A diagram is saved to the wiki's `.attachments` folder as
`<name>-<revision>.drawio.png` and referenced with ordinary Markdown:

```markdown
![System Architecture](/.attachments/System-Architecture-lk9f2abc1234.drawio.png)
```

That file is a real PNG carrying its own draw.io source in its metadata, which
is what lets one file serve every purpose: it renders in PowerWiki, in the
built-in Azure DevOps Wiki, and in Word/PDF exports, while still reopening as a
fully editable diagram. Nothing about the page is PowerWiki-specific — a wiki
that stops using PowerWiki keeps working pictures.

### Sharing one diagram across pages

Referencing the same diagram from several pages is supported, and editing it
from any of them updates all of them.

This works by rewriting references rather than by overwriting the file, because
the Azure DevOps wiki attachments API is **create-only**: a second PUT to an
existing name is rejected with "already exists. Please specify a new path", and
there is no update or delete endpoint. Doing better would need Git write access
(`vso.code_write`), a scope change that would force every organization to
re-approve the extension.

So each save writes a new revision and repoints every reference to it:

- The page open in the editor is updated in the draft buffer, so it is included
  in your own save rather than saved behind your back.
- Every other page that references the diagram is rewritten and saved through
  the normal wiki API (the same mechanism as inbound-link updates on rename),
  and the toolbar confirms how many pages changed.

Two consequences worth knowing:

- Editing a shared diagram commits to the other referencing pages, so it appears
  in their page history.
- Superseded revisions stay in `.attachments`. Azure DevOps never garbage-
  collects wiki attachments, and with no delete endpoint PowerWiki cannot either.

### Keeping revisions down

Since a superseded revision can never be removed, PowerWiki avoids writing one
it doesn't need: **saving a diagram you haven't changed writes nothing at all**
(re-exporting an untouched diagram reproduces the stored bytes exactly, so the
no-op is detected and the save is skipped). Only a real edit creates a file.

To prune superseded revisions you need Git write access, which the extension
deliberately does not request. Clone the wiki repository and delete them there:

```bash
git clone https://dev.azure.com/<org>/<project>/_git/<project>.wiki
```

### Privacy and network

The editor runs in an iframe on `embed.diagrams.net` and exchanges the diagram
over `postMessage`; diagram content is not uploaded to diagrams.net. The iframe
loads only while the editor dialog is open — viewing a page with diagrams on it
never contacts diagrams.net, because the stored diagram is just a PNG.

## Page history across renames

Azure DevOps' commits API has no `git log --follow`. Asking for a renamed page's
history returns only the rename commit and anything after it, and asking for the
old path returns nothing at all — the path no longer exists at the branch tip. A
renamed page therefore looked like it had no past, and older revisions could not
be restored.

PowerWiki reconstructs the full history. The rename commit records both halves
of the move:

```
changeType=rename                path=/After.md   sourceServerItem=/Before.md
changeType=delete, sourceRename  path=/Before.md
```

So when a path's own history runs out, `getPageRevisions` reads the rename off
its oldest commit, takes `sourceServerItem`, and continues under that path
*pinned to the rename commit's parent* — the last commit where the old path
still existed. It repeats for pages renamed more than once (capped, and
cycle-guarded).

Each revision carries the path that was valid at its own commit, which is what
lets restore read the right file: a pre-rename revision is fetched from the
pre-rename path. The decisions live in `src/wiki/renameHistory.ts` so they are
testable against fixtures, separate from the fetching.

Cost: pages that were never renamed pay nothing extra. Each rename hop adds two
requests, and only when the walk reaches the commit that performed it.

## Azure Boards Markdown Enhancements

PowerWiki adds read-only Azure Boards rendering on top of normal wiki Markdown:

```markdown
:::query-table 9a0fb95d-55b7-4fd3-af6b-30b8921ada61
:::
```

The closing `:::` must be on its own line: that is the form the built-in Azure DevOps wiki reads and writes. The built-in wiki cannot read the older one-line form `::: query-table <id> :::` that earlier PowerWiki versions wrote: it shows "Error occurred in fetching query results" and leaves out the rest of the page. PowerWiki writes query tables in the form the built-in wiki reads, and converts the older one-line form when you save a page (the MCP server's `create_page` and `update_page` do the same). It still renders both forms, and it never changes a page just because you opened it. Code blocks and the rest of the page are saved exactly as written.

The query table syntax runs the saved query by ID in the current project and renders up to 200 matching work items inside the page. The embedded table is PowerWiki UI because Azure DevOps does not expose the built-in query grid as a reusable extension control. The table includes a link to open the query in the native Azure DevOps query experience when a hosted organization URL can be built.

Inline work item references like `#1234` render as clickable badges in PowerWiki. Clicking a badge opens the native Azure DevOps work item form through the Work Item Tracking extension service.

In the built-in Azure DevOps Wiki, these remain readable as plain Markdown text rather than requiring a proprietary stored page format.

### Query charts

```markdown
::: query-chart 9a0fb95d-55b7-4fd3-af6b-30b8921ada61 type=pie groupBy=System.State :::
::: query-chart 9a0fb95d-55b7-4fd3-af6b-30b8921ada61 type=bar groupBy=System.AssignedTo title="Open bugs by owner" top=8 :::
```

A query chart runs the saved query, counts its work items by one field, and draws the counts as a Mermaid pie (`type=pie`, the default) or bar chart (`type=bar`). Because it is an ordinary Mermaid diagram, it follows the light or dark theme, opens in the zoom overlay, downloads as SVG, and exports to Word and PDF.

| Parameter | Default | Meaning |
| --- | --- | --- |
| `type` | `pie` | `pie` or `bar`. |
| `groupBy` | `System.State` | Field reference name to count by, such as `System.WorkItemType`, `System.AssignedTo` (counted by display name), `System.Tags` (each tag counted once per item) or any field, custom fields included. The field does not need to be a column of the query. |
| `title` | none | Chart title; quote it when it contains spaces. |
| `top` | `12` | Most slices or bars, from 2 to 50. Smaller groups are summed into one "Other" slice. |

Slices are ordered by count, then by name. A chart counts up to 1,000 work items and says so when the query returns more. Tree and "work items and direct links" queries count every work item they return, each once, and the note under the chart says which kind was counted. An unknown parameter or an invalid value shows an inline message on the page instead of a chart. The block form (`::: query-chart <query-id> ...` with a closing `:::` on a later line) works as it does for query tables.

Charts need only the `vso.work` read access query tables already use. In VS Code and the local sandbox, where there is no Azure Boards connection, a chart shows the same "unavailable" message as a query table. The built-in Azure DevOps Wiki does not know the directive and shows the line as plain text; unlike a query table, a chart has no built-in equivalent.

### Work item trees

```markdown
::: workitem-tree 1234 :::
::: workitem-tree 1234 depth=3 types="Feature,User Story" hideDone :::
::: workitem-tree 1234 layout=list :::
```

A work item tree draws a work item and its descendants over parent–child links as a Mermaid flowchart. Each box shows the work item type, id and title, coloured by its state category (Proposed, In Progress, Resolved, Completed, Removed) from the work item type's own state colours. Click a box, or tab to it and press Enter, to open the work item form. Being an ordinary Mermaid diagram, the tree follows the light or dark theme, opens in the zoom overlay, downloads as SVG, and exports to Word and PDF (as a picture, so the boxes there are not links).

| Parameter | Default | Meaning |
| --- | --- | --- |
| `depth` | `2` | Levels of children below the work item, from 1 to 5. |
| `types` | all types | Comma-separated work item type names to show; quote the list when a name has a space. |
| `hideDone` | off | Leaves out work items in the Completed or Removed state category. |
| `direction` | `auto` | `down` draws children under their parent; `right` draws them beside it, so siblings stack down the page. `auto` turns the tree on its side when one work item has more than 6 children drawn, or when its widest level would be too wide to read top-down. |
| `layout` | `diagram` | `list` shows the tree as an indented outline instead: type, id, title and a state chip in the state's colour, each level collapsible. Click an item, or move to it with the arrow keys and press Enter, to open it. |

On a phone (PowerWiki's narrow layout) a tree without a `layout` shows as the list, with **Show diagram** to switch; the diagram then has **Show list**. The choice lasts until the page is shown again. Outside the narrow layout a diagram is never shrunk below about 70% of its size to fit the page, so its labels stay readable: a wider one scrolls sideways inside its own frame (this applies to every Mermaid diagram). On a phone a diagram fits the width instead, and a tap opens it full screen to zoom (see [Reading on a phone](#reading-on-a-phone)). Word and PDF exports print the layout the directive names — a list as nested bullets with each work item's type, id, title and state — and otherwise the diagram.

`types` and `hideDone` keep an item that does not match when it leads to one that does, so a closed Feature with open Stories under it still connects them; the work item named in the directive is always shown. Only parent–child links are followed: related, predecessor/successor and other links are not drawn. At most 25 children are drawn under one work item (the rest are summed into a "+N more" box) and 150 work items in one diagram; the note under the diagram says when the tree is larger. Work items in other projects are labelled with their project. Work items the reader cannot see, or that were deleted, are left out with their children, and the note says how many. An unknown parameter or an invalid value shows an inline message on the page instead of a diagram; the block form (`::: workitem-tree <id> ...` with a closing `:::` on a later line) works as it does for query tables.

Trees need only the `vso.work` read access query tables already use: one work item link query, then the work items in batches of 200. In VS Code and the local sandbox, where there is no Azure Boards connection, a tree shows an "unavailable" message as query tables and charts do. The built-in Azure DevOps Wiki does not know the directive and shows the line as plain text; PowerWiki writes no fallback content into the page.

### Falling back in the built-in wiki

The `::: query-chart` and `::: workitem-tree` directives are PowerWiki only: the built-in Azure DevOps Wiki shows them as plain text. To keep the data on the page for readers of the built-in wiki, write an ordinary query table with a PowerWiki comment on the line directly above it:

```markdown
<!-- powerwiki: chart type=pie groupBy=System.State -->
:::query-table 9a0fb95d-55b7-4fd3-af6b-30b8921ada61
:::

<!-- powerwiki: tree layout=list hideDone -->
:::query-table be2a3b00-0fde-4d56-a66e-cc39ecd9d68f
:::
```

The built-in wiki hides the comment and renders the query table as usual. PowerWiki reads the comment and draws the query as a chart or a work item tree instead, with a **Show table** switch in its header (and **Show chart** or **Show tree** to switch back; the choice lasts until the page is shown again). Word and PDF exports print the chart or tree.

- `chart` takes the query chart parameters (`type`, `groupBy`, `title`, `top`).
- `tree` takes `types`, `hideDone`, `direction` and `layout`, as for a work item tree. The query must be a **tree query**: in Boards, Queries, New query, choose *Tree of work items* (parent–child links) and save it, then paste its id. The tree is drawn from the query's own results, so the query decides the depth, the filters and the order, and the built-in wiki shows the same query as an expandable tree grid. A query with several top-level work items is drawn under one box for the query. A flat query with a `tree` comment shows a message ("This query isn't a tree query: …") and the table.
- The comment must be alone on the line directly above the `:::query-table` line: with a blank line between them, or anywhere else, it does nothing in either wiki. A comment with an unknown kind or an invalid parameter shows an inline message above the table. Never put the options inside the `:::query-table` line itself: the built-in wiki then cannot read the query id.

The trade-offs: a chart or tree from a comment needs a saved query, and PowerWiki cannot create queries (it has read access to work items only), so a tree needs a tree query made in Boards first. The `::: workitem-tree` shortcut needs no query, but it, like `::: query-chart`, has no fallback in the built-in wiki. The slash command list offers both kinds: "Query chart (shows a table in the built-in wiki)" and "Work item tree from a tree query (shows a tree grid in the built-in wiki)" write the comment form; the entries labelled "PowerWiki only" write the directives.

### Dashboards

A page can be a dashboard: a grid of PowerWiki widgets with Markdown between them, which still shows its data in the built-in wiki. Azure DevOps dashboards themselves cannot be embedded (their pages refuse to load in a frame), and reading their definitions or widget data would need the `vso.dashboards`, `vso.build` or `vso.test` scopes, which PowerWiki does not request. So the widgets are PowerWiki's own, built from saved queries and repositories:

```markdown
## Sprint 42

<!-- powerwiki: dashboard columns=3 -->
<!-- powerwiki: tile title="Open bugs" warn=5 alert=10 -->
:::query-table 23e3e0e7-ce7f-4999-b313-2009a368c463
:::

<!-- powerwiki: chart type=pie groupBy=System.State span=2 -->
:::query-table 23e3e0e7-ce7f-4999-b313-2009a368c463
:::

The sprint ends on Friday. This paragraph is a text tile.

<!-- powerwiki: pullrequests repo="PowerWiki" status=active top=5 -->
[Pull requests in PowerWiki](https://dev.azure.com/contoso/Project/_git/PowerWiki/pullrequests)
<!-- powerwiki: end dashboard -->

https://dev.azure.com/contoso/Project/_dashboards/dashboard/6c1b5f3a-2d4e-4f7a-9b8c-0d1e2f3a4b5c
```

- **The grid.** `<!-- powerwiki: dashboard columns=N -->` (1 to 4 columns; 2 when left out), on its own line at the top level of the page, starts a grid. It runs until `<!-- powerwiki: end dashboard -->`, the next dashboard comment, or the next heading of the same or a higher level than the heading it sits under; a deeper heading stays inside as part of a text tile. With no heading above it, it runs to the end comment or the end of the page. A grid that is narrower than 720 pixels uses at most two columns, and one narrower than 480 pixels (a phone) uses one; it measures its own width, so this also applies in the editor's split preview.
- **Widgets.** Every query table in a grid is a widget, written as for [the fallback forms](#falling-back-in-the-built-in-wiki): a comment on the line directly above a two-line `:::query-table <id>` / `:::`. `chart` and `tree` draw the query; `table`, or no comment, keeps the table; `tile` shows the number of work items the query returns as one figure, with an optional `title` (the query's name otherwise) and `warn` and `alert` thresholds: at or above `warn` the tile is edged amber, at or above `alert` red. Tapping a tile opens the query in Boards, as the query table's **Open in Azure DevOps** link does. A tile runs the query once and counts the ids it returns (up to 20,000, shown as "20,000+" beyond that); it reads no work items. Any widget's comment can take `span=2` (up to `span=4`, never more than the grid's columns) to cover two columns.
- **Text tiles.** The Markdown between two widgets — paragraphs, lists, headings, images — becomes one text tile.
- **Pull requests.** `<!-- powerwiki: pullrequests repo="Name" status=active top=10 -->`, with a Markdown link to the repository's pull requests page on the next line, lists that repository's newest pull requests: title (linking to the pull request), number, author, age and its draft, review or closed state. `status` is `active` (the default), `completed`, `abandoned` or `all`; `top` is 1 to 50 (10 by default). It reads the repository in the current project and its pull requests through the Git REST API under `vso.code`, the scope the extension already holds; it never votes, comments or changes anything. The link stays visible while the list loads and when it cannot load. The widget works outside a grid too, as does a tile.
- **Dashboard link cards.** A link alone on its line to an Azure DevOps dashboard (`https://dev.azure.com/<organization>/<project>/_dashboards/dashboard/<id>`, the `*.visualstudio.com` form, or `/_dashboards/dashboard/<id>` relative to the current project) shows as a card with **Open dashboard**, titled with the link's own text or the project's name. It makes no API call. Write it absolute: the built-in wiki takes a link starting with `/` for a wiki page.

In the built-in wiki the comments are hidden, so a dashboard reads as its query tables, its text, the pull requests link and the dashboard link, one under another. Word and PDF exports print the tiles in order, one per block: a tile as its figure, a chart or tree as drawn, pull requests as the list. In VS Code and the local sandbox, which have no Azure Boards or Azure Repos connection, the widgets show the same "unavailable" messages as query tables and keep the grid; the sandbox answers from fake data when opened with `?fakeBoards=1`, which also adds a `/Dashboard` page. An unknown parameter or an invalid value shows an inline message in the widget, or above the grid for the dashboard comment.

The slash command list has **Insert dashboard**, **Query tile (shows a table in the built-in wiki)** and **Pull requests (shows a link in the built-in wiki)**. Pipeline and build status, test results, burndown and velocity are not offered: they would need scopes PowerWiki does not request.

### Identity mentions

Azure DevOps stores a mention as `@<identity-guid>` and resolves the name when it renders the page. PowerWiki does the same, so mentions read as `@Ada Lovelace` instead of a raw GUID, and group mentions drop the `[project]\` scope prefix the platform adds.

The lookup goes through the host's identity service contribution (`ms.vss-features.identity-service`, the service behind the Azure DevOps people picker) rather than the Identities or Graph REST APIs. The host performs it in the parent frame under the signed-in user's own session, so **PowerWiki does not request the `vso.identity` or `vso.graph` scope**. That matters operationally: adding a scope parks every installed copy of the extension at "Pending review" until an organization admin re-approves it.

An identity that cannot be resolved (a deleted user, or a host that does not expose the service) renders as a neutral `@unknown user` chip with the GUID on hover, never as the raw tag. The stored Markdown is never rewritten.

### Image size

PowerWiki supports the Azure DevOps [image-size syntax](https://learn.microsoft.com/en-us/azure/devops/project/wiki/markdown-guidance?view=azure-devops#image-size):

```markdown
![Image alt text](./image.png =500x250)
![Image alt text](./image.png =500x)
```

CommonMark expects a quoted title in that position, so stock markdown-it rejects the whole image and renders the author's Markdown as literal text. PowerWiki parses the suffix into `width`/`height` attributes ahead of the built-in image rule, using markdown-it's own link helpers so bracket nesting and `<...>` destinations keep working. Sizes survive the rich-text round trip and are honored by the Word export; images are capped at the column width so an oversized value cannot break the layout.

### Headings without a space

CommonMark requires a space after the hashes, so `#Overview` renders as a literal paragraph in the built-in Azure DevOps Wiki. PowerWiki also accepts the spaceless form (`#Overview`, `###Release notes`, levels one through six) and renders it as the matching heading, complete with anchor id and permalink.

The one exception is a hash run followed immediately by a digit: `#1234` stays an Azure Boards work item reference, because that shorthand is far more common in wiki text than a heading whose title starts with a number. Write `# 2024 roadmap` with the space when a heading really does begin with digits. This is an intentional difference from the built-in wiki — the stored Markdown is untouched, but a spaceless heading renders as a paragraph there.

## Project Structure

- `public/` contains static hub HTML copied into `dist/`.
- `src/extension/` contains Azure DevOps extension host initialization and entry points.
- `src/app/` contains the PowerWiki screen shell, page tree, editor, comments panel, and theme mode helper.
- `src/rendering/` contains Markdown, Mermaid, and sanitization boundaries.
- `src/drawio/` contains the draw.io embed protocol client, editor dialog, and diagram naming/reference rules.
- `src/wiki/` contains wiki repository/page/comment abstractions and Azure DevOps API access.
- `src/host/` contains the `WikiHost` interface both hosts implement, and the Azure DevOps implementation.
- `src/vscode/` contains the VS Code extension: wiki discovery, the filesystem/Git repository client, the custom editor, and the webview host.
- `vscode/` contains the VS Code extension manifest and its build output.
- `src/mcp/` contains the MCP server for AI assistants: connections, sign-in, the REST client and the tools. `mcp/` is its npm package.
- `src/workItems/` contains Azure Boards work item and query access used by Markdown enhancements.
- `vss-extension.json` defines the Azure DevOps extension metadata and contributions.
- `overview.md` provides Marketplace package details.

## Using PowerWiki in VS Code

PowerWiki also ships as **[ADO PowerWiki for VS Code](https://marketplace.visualstudio.com/items?itemName=dataversepowertools.powerwiki-vscode)**, which works
entirely off a cloned wiki repository — no sign-in, no PAT. The built-in Explorer
is the page tree.

```bash
code --install-extension dataversepowertools.powerwiki-vscode
```

Or build it from source:

```bash
npm run build:vscode      # bundle the extension and webview into vscode/dist
npm run package:vscode    # produce vscode/powerwiki-vscode.vsix
code --install-extension vscode/powerwiki-vscode.vsix
npm run test:vscode       # UI tests in a real VS Code window
```

It is published separately from the Azure DevOps extension, as
`dataversepowertools.powerwiki-vscode`, by pushing a **`vscode-v*`** tag — not a
`v*` tag, which releases the Azure DevOps hub extension. See `AGENTS.md` for the
tag and token rules.

Comments, follow, work item enrichment and `@mention` resolution need Azure
DevOps itself, so they are absent there rather than present and broken.
[`vscode/README.md`](vscode/README.md) has the details.

## Using PowerWiki with AI assistants

The **PowerWiki MCP server** (`powerwiki-mcp`) lets Claude, Copilot, Cursor and
other MCP clients read, search and safely edit Azure DevOps wikis across several
organizations, or a local clone. It can also preview and add Mermaid and draw.io
diagrams and export pages to Word or PDF, using PowerWiki's own rendering in a
headless browser. Agent skills and a Claude Code plugin come with it. It runs on
your machine; PATs go in the OS keychain. Setup, tools and limits: [`mcp/README.md`](mcp/README.md). Design:
[`docs/mcp-server-design.md`](docs/mcp-server-design.md).

```bash
npm run build:mcp
node mcp/dist/powerwiki-mcp.mjs auth add https://dev.azure.com/<organization> --project <project>
```

## Publishing

Publishing is maintainer-only: it needs the `dataversepowertools` publisher token, which is never stored in this repository. The repository is configured for that publisher and a public Marketplace listing. Before publishing a change, increment only the patch version in both `package.json` and `vss-extension.json`, then run:

```powershell
npm run build
$pat = (Get-Content C:\Users\peter\sources\repos\PowerWiki\ado.pat -Raw).Trim()
npx tfx-cli extension publish --manifest-globs vss-extension.json --token $pat
```

## Contributing

Contributions are welcome. Contributions should preserve the core principle of PowerWiki: Azure DevOps remains the wiki system of record, while this extension provides a more capable editing and rendering experience.

Before implementing a feature, compare it with the current Azure DevOps Wiki behavior and document any intentional differences.

See [CONTRIBUTING.md](CONTRIBUTING.md) for build, test, and pull request details, and `AGENTS.md` for the fuller architectural guide. You do not need Marketplace publisher access to develop or test PowerWiki — only `npm install` and Node.js 24.15+.

Bugs and feature requests belong in [GitHub Issues](https://github.com/pete-mc/PowerWiki/issues).

## License

PowerWiki is released under the [MIT License](LICENSE).
