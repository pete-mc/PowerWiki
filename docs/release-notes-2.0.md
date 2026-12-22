# PowerWiki 2.0

PowerWiki 2.0 turns the wiki into a place to review, plan and read on the move:
comments on the exact words, suggested edits, Azure Boards charts, trees and
dashboards that still read in the built-in wiki, a layout made for phones, and
an MCP server for AI assistants.

It ships as the Azure DevOps extension (`dataversepowertools.powerwiki`), the
VS Code extension (`dataversepowertools.powerwiki-vscode`) and the npm package
`powerwiki-mcp`, all at 2.0.0 from the same commit.

## Headline features

### Authoring and collaboration

- **Task lists you tick in the page.** `- [ ]` items are checkboxes in the page
  view. A tick saves just that character, with the usual version check.
- **Paste from Word and web pages.** Word, Outlook, Google Docs, Confluence and
  web pages paste as clean Markdown, with embedded images uploaded as
  attachments.
- **Comments on selected text.** Select a passage and comment on it; the
  passage stays highlighted, threads take replies, and whoever started a thread
  can resolve it. Passages that move or are lightly reworded keep their
  comments; removed ones are listed under *Detached comments*.
- **Suggested edits.** Suggest a change from the page menu or a selection. It is
  posted as a comment holding a readable diff; anyone who can edit the page
  **Applies** it through a merge review, or **Dismisses** it.
- **Merge on conflict.** If someone else saved the page while you were editing,
  the two edits are merged and shown for review before saving. Overlapping lines
  are marked in the editor for you to resolve.

### Azure Boards and Repos

- **Query charts:** `::: query-chart <query id> type=pie groupBy=System.State :::`.
- **Work item trees:** `::: workitem-tree <id> depth=2 :::`, drawn top-down, on
  its side (`direction=right`, chosen automatically for wide trees) or as a
  collapsible list (`layout=list`).
- **Charts and trees that fall back in the built-in wiki.** A
  `<!-- powerwiki: chart … -->` or `<!-- powerwiki: tree … -->` comment on the
  line directly above a query table makes PowerWiki draw the query, while the
  built-in wiki hides the comment and shows the table (or, for a tree query, a
  tree grid).
- **Wiki dashboards.** `<!-- powerwiki: dashboard columns=3 -->` starts a grid
  of query tiles with warning thresholds, charts, trees, tables, a repository's
  pull requests and Markdown text tiles. A link to an Azure DevOps dashboard
  shows as a card. The built-in wiki shows the tables, text and links.
- **Query tables in the form the built-in wiki reads**: `:::query-table <id>`
  with the closing `:::` on the next line.

### Embeds

- A YouTube, Loom, Figma or Power BI link on a line of its own shows as an
  embedded frame. The page stores only the link.

### AI assistants

- **The PowerWiki MCP server**, `npx powerwiki-mcp`, lets Claude, GitHub
  Copilot, Cursor, OpenAI Codex and other MCP clients read, search and safely
  edit Azure DevOps wikis and local clones, preview Mermaid, create draw.io
  diagrams and export to Word and PDF.
- **Agent skills** and a Claude Code plugin teach assistants the wiki's
  conventions.
- **⋮ › Use with AI assistants…** shows the setup steps with the organisation
  and project filled in.
- **VS Code agent mode** gets the MCP server from ADO PowerWiki for VS Code,
  with no `mcp.json` to write. VS Code asks you to trust it the first time an
  agent starts it, and the `powerwiki.mcpServer.enabled` setting turns it off.

### Phones and tablets

- **A responsive layout** that follows PowerWiki's own width: wide, medium
  (tablets, comments over the page) and narrow (phones).
- **A bottom bar** (Pages, Search, Comments, Edit) and a **search-first Pages
  sheet** with Favourites, Recent pages and the tree, plus a breadcrumb.
- **Reading mode:** larger type, *On this page*, wide tables as cards, and
  full-screen diagrams with pinch zoom.
- **Section editing:** a pencil on each heading edits that section in a
  touch-friendly text box, with **Suggest instead** and **Add photo**.
- **Needs your review:** open suggestions and unanswered threads on your recent
  and favourite pages, with Apply, Dismiss and Reply.
- **Reactions** (👍 and ❤️) on comments.
- **Share / Copy link** that survives Azure DevOps sign-in.
- **A faster first page.** Requests for the first page run in parallel, the
  page tree from your last visit shows straight away while fresh data loads,
  diagrams keep their space while they draw, and the editors and dialogs load
  when first used. On a throttled mid-range phone (Fast 4G, CPU ×4) the first
  readable text of Home now arrives in about 5.2 s on a first visit (was 7.2 s)
  and 2.7 s on a return visit (was 4.4 s).

## Unchanged

- **Permissions.** The Azure DevOps extension asks for exactly the same scopes
  as 1.x: `vso.wiki_write`, `vso.work`, `vso.code` and
  `vso.notification_write`. No organisation has to re-approve it.
- **Storage format.** Pages are plain Markdown in the wiki's Git repository.
  Comments, suggestions and reactions are ordinary Azure DevOps wiki comments;
  Favourites and Recent are per-user extension data. Nothing is stored outside
  Azure DevOps.
- **The built-in wiki** stays available and reads every page.

## Upgrade notes

- **Query tables are rewritten to the two-line form on save.** The built-in
  wiki cannot read the one-line `::: query-table <id> :::` that earlier
  PowerWiki versions wrote. When you save a page, PowerWiki converts it to
  `:::query-table <id>` with `:::` on the next line. Opening a page never
  changes it, and nothing else on the page is rewritten. The MCP server's
  `create_page` and `update_page` do the same.
- **On phones, the ☰ and search icons moved to the bottom bar.** In the narrow
  layout, *Pages* and *Search* are in the bar along the bottom of the screen,
  which hides while you scroll down and returns when you scroll up.
- **Charts, trees and dashboards need a saved query** for their built-in-wiki
  fallback. PowerWiki only reads work items, so it cannot create queries:
  make the query in Boards and paste its id. A work item tree comment needs a
  *tree of work items* query.
- **ADO PowerWiki for VS Code now needs VS Code 1.101 or later**, the first
  release with the API that offers an MCP server to agent mode. Earlier VS Code
  builds keep the 1.x extension.
- **VS Code** renders the new pages, but comments, suggestions, reactions,
  *Needs your review* and Boards and Repos data are Azure DevOps only; the
  widgets say they are unavailable there.

## Known limits

- **iOS Safari has not been checked.** The phone layout was verified with
  Chromium phone emulation and on a real Android phone in Edge for Android.
- **Add photo** opens the phone's camera where the browser offers it, and the
  file picker otherwise. Uploaded attachments cannot be deleted from the wiki.
- **Web Share is blocked in the Azure DevOps frame**, so **Share** falls back to
  copying the link, with a message saying so.
- The page view cannot make an embedded frame full screen (the extension's
  frame does not allow it); *Open original* opens the service in a new tab.
- Azure DevOps lets only a comment's creator resolve it, so applying or
  dismissing someone else's suggestion answers the thread rather than
  resolving it. PowerWiki shows such a thread as settled.
- Pipeline, build, test, burndown and velocity widgets are not offered: they
  would need scopes PowerWiki does not request.
