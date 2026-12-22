# PowerWiki — a modern wiki for Azure DevOps

**The wiki you already have, the experience it deserves.** PowerWiki adds a Power Wiki hub next to the built-in Azure DevOps Wiki and reads and writes the *same* wiki Git repositories. No migration, no proprietary formats, no lock-in — turn it off tomorrow and your wiki is untouched.

![PowerWiki rendering a wiki page with work item badges, an embedded Azure Boards query table, a per-page byline, and a Mermaid diagram](https://dataversepowertools.gallerycdn.vsassets.io/extensions/dataversepowertools/powerwiki/1.2.3/1783171403078/media/screenshots/powerwiki-rendering.png)

> 💻 **Prefer to work in your editor?** [**ADO PowerWiki for VS Code**](https://marketplace.visualstudio.com/items?itemName=dataversepowertools.powerwiki-vscode)
> runs this same experience against a cloned wiki repository — no sign-in, no PAT —
> with the built-in Explorer as the page tree. Same rendering, same editors, same
> export. Use whichever suits the task; both read and write the same wiki Git
> repositories.

## New in 2.0

**Collaborate on the page, plan from the page, read it on your phone.**

- 💬 **Comment on the exact words.** Select text and comment on it: the passage stays highlighted, threads take replies, and whoever started a thread resolves it.
- ✏️ **Suggest an edit instead of making it.** Propose a change as a comment with a diff. Whoever edits the page **Applies** it through a merge review, or **Dismisses** it.
- 🔀 **No more "someone else saved first".** If a colleague saved while you were editing, PowerWiki merges the two edits and shows you the result before it saves. Overlapping lines are marked for you to resolve.
- ✅ **Tick task lists right on the page**, and **paste from Word, Outlook, Google Docs or a web page** as clean Markdown.
- 📊 **Wiki dashboards.** Query tiles with warning thresholds, pie and bar charts, work item trees, query tables and a repository's pull requests, in a grid between your own text.
- 🌳 **Query charts and work item trees.** Chart any saved query, or draw an Epic and everything under it, top-down, on its side, or as a list.
- 🛟 **It still reads in the built-in wiki.** Charts, trees and dashboards are written as ordinary query tables with a hidden PowerWiki comment, so readers of the built-in wiki still see the data.
- ▶️ **Embeds.** A YouTube, Loom, Figma or Power BI link on a line of its own plays in the page.
- 📱 **Made for phones and tablets.** A bottom bar within reach of your thumb, a Pages sheet with search, Favourites and Recent, larger type, tables as cards, full-screen diagrams with pinch zoom, section-by-section editing with **Add photo**, and a **Needs your review** list of suggestions and threads waiting for you. Pages also open faster: on a return visit the first text arrives in under 3 seconds on a mid-range phone.
- 🤖 **Use your wiki from AI assistants.** The PowerWiki MCP server (`npx powerwiki-mcp`) lets Claude, Copilot, Cursor and Codex read, search and safely edit your wiki. **⋮ › Use with AI assistants…** shows the setup for your organisation.

**Nothing new to approve.** 2.0 asks for exactly the same permissions as 1.x, and pages are still stored as plain Markdown in your wiki's Git repository.

![A PowerWiki dashboard with query tiles for open bugs and the sprint backlog, a text tile, a pie chart of bugs by state, and a list of active pull requests](https://raw.githubusercontent.com/pete-mc/PowerWiki/main/media/screenshots/powerwiki-dashboard.png)

## Why teams switch

- 🧜 **Today's Mermaid, today's Markdown.** Mermaid 13 (architecture, kanban, sankey, xy-chart, mindmap, timeline and more), GitHub-style callouts, KaTeX math, syntax-highlighted code, and every emoji shortcode (`:tada:` 🎉) — instead of the frozen renderers bundled with Azure DevOps.
- 📤 **Export to Word and PDF — in your own template.** Turn one page, or an ordered set of pages, into a real `.docx` carrying your corporate cover page, headers, footers and styles, or a print-perfect PDF. Diagrams, query tables, and images included.
- 🕑 **Never lose the thread.** Page history with side-by-side diffs and one-click restore, follow pages for change notifications, and safe renames that fix inbound links for you.
- 🧩 **Azure Boards, live on the page.** `#1234` becomes a rich work item badge; `:::query-table <id>` (closing `:::` on the next line) embeds live query results — and the built-in wiki reads both too. Turn the same query into a chart, a work item tree or a dashboard tile, and the built-in wiki still shows the table.
- 💬 **Review without leaving the page.** Comment on selected text, suggest edits that anyone who can edit the page applies in one step, and merge cleanly when two people saved at once.
- 🔗 **Your wiki, inside the work item.** A **Power Wiki** tab sits beside Details and History on every work item, showing the wiki pages linked to it — read *and* edit them without leaving the item.
- ✍️ **An editor you'll actually enjoy.** Monaco (the VS Code editor) with a `/` command palette, keyboard shortcuts, page-link and attachment pickers, autosaved drafts, and a WYSIWYG mode with in-context table editing. Split view keeps code and preview scrolled together, and images resize by dragging their handles.

## Reading, upgraded

- Current CommonMark + GFM pipeline, `[[_TOC_]]` and `[[_TOSP_]]` support, and native-feeling deep links.
- Mermaid 13 with automatic light/dark theming, a fit-to-screen pan/zoom viewer, and SVG download. Works with ` ```mermaid ` fences and `::: mermaid` blocks alike.
- LaTeX math with KaTeX (`$inline$` and `$$display$$`).
- Callouts (`> [!NOTE]`, `[!TIP]`, `[!WARNING]`…), heading permalinks that copy a shareable Azure DevOps link, click-to-zoom images, and copy buttons on code blocks.
- Per-page byline (last editor and time, straight from Git history) and page comments.
- **Tick task lists in the page.** `- [ ]` items are real checkboxes; a tick saves just that character, with the usual version check.
- **Embeds.** A YouTube, Loom, Figma or Power BI link on a line of its own shows as a frame, locked down and lazily loaded. The page stores only the link, so the built-in wiki shows a link.

![Mermaid diagrams rendered by PowerWiki with a pan-and-zoom viewer and SVG export](https://dataversepowertools.gallerycdn.vsassets.io/extensions/dataversepowertools/powerwiki/1.2.3/1783171403078/media/screenshots/powerwiki-mermaid.png)

![KaTeX math rendering with inline and display equations](https://dataversepowertools.gallerycdn.vsassets.io/extensions/dataversepowertools/powerwiki/1.2.3/1783171403078/media/screenshots/powerwiki-math.png)

## Writing, without friction

- **Monaco Markdown editor** with live split preview, word wrap, and Azure DevOps theming.
- **Type `/` for anything**: headings, tables, code blocks, every Mermaid diagram type, draw.io diagrams, work-item references, query tables, links.
- **Ctrl+B / Ctrl+I / Ctrl+K**, a searchable page-link picker, and an attachment picker for files you've already uploaded.
- **Paste or drop images** into any editor — they upload to `.attachments` and the reference is inserted for you.
- **Rich text mode** with a floating table toolbar: insert, delete, and reorder rows and columns right at the table.
- **Paste from anywhere.** Word, Outlook, Google Docs, Confluence and web pages paste as clean Markdown: headings, lists, links and tables kept, fonts and Office markup gone, embedded images uploaded.
- **Never lose work**: unsaved-changes protection on refresh/close and local draft autosave with one-click recovery.
- **Merge, don't overwrite.** If someone saved the page while you were editing, in PowerWiki or the built-in wiki, the two edits are merged and shown side by side before anything is saved. Overlapping lines are marked in the editor for you to settle.

![PowerWiki split editor with Monaco Markdown source, live preview, and the slash command palette](https://dataversepowertools.gallerycdn.vsassets.io/extensions/dataversepowertools/powerwiki/1.2.3/1783171403078/media/screenshots/powerwiki-editing.png)

### Mention people and teams

Type **`@`** and pick from your organisation's directory — the same people and teams the built-in wiki offers, searched through Azure DevOps' own identity picker. Works in both the Markdown and rich text editors, and mentions you already have render as names rather than raw ids.

Stored exactly as the built-in wiki stores them, so a mention written in PowerWiki reads correctly there and vice versa. **No extra permission**: the lookup runs as you, through the host, so PowerWiki still never asks for directory access.

## Comments and suggested edits

- **Comment on a passage.** Select text, choose **Comment**, and the passage stays highlighted with its thread beside it. Lightly reworded text keeps its comment; if the passage goes, the thread is kept under **Detached comments**.
- **Replies, reactions and Resolve.** Threads take replies and 👍 / ❤️ reactions; whoever started a thread resolves or reopens it, as Azure DevOps allows.
- **Suggest an edit.** Anyone who can comment can propose a change from the page menu or a selection. It is posted as a comment holding a readable diff.
- **Apply through a review.** Whoever edits the page sees the change side by side and chooses **Apply** or **Dismiss**. Apply merges the suggestion with anything saved since, shows the result, and saves only when you say so.
- **Still ordinary comments.** Suggestions and anchored comments are normal wiki page comments, so the built-in wiki shows the quote, the text and the diff.

![The comments panel beside a page, showing a comment and a suggested change with its diff and Apply and Dismiss buttons](https://raw.githubusercontent.com/pete-mc/PowerWiki/main/media/screenshots/powerwiki-suggestion.png)

## Boards and Repos on the page

- **Query charts.** `::: query-chart <query-id> type=pie groupBy=System.State :::` counts a saved query by any field, custom fields included, as a pie or bar chart that follows the theme and exports to Word and PDF.
- **Work item trees.** `::: workitem-tree 1234 depth=2 :::` draws a work item and its children, coloured by state; click a box to open it. Wide trees turn on their side, and `layout=list` gives a collapsible outline.
- **Dashboards.** A grid of query tiles (with amber and red thresholds), charts, trees, tables, a repository's pull requests and Markdown text tiles, plus link cards that open your Azure DevOps dashboards.
- **They fall back in the built-in wiki.** Write a chart, tree or tile as an ordinary query table with a `<!-- powerwiki: … -->` comment above it. The built-in wiki hides the comment and shows the query table; PowerWiki draws the chart. The slash command list writes these forms for you.
- **Query tables the built-in wiki reads.** PowerWiki writes `:::query-table <id>` with the closing `:::` on the next line, the form the built-in wiki understands, and quietly fixes the older one-line form when you save.

## On a phone or tablet

- **Laid out for the screen it is on.** One column on a phone, with **Pages**, **Search**, **Comments** and **Edit** in a bottom bar that steps aside while you scroll. Tablets keep the tree and open comments over the page.
- **Find a page fast.** The Pages sheet starts with a search box, your **Favourites** and **Recent** pages, then the whole tree; a breadcrumb shows where you are.
- **Reading mode.** Larger type, an **On this page** sheet, wide tables as one card per row, and diagrams that open full screen with pinch zoom.
- **Edit one section at a time** in a plain text box that suits touch, autocorrect and dictation. **Add photo** takes a picture and uploads it; **Suggest instead** posts the change as a suggested edit instead of saving it.
- **Needs your review.** One list of open suggestions and unanswered threads on your recent and favourite pages, each with **Apply**, **Dismiss** and **Reply**.
- **Links that survive sign-in.** **Share** copies a link that carries its page in a form Azure DevOps sign-in keeps, so it opens the right page on any device.

![PowerWiki on a phone: a dashboard in one column with large type, On this page, and a bottom bar with Pages, Search, Comments and Edit](https://raw.githubusercontent.com/pete-mc/PowerWiki/main/media/screenshots/powerwiki-phone.png)

## Your wiki in your AI assistant

- **The PowerWiki MCP server** (`npx powerwiki-mcp`, on npm) lets Claude, GitHub Copilot, Cursor, OpenAI Codex and other MCP clients read, search and safely edit your wikis: it never saves over someone else's change, keeps links working when pages move, and checks Mermaid before saving it.
- **Diagrams and exports too.** It previews Mermaid, creates editable draw.io diagrams, and exports pages to Word and PDF with PowerWiki's own rendering.
- **Agent skills** teach assistants your wiki's conventions, including the forms that fall back in the built-in wiki.
- **⋮ › Use with AI assistants…** shows the setup steps with your organisation and project already filled in.
- It runs on your own machine with your own sign-in. There is no PowerWiki service in between.

## Diagrams you can actually edit

- **Draw with draw.io, without leaving the wiki.** Hit **Diagram** in the editor toolbar (or type `/diagram`) for a full draw.io canvas — shapes, connectors, the whole shape library. **Maximize** hides the Azure DevOps header and navigation, so the canvas gets the whole window.
- **Edit any diagram in place.** Hover a diagram on a page and click **Edit diagram**. It reopens exactly as you drew it, not as a flat picture.
- **Reuse one diagram across many pages.** Reference the same diagram wherever it's relevant; edit it from any of those pages and every page updates. No more six stale copies of the same architecture diagram.
- **Stored as a normal image.** Each diagram is saved to `.attachments` as a `.drawio.png` — a real PNG that happens to carry its own source. It renders in the built-in Azure DevOps Wiki, drops into Word and PDF exports like any other image, and keeps working if you ever stop using PowerWiki.
- **Nothing leaves your browser.** The editor loads only while you have it open, and diagram content is exchanged in-page rather than uploaded to a third party. Pages with diagrams on them never contact diagrams.net at all.

![The draw.io editor open inside PowerWiki with a deployment topology diagram, shape library, and the diagram name field](https://dataversepowertools.gallerycdn.vsassets.io/extensions/dataversepowertools/powerwiki/1.3.1/1786109673786/media/screenshots/powerwiki-drawio.png)

## Documentation where the work happens

Wiki pages are linked to work items using Azure DevOps' own **Wiki Page** links — the ones already on the work item's Links tab. PowerWiki makes them useful, in both directions.

**From the work item:**

- **A real tab on the work item form**, beside Details, History and Links.
- **The full page, not a preview.** Mermaid, math, callouts, work item badges and query tables all render, and the page can be **edited and saved** right there.
- **The rail lists this item's linked pages**, so a work item with several documents is one click between them.
- **Link a page with Add** — search the wiki, pick a page, done. The link is added to the open work item and kept when you save it, exactly like any other change.
- **Unlink from the same rail**, behind a confirmation, without going to find the Links tab.
- **Works in the modal form**, opened from a backlog or board, as well as full screen.

**From the wiki page:**

- **Linked work items** sits on the page byline next to Comments, with a count, and opens a panel listing every work item that links to the page — type icon, id, state and title. Click one to open it.
- **Finished work stands down.** Closed and removed items sort to the bottom and are dimmed, so what is still open reads first.

**No new permissions either way.** Linking goes through the work item form itself, and the reverse lookup is a read, so PowerWiki still asks only for read access to work items and your organisation does not have to re-approve anything.

![The Power Wiki tab on an Azure DevOps work item, listing the item's three linked wiki pages with unlink buttons beside the rendered page](https://raw.githubusercontent.com/pete-mc/PowerWiki/main/media/screenshots/powerwiki-workitem.png)

![A wiki page with the Linked work items panel open, showing the work items that link to it with open ones first and finished ones dimmed](https://raw.githubusercontent.com/pete-mc/PowerWiki/main/media/screenshots/powerwiki-linked-work-items.png)

## History and stewardship

- **Page history** from Git: browse revisions, compare side by side (changes per revision or against current), and restore any version through the normal save path.
- **Follow pages** to get Azure DevOps notifications when they change — the same subscriptions the built-in wiki uses.
- **Attachment manager**: browse everything in `.attachments` with previews and copy Markdown references in a click.
- **Safe renames**: when you move or rename a page, PowerWiki finds every inbound link, shows you the affected pages, and updates them on confirm.

![Page history with a side-by-side Monaco diff and restore](https://dataversepowertools.gallerycdn.vsassets.io/extensions/dataversepowertools/powerwiki/1.2.3/1783171403078/media/screenshots/powerwiki-history.png)

## Export that looks like you spent all day on it

- **Word (.docx)**: Markdown headings become real Word heading styles (navigation pane ready), equations become native editable Word math, Mermaid renders as crisp images, and tables/images/query results come across.
- **Your own Word template.** Put `{{PowerWikiContent}}` where the pages belong and the export keeps everything around it — cover page, headers, footers, page setup and styles. A template without that marker still lends its fonts and heading styles. Upload one per export, or drop a `powerwiki-template.docx` into the wiki's `.attachments` so the whole project exports the same way.
- **PDF**: full-fidelity print with selectable text.
- Export one page, or select and order any set of pages from a tree into a single document.

![Export dialog with Word and PDF formats and multi-page selection](https://dataversepowertools.gallerycdn.vsassets.io/extensions/dataversepowertools/powerwiki/1.2.3/1783171403078/media/screenshots/powerwiki-export.png)

## Your content stays yours

PowerWiki stores nothing outside your wiki's Git repository. Every page remains plain, portable Markdown that renders in the built-in wiki, in clones, and in any Markdown tool. PowerWiki-specific niceties (badges, query tables, callouts) degrade to readable text everywhere else, and charts, trees and dashboards written with a `<!-- powerwiki: … -->` comment show their query tables in the built-in wiki. Comments, suggestions, Favourites and Recent are kept in Azure DevOps itself, not in a database of ours. The built-in wiki stays available to your whole team — PowerWiki is purely additive.

> **Built-in Wiki refresh:** If a page is added elsewhere while the built-in Wiki is open, for example in PowerWiki in another tab or by another person, refresh the built-in Wiki if its page tree does not show the new page. This behavior is not specific to PowerWiki. Both experiences use the same backing repository, but Azure DevOps does not expose a supported way for PowerWiki to refresh the native Wiki's page tree.

## Requirements & permissions

- An Azure DevOps project with at least one wiki (Services; Server where extension APIs are available).
- Scopes: **Wiki (read/write)** for pages, attachments and comments; **Work Items (read)** for badges, query tables, charts, trees, dashboard tiles, and the links between pages and work items; **Code (read)** for page history, the byline, attachment listings and the dashboard's pull requests list; **Notifications (write)** for follow/unfollow page subscriptions. **2.0 adds no new scope**, so upgrading needs no re-approval.
- Light, dark, and custom Azure DevOps themes are detected automatically.

## Open source

PowerWiki is MIT-licensed and developed in the open at **[github.com/pete-mc/PowerWiki](https://github.com/pete-mc/PowerWiki)**. Read the source before you install it — and see exactly what it does with the permissions it asks for.

- **[Report a bug or request a feature](https://github.com/pete-mc/PowerWiki/issues)**
- **[Contribute](https://github.com/pete-mc/PowerWiki/blob/main/CONTRIBUTING.md)** — Node.js 24.15+ is all you need to build and test; no publisher access required.

Install it, open **Power Wiki** in your project, and give your wiki the experience it deserves.
