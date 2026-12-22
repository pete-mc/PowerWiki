# PowerWiki for AI assistants: MCP server and agent skills (design)

Status: built. The server and render worker are in `src/mcp/`, packaged from `mcp/`; the skills are in `mcp/skills/` and the Claude Code plugin is `mcp/.claude-plugin/` with the marketplace in `.claude-plugin/`. Tracked as AB#1958 (server), AB#1959 (render worker) and AB#1960 (skills).

People already ask Claude, ChatGPT and Copilot to read, search and write their
Azure DevOps wikis. This design gives those assistants PowerWiki's knowledge of
the wiki — its Markdown dialect, page order, attachments, link rewriting,
Mermaid, draw.io and Word/PDF export — without adding a backend service and
without changing how pages are stored.

It has three parts:

1. a **local MCP server** (`powerwiki-mcp`) that runs on the user's machine and
   reaches one or more Azure DevOps organisations, or a cloned wiki;
2. a **render worker** inside that server, so diagrams and exports use the same
   rendering code as the hub;
3. a set of **PowerWiki agent skills** that teach an assistant how to do wiki
   tasks well, and use the server's tools when it is there.

## Server, skills, or both

Both, because they do different jobs:

- **The server does what needs code:** signing in, rewriting links, keeping
  `.order` right, rendering draw.io, exporting Word and PDF, refusing a blind
  overwrite. Instructions alone cannot do these reliably.
- **The skills teach judgement:** when to use Mermaid or draw.io, how to
  structure a page, what the built-in wiki will not render. They also work on
  their own when someone edits a cloned wiki with no server.

**One source, several packages.** Both live in one place in this repository so
they cannot drift apart:

| Package | Contains | For |
| --- | --- | --- |
| `powerwiki-mcp` (npm) | The server, with the skills inside it, also served as MCP prompts | Any MCP client, ChatGPT included |
| Claude Code plugin | Server configuration plus all skills | One-step install in Claude Code |
| `powerwiki-conventions` skill on its own | Conventions only | People editing a clone with no server |

## Why not just Microsoft's Azure DevOps MCP server

Microsoft's server (`microsoft/azure-devops-mcp`, local and hosted) is the right
answer for basic access, and PowerWiki's docs should point to it. As of December
2026 it has gaps that matter here:

- **Wiki tools are basic:** list wikis and pages, read a page, search, and
  create-or-overwrite a page. No move or rename, no delete, no attachments, no
  history, no awareness of `.order`, `::: mermaid`, `[[_TOC_]]`, query tables,
  `.attachments` or draw.io.
- **The hosted server does not work from claude.ai, Claude Desktop or ChatGPT.**
  It signs in with Entra ID only, and Entra does not yet support the
  client-registration methods those clients need (DCR / CIMD). Copilot, VS Code
  and Visual Studio work; Claude Code works with a custom app registration.
- **The local server connects to one organisation per configured entry.**

A local server fills these gaps without a backend: it runs on the user's own
machine with the user's own credentials. A *hosted* PowerWiki server, the only
way to reach claude.ai and ChatGPT before Entra changes, would be a backend
holding other organisations' traffic, so it is out of scope.

## 1. The local MCP server

### Connections: several organisations, secrets in the keychain

A **connection** is one Azure DevOps collection, keyed by its full URL so cloud
and Server are handled the same way and never mixed:

```text
https://dev.azure.com/contoso                 alias: contoso
https://dev.azure.com/fabrikam                alias: fabrikam
https://devops.example.local/tfs/DefaultCollection  alias: onprem
```

Each connection has one sign-in type:

| Type | Use | Where the secret lives |
| --- | --- | --- |
| `pat` (default) | A PAT scoped to that one organisation | OS keychain: Windows Credential Manager, macOS Keychain, libsecret |
| `azcli` | Organisations whose admins block PAT creation | Nowhere: an Entra token from `az account get-access-token` per session |
| `env` | Headless machines and CI | `POWERWIKI_PAT_<ALIAS>` environment variable |

Organisation-scoped PATs remain supported after global PATs retire on
27 January 2027, so `pat` suits most users.

A small CLI manages connections:

```text
powerwiki-mcp auth add https://dev.azure.com/contoso [--alias contoso] [--project Docs]
powerwiki-mcp auth list        # alias, URL, type, last checked; never the token
powerwiki-mcp auth test contoso
powerwiki-mcp auth remove contoso
```

- `auth add` reads the PAT from a hidden prompt (never a command-line argument),
  checks it with one cheap call (`_apis/connectionData`), and stores it in the
  keychain.
