---
name: powerwiki-mermaid
description: Add or fix Mermaid diagrams on Azure DevOps wiki pages - choose the diagram type, write syntax both the built-in wiki and PowerWiki render, preview it as an image and save it in the right place. Use when asked for a flowchart, sequence, state, class, ER, Gantt or other Mermaid diagram on a wiki page.
---

# Mermaid diagrams on wiki pages

With the PowerWiki MCP server, use `preview_diagram` and `add_mermaid_diagram`
(the `diagrams` toolset). On a clone without the server, write the block
yourself as below; you just can't preview it.

## Choose the type

| Showing | Use |
| --- | --- |
| Steps, decisions, process | `flowchart LR` or `flowchart TD` |
| Messages between systems or people over time | `sequenceDiagram` |
| Lifecycle of one thing | `stateDiagram-v2` |
| Data model | `erDiagram` or `classDiagram` |
| Schedule | `gantt` |
| Proportions | `pie` |

These types render in both the built-in wiki and PowerWiki. Newer types
(`architecture-beta`, `block-beta`, `sankey-beta`, `xychart-beta`, `mindmap`,
`timeline`, `quadrantChart` and others) render in PowerWiki but may not in the
built-in wiki: use them only when the user's readers use PowerWiki, and say so.
`preview_diagram` adds a note when a type is newer.

## Write it well

- Keep it small: about 15 nodes at most. Split a big process into several
  diagrams under their own headings.
- Short labels; quote labels with punctuation: `A["Save (draft)"]`.
- Don't set colours, themes or `%%{init}%%` styling: readers switch between
  light and dark themes, and PowerWiki redraws diagrams to match.
- Left-to-right (`LR`) suits wide pages; top-down (`TD`) suits long processes.

## Save it

1. `preview_diagram` with `source`, and look at the image. If it returns an
   error, fix the line it names and preview again. Check the layout reads well,
   not just that it renders.
2. `read_page` for the version, then `add_mermaid_diagram` with `source`,
   `version` and `after_heading` (the section it belongs to). It checks the
   diagram again before saving.
3. To change an existing diagram, read the page, edit the text between
   `::: mermaid` and `:::`, preview the new source, and save with
   `update_page`.

The saved form is:

```
::: mermaid
flowchart LR
  A[Request] --> B{Approved?}
  B -->|Yes| C[Deploy]
  B -->|No| D[Revise]
:::
```
