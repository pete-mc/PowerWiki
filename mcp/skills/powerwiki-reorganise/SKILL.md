---
name: powerwiki-reorganise
description: Move, rename and reorder Azure DevOps wiki pages without breaking links or losing subpages, using the PowerWiki MCP server's move preview. Use when asked to restructure, rename, move, merge or tidy up wiki pages or sections.
---

# Reorganise wiki pages

Needs the PowerWiki MCP server's `write` tools.

## Plan first

1. `get_page_tree` on the section to see the current structure and order.
2. Write the plan as a short list of moves (`old path -> new path`) and show it
   to the user before changing anything when more than one page moves.
3. A page's subpages move with it. Check none would end up under the wrong
   parent.

## Move or rename

1. `move_page` with `path` and `new_path`, **without** `apply`. This is a dry
   run: it lists the pages whose links will be rewritten and checks the target
   is free.
2. If the result is what you expect, call it again with `apply: true`. Use
   `position` to place the page among its new siblings (0 = first).
3. Do moves one at a time, parents before children, and re-run the dry run if
   an earlier move changed the tree.
4. Afterwards, `get_page_tree` to confirm the result and report which pages
   moved and how many links were updated.

## Don'ts

- Never rename by creating a new page and deleting the old one: that loses
  history and breaks links.
- Relative links aren't rewritten; mention any the dry run can't cover.
- Merging pages: move the content into one page with `update_page`, then ask
  the user before deleting the other (deleting needs the `delete` toolset and
  the exact path confirmed).