- `~/.config/powerwiki-mcp/connections.json` holds only URL, alias, default
  project and sign-in type. **No secret is ever written to a config file**, which
  is the usual weakness of MCP setups that put tokens in
  `claude_desktop_config.json`.
- With no keychain available, the server uses `env` and says so. It never falls
  back to a plain-text file.
- Minimum PAT scopes: **Wiki (Read & write)**, **Code (Read)** for history and
  bylines, and optionally **Work Items (Read)** to resolve `#123` and query tables.
  The scope wiki search needs is to be measured, not assumed.
- A rejected token is reported against its connection: "the PAT for `contoso`
  was rejected; run `powerwiki-mcp auth add` again". Azure DevOps can answer a
  bad PAT with HTTP 203 and a sign-in page instead of 401; treat both as auth
  failures. An optional expiry date entered at `auth add` gives a warning before
  the PAT lapses.

A **clone** is also a connection (`powerwiki-mcp auth add-clone <folder>`),
served by the same code as the VS Code extension. A clone needs no credentials,
and its attachments are not create-only.

### Choosing the connection in each call

Every tool accepts **either a page link or explicit parts**
(`connection`, `project`, `wiki`, `path`). The server recognises:

- `https://dev.azure.com/{org}/{project}/_wiki/wikis/{wiki}/{id}/{path}`
- `https://{org}.visualstudio.com/...`
- Azure DevOps Server links under a known collection URL
- PowerWiki hub links, including the `?route=` form used for shareable links

A pasted link is how people actually point an assistant at a page, so this is
the main path. A link to an organisation with no connection returns a one-line
instruction to run `auth add`, not a stack trace.

### Tools

Grouped into toolsets so a user can offer only what they want
(`--toolsets read,write,diagrams,export`), and `--read-only` overrides all.
Read tools carry `readOnlyHint`, so Claude and ChatGPT ask before every write.

| Tool | Toolset | Notes |
| --- | --- | --- |
| `list_connections` | read | Aliases and URLs only |
| `list_wikis` | read | Project and code wikis |
| `get_page_tree` | read | Path and depth limits; respects `.order` |
| `read_page` | read | Markdown plus **version** and metadata; `resolve: true` turns `#123` into titles and query tables into Markdown tables |
| `search` | read | Reports an unready index as such (`infoCode`), never as "no results" |
| `page_history`, `page_diff` | read | Git history; follows renames |
| `check_markdown` | read | Broken wiki links, missing attachments, Markdown that renders in PowerWiki but not in the built-in wiki; Mermaid parse errors when the render worker is available |
| `create_page` | write | Position among siblings; keeps page order right |
| `update_page` | write | **Requires the version from `read_page`**; refuses a blind overwrite |
| `move_page` | write | Dry run by default: returns every page whose links would change; `apply: true` moves and rewrites them |
| `upload_attachment` | write | Takes a **local file path**; returns the Markdown to insert |
| `delete_page` | delete | Separate toolset, off by default |
| `add_mermaid_diagram`, `preview_diagram` | diagrams | See part 2 |
| `add_drawio_diagram`, `get_drawio_diagram`, `update_drawio_diagram` | diagrams | See part 2 |
| `export_word`, `export_pdf` | export | See part 2 |

The server's MCP `instructions` field carries the core wiki conventions (the
same text as the `powerwiki-conventions` skill), so every client gets them even
where skills are not supported.

### Reusing PowerWiki's code

The `WikiRepositoryClient` interface is the seam:

- `GitWikiRepositoryClient` (clone) is already plain Node and is used as is.
- `wikiLinkRewrite.ts`, `attachmentPath.ts`, `wikiPathEncoding.ts`,
  `wikiSearch.ts` (with an injected transport), `localWikiSearch.ts`,
  `drawio/drawioDiagram.ts` and the `.order` logic have no host imports.
- **Spike result:** `AzureDevOpsWikiRepositoryClient` cannot run in Node as it
  stands. It gets its REST clients from the extension SDK (`getClient`), and the
  API package's fetch layer loads a browser polyfill. Reusing it would mean
  refactoring shared `src/wiki` code, so the server has its own small
  fetch-based `RestWikiClient` (`src/mcp/restWikiClient.ts`) implementing the
  same interface.

The two-hosts rule extends naturally: the server is a third consumer of
`src/wiki`, and nothing in `src/app`, `src/rendering` or `src/export` learns
about it.

