---
name: powerwiki-write-page
description: Create or edit an Azure DevOps wiki page well - choose where it goes, structure it, link to existing pages, check the Markdown and save without overwriting anyone. Use when asked to write, draft, update, fix or extend a wiki page through the PowerWiki MCP server.
---

# Write or edit a wiki page

Needs the PowerWiki MCP server's `read` and `write` tools. Follow the
`powerwiki-conventions` skill for syntax.

## Before writing

1. **Find the right wiki and place.** If the user gave a link, pass it as
   `link`. Otherwise use `list_wikis`, then `get_page_tree` to see the
   structure, and `search` to find existing pages on the topic. Prefer
   extending an existing page to creating a near-duplicate. If unsure where a
   new page belongs, propose a path and ask.
2. **Read what you will change.** `read_page` returns the Markdown and a
   `version`. Keep the version: you need it to save.
3. **Collect real links.** Link to pages that exist (`get_page_tree`,
   `search`). Never invent page paths, work item numbers, query GUIDs or
   mention GUIDs.

## Writing

- Start with a one-paragraph summary of what the page is for. Use `##`
  sections below the page's title, short paragraphs, lists for steps, and
  tables for comparisons.
- Add `[[_TOC_]]` near the top of long pages, and `[[_TOSP_]]` on a parent
  page that should list its subpages.
- Diagrams: Mermaid for flows, sequences and states (`powerwiki-mermaid`);
  draw.io for free-form layouts and architecture (`powerwiki-drawio`).
- Images: upload with `upload_attachment` and use the Markdown it returns.
- Keep the page's existing style, heading levels and terminology when editing.
  Change only what the user asked for.

## Saving

1. Run `check_markdown` on the new content and fix every error (broken links,
   spaces in links, missing attachments, unclosed blocks).
2. New page: `create_page` with the path and, if order matters, `position`.
   Existing page: `update_page` with the `version` from `read_page`.
3. Pass a short `comment` describing the change; it becomes the commit message.
4. If the save reports a conflict, someone else changed the page. Read it
   again, reapply your change to the new content, and save with the new
   version. Never retry with the old content.
5. Tell the user what you changed and where (the page path), in one or two
   lines.
