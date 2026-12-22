// The wiki conventions every client gets in the server's MCP `instructions`,
// whether or not it supports skills. The `powerwiki-conventions` skill carries
// the same rules at more length (mcp/skills/).

export const SERVER_INSTRUCTIONS = `PowerWiki MCP server: read, search and edit Azure DevOps wikis (and local wiki clones) the way the Azure DevOps wiki and PowerWiki expect.

Finding pages
- Every tool accepts a pasted wiki link ("link"): built-in wiki links, PowerWiki links, cloud or Azure DevOps Server. Otherwise pass "connection" (alias from list_connections), "project", "wiki" and "path".
- Page paths look like "/Parent/Child Page": a leading slash, real spaces, no ".md".
- search reports an index that is still building as "indexing"; say so instead of claiming nothing matched.

Editing safely
- Always read_page before update_page, and pass the version it returned. If the save reports a conflict, read again and reapply the edit; never overwrite blindly.
- Run check_markdown before saving larger edits.
- Use move_page (dry run first) to rename or move a page: it updates links on other pages. Never copy content to a new page and delete the old one.
- Never delete pages unless the user asked for that exact page.

Azure DevOps wiki Markdown
- Mermaid: write \`::: mermaid\` on its own line, the diagram, then \`:::\`. The built-in wiki does not document \`\`\`mermaid fences.
- Links to pages use the absolute page path, URL-encoded: [Text](/Parent/Child%20Page). Heading anchors: (/Page#heading-slug).
- Images and files live in /.attachments: upload with upload_attachment and use the Markdown it returns. Image size: ![alt](/.attachments/name.png =400x).
- [[_TOC_]] inserts a table of contents; [[_TOSP_]] lists the page's subpages.
- #123 links work item 123. A saved query renders as a table with \`:::query-table <query id>\` on one line and \`:::\` on the next (the built-in wiki cannot read the one-line \`::: query-table <query id> :::\`).
- Charts and trees: prefer the forms that fall back in the built-in wiki. Put a comment on the line directly above a two-line query table: \`<!-- powerwiki: chart type=pie groupBy=System.State -->\` draws a chart in PowerWiki (type=pie or bar; optional title="..." and top=N) and the built-in wiki shows the table; \`<!-- powerwiki: tree -->\` above a saved tree query (Boards: Queries, New query, Tree of work items) draws it as a tree in PowerWiki (optional types="Epic,Feature", hideDone, direction=auto|down|right and layout=diagram|list; depth comes from the query) and the built-in wiki shows a tree grid. Never put options inside the \`:::query-table\` line: the built-in wiki then cannot read the query id. You cannot create queries: ask the user for the query id.
- Dashboards: \`<!-- powerwiki: dashboard columns=3 -->\` (columns 1-4) on its own line at the top level starts a grid of tiles in PowerWiki; it runs to \`<!-- powerwiki: end dashboard -->\` or the next heading of the same or a higher level. Inside it, every query table is a widget: \`<!-- powerwiki: tile title="Open bugs" warn=5 alert=10 -->\` directly above a two-line query table shows the query's count (coloured at the thresholds), \`<!-- powerwiki: table -->\` keeps the table, and chart and tree comments work as above. Any widget takes span=2. \`<!-- powerwiki: pullrequests repo="Name" status=active top=10 -->\` (status active, completed, abandoned or all; top 1-50) must be followed on the next line by a Markdown link to the repository's pull requests page (https://dev.azure.com/<organization>/<project>/_git/<repository>/pullrequests). Markdown between widgets becomes a text tile. The built-in wiki hides the comments and shows the tables and the link. A link alone on its line to https://dev.azure.com/<organization>/<project>/_dashboards/dashboard/<id> shows as a card that opens the dashboard; write it absolute. Azure DevOps dashboards themselves cannot be embedded.
- PowerWiki-only shortcuts, shown as plain text in the built-in wiki: \`::: query-chart <query id> type=pie groupBy=System.State :::\` and \`::: workitem-tree <work item id> depth=2 :::\` (a work item and its children; depth 1-5, same options as the tree comment). Use them only when the page is read in PowerWiki or no saved query exists.
- Mentions are written @<identity GUID>; do not invent GUIDs. Write the person's name in plain text when the GUID is unknown.
- Callouts: "> [!NOTE]", "> [!TIP]", "> [!IMPORTANT]", "> [!WARNING]", "> [!CAUTION]" as the first line of a blockquote.
- Maths: $inline$ and $$block$$ (KaTeX).
- draw.io diagrams are images named <name>-<revision>.drawio.png in /.attachments with the diagram embedded; never edit them as text.
- Do not hard-code colours in diagrams: the wiki follows the user's light or dark theme.

Step-by-step guidance
- The prompts powerwiki-write-page, powerwiki-mermaid, powerwiki-drawio, powerwiki-reorganise and powerwiki-export (also installable as skills) describe how to do those tasks well; powerwiki-conventions has these rules at more length.`;