## 2. The render worker: diagrams and export

Mermaid rendering, SVG rasterising and the Word exporter all need a DOM and a
canvas. Rather than reimplement them, the server drives a **headless browser**
(`playwright-core`, already a dev dependency) running a bundle built from
`src/rendering` and `src/export`, the way the sandbox does.

- **Browser:** the installed Chrome or Edge by default, so there is no 150 MB
  download; `powerwiki-mcp setup-browser` installs Chromium where neither exists.
  The toolsets `diagrams` and `export` are absent when no browser is available,
  in line with "capabilities, not sniffing".
- **Credentials never enter the page.** The worker fetches attachments and
  images through a function exposed from Node, which calls Azure DevOps with the
  connection's token. The browser page only ever sees bytes.
- **Large outputs go to disk, not through MCP.** Exports are written to a local
  path and the tool returns the path.

### Mermaid

- `add_mermaid_diagram(page, source, after_heading?, version)`: parses and
  renders the diagram first; on error returns the parser message and does not
  save. Inserts as `::: mermaid`, the form the built-in wiki renders.
- Warns when the diagram type or syntax renders in PowerWiki's Mermaid but not
  in the built-in wiki's older one, so pages still "degrade gracefully".
- `preview_diagram(source | page + index)`: returns the rendered diagram as an
  **image** in the tool result, light or dark theme. The assistant can look at
  its own diagram and fix the layout before saving.

### draw.io

Diagrams are stored as `<slug>-<revision>.drawio.png`: a PNG with the draw.io XML
embedded (see `src/drawio/drawioDiagram.ts`).

- `add_drawio_diagram(page, xml, title, after_heading?, version)`: the assistant
  writes mxGraph XML. The worker loads it into draw.io's embed mode
  (`embed.diagrams.net`, the same editor the hub uses) and requests an `xmlpng`
  export. The server uploads it with a new revision name and inserts the image
  Markdown.
- `get_drawio_diagram(page, index)`: returns the embedded XML so an assistant can
  edit an existing diagram, plus a preview image.
- `update_drawio_diagram(...)`: saves a **new revision** (attachments are
  create-only) and rewrites every reference on every page, as the hub does. On a
  clone the file is replaced in place.
- Organisations that block diagrams.net can point the worker at a self-hosted
  draw.io URL.

**As built:** diagrams.net answers a headless browser with HTTP 403, so the
embed-mode route above does not work. The server renders draw.io XML with the
**draw.io desktop app's** command-line export (`draw.io -x -f png -e`), which
embeds the XML in the PNG just as the editor does. Reading a diagram's XML
needs nothing: it comes straight out of the PNG.

The tools that create or change diagrams are offered even when the app is
missing, an exception to "a host that cannot do something does not offer it":
an assistant cannot explain a tool it cannot see. They look for the app on each
call and, when it is missing, answer with the platform's install command
(winget, Homebrew, snap) and an instruction to ask the user first. The server
never installs software itself: that stays the user's decision in their own
client.

### Word and PDF export

- `export_word(pages | subtree, template?, out_path?)`: the same pipeline as the
  hub's Word export, including the project template at
  `/.attachments/powerwiki-template.docx` when present. Query tables, work item
  titles, Mermaid and maths come across as they do today.
- `export_pdf(pages | subtree, out_path?)`: renders the same HTML and saves it
  with the browser's PDF printer (`page.pdf()`), which also gives PDF to the
  VS Code side, where a webview cannot print.

**As built:** the browser bundle is `src/mcp/render/browserEntry.ts`, built
into `mcp/dist/render/`. Pages are served from a private origin by request
interception and every other request is aborted. Query tables, work item
titles and @mentions are not filled in yet: they export as the hub shows them
before their data loads.

## 3. PowerWiki agent skills

Skills follow the open Agent Skills format (a folder with a `SKILL.md`). They
hold *how to do the task well*; the server holds *the ability to do it*. Where a
skill needs a tool that is not available, it says so and stops rather than
working around it.

