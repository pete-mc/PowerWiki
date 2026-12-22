---
name: powerwiki-export
description: Export Azure DevOps wiki pages or whole sections to Word (.docx) or PDF with the PowerWiki MCP server, including diagrams, maths, images and the project's Word template. Use when asked to export, print, share offline, or produce a document from wiki pages.
---

# Export wiki pages to Word or PDF

Needs the PowerWiki MCP server's `export` toolset (and a Chrome, Edge or
Chromium browser on the user's machine; if the tools are not offered, say so).

1. Find the page: a pasted `link`, or `path` from `get_page_tree`. For a
   section, pass the parent page with `include_subpages: true`; subpages follow
   in tree order, each starting on a new page.
2. Word: `export_word`. By default it applies the wiki's own template
   (`/.attachments/powerwiki-template.docx`) when there is one; pass
   `template: "none"` for PowerWiki's default styling, or a local `.docx` path.
3. PDF: `export_pdf`.
4. Files go to the user's Downloads folder unless you pass `out_path` (an
   absolute path). Tell the user the full path the tool returns. Don't try to
   send the file's contents through the chat.

Exports show Mermaid and draw.io diagrams, maths, tables, images and callouts
as PowerWiki renders them. Query tables, work item titles and mentions are not
filled in yet; mention this if the page relies on them.
