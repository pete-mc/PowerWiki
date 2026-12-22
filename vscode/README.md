# ADO PowerWiki for VS Code

Browse, search and edit a **cloned Azure DevOps wiki** as an ordinary folder,
with PowerWiki's Markdown, Mermaid, KaTeX and draw.io rendering. No Azure DevOps
connection, no sign-in, no PAT — everything comes from the files on disk and
`git`.

The Explorer is the page tree. Click a Markdown file that belongs to a wiki and
it opens as a rendered page instead of raw text.

Requires VS Code 1.101 or later.

> **Working in Azure DevOps too?** [**PowerWiki for Azure DevOps**](https://marketplace.visualstudio.com/items?itemName=dataversepowertools.powerwiki) is
> the companion extension: the same rendering, editing and export, as a hub next
> to the built-in wiki — plus comments, follow, and live Azure Boards work item
> badges and query tables, which need the service and so cannot work off a clone.
> PowerWiki 2.0 adds anchored comments, suggested edits, query charts, work item
> trees and dashboards there; this extension renders the same pages and keeps
> their Markdown intact.
> The two share one codebase and read and write the same wiki repositories, so
> you can move between them freely.

## What works

| | |
|---|---|
| Browse and render | Markdown (CommonMark + GFM), Mermaid, KaTeX, callouts, `[[_TOSP_]]` |
| Navigate | Wiki links open the target page's file, so the Explorer stays in step |
| Search | Full-text across the wiki, with highlighted snippets |
| Edit | Code, split, and rich-text editors; drafts autosave; a save over a file that changed since is merged, not overwritten |
| Paste | Word, Google Docs, Confluence and web content pastes as clean Markdown; embedded images become attachments |
| Task lists | Tick and untick `- [ ]` items in the page view; each tick saves the file, and a file changed since it was shown is reloaded rather than overwritten |
| Page operations | Create, rename, move, reorder (`.order` is maintained), delete |
| Attachments | Insert, list, and **replace** — a local file has none of the API's create-only limits |
| Diagrams | draw.io round-trips, storing revisions in `.attachments` |
| History | `git log --follow`, so a renamed page keeps its whole history |
| Export | Word (.docx), saved through a file dialog — optionally through your own Word template |
| Narrow panels | Below 760 px wide (a side panel, a split editor) PowerWiki switches to its phone layout: a bottom bar with **Pages**, **Search** and **Edit**, a Pages sheet with a find-a-page box, **Favourites** and **Recent**, larger type, wide tables as cards, full-screen diagrams, and a pencil on each heading to edit just that section. Favourites and Recent are kept in the workspace's state, not in the wiki |
| Dashboards | A page's dashboard grid, its text tiles and its dashboard link cards render; the Boards and Repos widgets in it say they are unavailable (see below) and keep their place in the grid |

## What is missing, and why

These need Azure DevOps itself, not the files, so they are **absent rather than
broken**:

- **Comments** — stored by the service, not in the repository. That includes
  comments anchored to selected text, **suggested edits** (and their Apply and
  Dismiss), reactions, and the **Needs your review** list.
- **Follow / notifications** — a subscription held by the service.
- **Work item badges and `@mentions`** — rendered exactly as written, with
  nothing fetched to fill them in. `#1234` stays `#1234`.
- **Azure Boards and Repos widgets** — query tables, query charts
  (`::: query-chart`), work item trees (`::: workitem-tree`), dashboard tiles
  and pull request lists show an "unavailable" message in place of the data.
  The Markdown is left exactly as written, so the page still shows everything in
  Azure DevOps.
- **PDF export** — it works by printing the rendered document, and a VS Code
  webview has no print pipeline. Word export is offered instead; the PDF option
  is hidden rather than shown and doing nothing.

One more is left out for a different reason: **embedded YouTube, Loom, Figma
and Power BI frames.** A bare link to one of these shows as a frame in Azure
DevOps, but stays a link here, because a webview cannot send the Referer
YouTube requires and Power BI's sign-in does not work inside desktop
applications.

## Finding your wiki

Three layouts work with no configuration:

1. the wiki clone **is** the folder you opened;
2. the wiki is **one folder of a multi-root workspace**;
3. the wiki is a **subfolder** (a docs wiki inside a code repository).

A folder is treated as a wiki when it has a `.order` file, or Markdown plus an
`.attachments` folder. If yours is nested deeper than two levels, or looks like
neither, name it explicitly:

```jsonc
{
  "powerwiki.wikiRoots": ["docs/Product.wiki"],   // absolute, or relative to the first folder
  "powerwiki.discoveryDepth": 4,                  // how deep to search (default 2)
  "powerwiki.includeMarkdownFolders": false,      // treat any Markdown folder as a wiki
  "powerwiki.openWikiPagesInPowerWiki": true      // hand wiki pages to PowerWiki
}
```

Only Markdown *inside a detected wiki* is handed to PowerWiki; every other `.md`
file in the workspace opens as text as usual. **PowerWiki: Open as Markdown**
(also in the editor title bar) shows the raw source of the page you are on.

## Which tab a page opens in

Pages follow VS Code's own convention rather than inventing one. A single
Explorer click opens the page in the reusable **preview** tab, so browsing a
wiki — clicking through the tree, following links between pages — leaves one
tab, not a trail of them. Double-clicking, or starting to edit, makes the tab
permanent, and a page that is already open is revealed rather than opened again.

## Saving

Saving writes the file. It does **not** commit — that stays with your normal Git
workflow, unlike the Azure DevOps wiki where every save is a commit. When the
page is already open in a text editor, PowerWiki edits that document and saves
it, so the change lands in the undo stack rather than behind the editor's back.

If the file changed on disk after you started editing in PowerWiki (a `git
pull`, another editor), the save does not overwrite it: PowerWiki merges your
edit with the new file, shows the result for review, and marks any overlapping
lines for you to resolve — the same flow as in Azure DevOps.

Saving also writes query tables in the two-line form the built-in Azure DevOps
wiki reads (`:::query-table <id>`, then `:::` on the next line), converting the
older one-line `::: query-table <id> :::` that earlier versions wrote. Nothing
else on the page is changed, and opening a page never rewrites it.

## Commands

| Command | What it does |
|---|---|
| PowerWiki: Open in PowerWiki | Render the selected Markdown file as a page |
| PowerWiki: Open as Markdown | Show the current page's raw source |
| PowerWiki: Open Wiki Home | Open the home page of a wiki in the workspace |
| PowerWiki: Rescan Workspace for Wikis | Re-run discovery after moving folders |

## AI assistants

The extension offers the [PowerWiki MCP server](https://github.com/pete-mc/PowerWiki/tree/main/mcp#readme)
to VS Code's agent mode, so Copilot and other chat agents can read, search and
safely edit your Azure DevOps wikis — including ones you have not cloned. It
needs Node.js, and a connection set up once in a terminal:

```bash
npx -y powerwiki-mcp auth add https://dev.azure.com/<organization> --project <project>
```

VS Code asks you to trust the server the first time an agent starts it. Turn it
off with the `powerwiki.mcpServer.enabled` setting.

## Building it from source

From the repository root:

```bash
npm ci
npm run build:vscode      # bundles the extension, webview and Monaco into vscode/dist
npm run package:vscode    # produces vscode/powerwiki-vscode.vsix
npm run test:vscode       # UI tests in a real VS Code window
```

Install the result with `code --install-extension vscode/powerwiki-vscode.vsix`,
or press **F5** in this repository to launch an Extension Development Host.

The extension shares its entire UI with the [Azure DevOps extension](https://marketplace.visualstudio.com/items?itemName=dataversepowertools.powerwiki); see
[`AGENTS.md`](../AGENTS.md) for the host boundary that makes that possible.