| Skill | What it teaches | Needs |
| --- | --- | --- |
| `powerwiki-conventions` | Page paths and their encoding, `.order`, `.attachments`, `[[_TOC_]]` / `[[_TOSP_]]`, `::: mermaid`, query tables, `#123`, `@<GUID>` mentions, image sizes, what the built-in wiki will not render | Nothing |
| `powerwiki-write-page` | Structure a new page, choose where it goes, link to other pages correctly, read before writing, save with the version, run `check_markdown` | read, write |
| `powerwiki-mermaid` | Choose the diagram type, keep to types the built-in wiki renders unless told otherwise, no hard-coded colours (theme-neutral), preview before saving | diagrams |
| `powerwiki-drawio` | When draw.io beats Mermaid (free layout, cloud and network shapes), write clean mxGraph XML, edit an existing diagram from its embedded XML, preview before saving | diagrams |
| `powerwiki-reorganise` | Move and rename with a link-change preview, keep page order, never orphan subpages | write |
| `powerwiki-export` | Export a page or section to Word (with the project template) or PDF, and say where the file went | export |

On a **clone without the server** (Claude Code editing files directly), the
conventions, writing and Mermaid skills still apply. Draw.io and export need the
render worker.

### Distribution

- **npm package:** the skills ship inside `powerwiki-mcp`, and
  `powerwiki-mcp install-skills` copies them to the user's or project's skills
  folder.
- **Claude Code plugin:** a plugin in this repository bundling the server
  configuration and the skills, installable from GitHub.
- **Claude apps:** each skill as an uploadable zip; Team and Enterprise owners
  can provision them for the whole organisation.
- **OpenAI Codex** (CLI, IDE extension, desktop app) reads the same `SKILL.md`
  format from `~/.agents/skills` or a repository's `.agents/skills`:
  `install-skills --for codex` puts them there, and `codex mcp add` registers
  the server. This is the supported route for OpenAI users; ChatGPT on the web
  reaches only remote MCP servers and takes skills as uploads on business
  plans, so it is out of scope.
- **Clients without skills (others):** the same guidance is exposed as
  MCP **prompts** (`powerwiki:add-drawio-diagram`, ...) and the conventions go in
  the server's `instructions`.
- **Claude Desktop extension (`.mcpb`):** a later, optional package for one-click
  install.

Skills are generated from, or checked against, the renderer fixtures in
`src/rendering/*.test.ts` so they cannot drift from what PowerWiki renders.

**As built:** the skills are hand-written in `mcp/skills/`. `src/mcp/skills.test.ts`
keeps them honest: every tool and parameter name a skill mentions must exist on
the server, and no skill may use the ```` ```mermaid ```` fence. The plugin lives
in `mcp/` itself (`mcp/.claude-plugin/plugin.json`), so its skills are the same
files the npm package ships; the repository's `.claude-plugin/marketplace.json`
points at it. The `.mcpb` Claude Desktop package and uploadable zips are not
built yet.

## Testing

Same principle as the extension: the cheapest layer that catches the bug, and
**no public release to test a change**.

1. **Unit tests** (Vitest) for link parsing, connection routing, credential
   storage (with a fake keychain) and every tool against a fake
   `WikiRepositoryClient`.
2. **Clone end-to-end:** each tool driven through a real MCP client against a
   fixture wiki folder, with the render worker on. Runs in CI, no network except
   draw.io's embed page (skippable).
3. **Live:** against the PowerWiki project's test wiki with a canary build
   (`npm` pre-release dist-tag), before a stable publish.

## Phases

1. **Spike** — `azure-devops-extension-api` clients in Node with a PAT; keychain
   library choice (`keytar` is archived); headless draw.io `xmlpng` export.
2. **Read-only server** — connections, link routing, `list_*`, `read_page`,
   `get_page_tree`, `search`, `page_history`, static `check_markdown`. Cloud,
   Server and clone.
3. **Writes** — `create_page`, `update_page`, `move_page`, `upload_attachment`,
   optional `delete_page`.
4. **Render worker** — Mermaid validation and preview, draw.io, Word and PDF
   export.
5. **Skills and packaging** — skills, MCP prompts, Claude Code plugin, docs.

## Open decisions

- **Where it lives:** an `mcp/` folder in this repository, released on the same
  version as the two extensions (keeps shared code honest; adds a third artefact
  to every release), or its own repository.
- **Package name and npm publishing:** needs an npm token in the release
  environment and a new release workflow.
- **Server (on-prem) in phase 2 or later.** The connection model supports it; the
  verification cost is the question.

## Not yet verified

- Whether `azure-devops-extension-api` clients run in Node with a custom token
  provider.
- The PAT scope wiki search requires.
- ~~Whether draw.io's embed mode exports `xmlpng` reliably in a headless
  browser.~~ It does not: diagrams.net refuses headless browsers (HTTP 403). The
  draw.io desktop CLI is used instead.
- Whether Mermaid can report the built-in wiki's renderable subset precisely
  enough for a useful warning.
