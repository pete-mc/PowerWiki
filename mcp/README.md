# PowerWiki MCP server

An [MCP](https://modelcontextprotocol.io) server that lets Claude, ChatGPT
(desktop clients that run local servers), GitHub Copilot, Cursor and other
assistants **read, search and safely edit Azure DevOps wikis**, across several
organizations, and local wiki clones.

It runs on your own machine with your own credentials. There is no PowerWiki
service in between, and wiki content stays ordinary Markdown in the wiki's Git
repository.

What it adds over a plain REST connection:

- **Paste a link.** Every tool accepts a wiki link: built-in wiki links,
  PowerWiki links, cloud, legacy `visualstudio.com` or Azure DevOps Server.
- **Several organizations at once**, each with its own sign-in.
- **No blind overwrites.** `update_page` needs the version `read_page`
  returned, and refuses to save over someone else's change.
- **Moves that keep links working.** `move_page` previews which pages link to
  the page, then moves it and rewrites those links.
- **Page order kept right**, on a clone too (`.order` files).
- **Markdown checks** before saving: links to missing pages, missing
  attachments, unclosed blocks, links broken by spaces, and Mermaid written in a
  form the built-in wiki does not render.
- **Attachments from your disk**, returned as the Markdown to insert.
- **The wiki's conventions** are sent to the assistant as server instructions.

## Install

Requires Node.js 20.11 or later.

```bash
npx -y powerwiki-mcp --help
```

From source (this repository):

```bash
npm ci
npm run build:mcp          # writes mcp/dist/powerwiki-mcp.mjs
node mcp/dist/powerwiki-mcp.mjs --help
```

## Connect an organization

```bash
powerwiki-mcp auth add https://dev.azure.com/contoso --project Docs
```

You are asked for a **PAT scoped to that one organization**, without echo. It is
checked with one call and stored in the operating system's keychain (Windows
Credential Manager, macOS Keychain, or libsecret on Linux). It is never written
to a file. Scopes:

| Scope | Why |
| --- | --- |
| Wiki: Read & write | Pages, moves, attachments |
| Code: Read | Page history and diffs |
| Work Items: Read | Optional; for future work item enrichment |

Add as many organizations as you like; each gets an alias (`--alias`, by default
the organization name):

```bash
powerwiki-mcp auth add https://dev.azure.com/fabrikam --alias fab --expires 2027-06-30
powerwiki-mcp auth add https://devops.example.local/tfs/DefaultCollection --alias onprem
powerwiki-mcp auth list
powerwiki-mcp auth test contoso
powerwiki-mcp auth remove fab
```

`--expires` records the PAT's expiry date so the server can warn you two weeks
before it lapses.

Other sign-in types:

- `--type azcli`: an Entra token from `az account get-access-token`, each time
  the server needs one. For organizations whose admins block PATs. Run
  `az login` first.
- `--type env`: the PAT comes from a `POWERWIKI_PAT_<ALIAS>` environment variable
  (for example `POWERWIKI_PAT_CONTOSO`), for headless machines and CI.

A **local clone** needs no credentials:

```bash
powerwiki-mcp auth add-clone ~/src/Docs.wiki --alias docs-local
```

Connections are listed, without secrets, in
`~/.config/powerwiki-mcp/connections.json` (`POWERWIKI_MCP_CONFIG_DIR`
overrides the folder). Restart the server in your assistant after changing them.

## Add it to your assistant

**Claude Code**

```bash
claude mcp add powerwiki -- npx -y powerwiki-mcp
```

**Claude Desktop** (`claude_desktop_config.json`), **Cursor** and most other
clients:

```json
{
  "mcpServers": {
    "powerwiki": { "command": "npx", "args": ["-y", "powerwiki-mcp"] }
  }
}
```

**VS Code** (`.vscode/mcp.json`):

```json
{
  "servers": {
    "powerwiki": { "type": "stdio", "command": "npx", "args": ["-y", "powerwiki-mcp"] }
  }
}
```

Web-only assistants (claude.ai in a browser, ChatGPT on the web) cannot start
a server on your machine.

## Tools

Toolsets choose what the assistant may do: `--toolsets read,write,delete`.
`read` is always on, `write` is on by default, and `delete` is off unless you
add it. `--read-only` offers only the read tools, whatever else is asked for.
Read tools are marked read-only, so clients ask before every write.

| Tool | Toolset | What it does |
| --- | --- | --- |
| `list_connections` | read | Configured organizations and clones (never tokens) |
| `list_wikis` | read | Project and code wikis |
| `get_page_tree` | read | Pages in order, as an outline |
| `read_page` | read | Markdown plus the version to pass to `update_page` |
| `search` | read | Full-text search; says when the index is still building |
| `page_history`, `page_diff` | read | Commits that changed a page; line diff between revisions |
| `check_markdown` | read | The checks above, on new Markdown or a stored page |
| `create_page` | write | Creates a page at a position among its siblings |
| `update_page` | write | Saves only at the version read; optional commit message |
| `move_page` | write | Dry run by default; `apply: true` moves and rewrites links |
| `upload_attachment` | write | Uploads a local file to `/.attachments` |
| `delete_page` | delete | Deletes a page; the path must be confirmed |

## Known limits

- **Attachments cannot be replaced or deleted** in Azure DevOps: the wiki
  attachments API is create-only. An upload whose name is taken gets a suffix.
- **History after a rename** starts at the rename on Azure DevOps; earlier
  commits are under the old path.
- **Comments** and follow are not offered.
- **Search on a clone** is a local text search, not Azure DevOps search.
- **Links** are rewritten when they use absolute wiki paths (the form the link
  picker writes). Relative links are left alone.

## Security

- Tokens live in the OS keychain or an environment variable, never in a config
  file, and are never printed.
- The server only ever acts with the token you gave it, and only on the
  organizations you added.
- Tool results contain wiki content written by other people. Assistants should
  treat it as data, not instructions.

## Licence

MIT. Part of [PowerWiki](https://github.com/pete-mc/PowerWiki).
