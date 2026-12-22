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
- #123 links work item 123. A saved query renders as a table with \`:::query-table <query id>\` on one line and \`:::\` on the next (the built-in wiki cannot read the one-line \`::: query-table <query id> :::\`), or as a chart with \`::: query-chart <query id> type=pie groupBy=System.State :::\` (type=pie or bar; optional title="..." and top=N). \`::: workitem-tree <work item id> depth=2 :::\` draws a work item and its children as a live diagram (depth 1-5; optional types="Epic,Feature", hideDone, direction=auto|down|right and layout=diagram|list).
- Mentions are written @<identity GUID>; do not invent GUIDs. Write the person's name in plain text when the GUID is unknown.
- Callouts: "> [!NOTE]", "> [!TIP]", "> [!IMPORTANT]", "> [!WARNING]", "> [!CAUTION]" as the first line of a blockquote.
- Maths: $inline$ and $$block$$ (KaTeX).
- draw.io diagrams are images named <name>-<revision>.drawio.png in /.attachments with the diagram embedded; never edit them as text.
- Do not hard-code colours in diagrams: the wiki follows the user's light or dark theme.

Step-by-step guidance
- The prompts powerwiki-write-page, powerwiki-mermaid, powerwiki-drawio, powerwiki-reorganise and powerwiki-export (also installable as skills) describe how to do those tasks well; powerwiki-conventions has these rules at more length.`;
