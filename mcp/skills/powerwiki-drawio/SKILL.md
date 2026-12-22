---
name: powerwiki-drawio
description: Create or change draw.io diagrams on Azure DevOps wiki pages through the PowerWiki MCP server - write clean mxGraph XML, check the rendered image, and revise existing diagrams from their embedded XML. Use for architecture, network, cloud and free-layout diagrams where Mermaid's automatic layout is not enough.
---

# draw.io diagrams on wiki pages

PowerWiki stores a draw.io diagram as a PNG in `/.attachments` with the diagram
XML embedded (`<name>-<revision>.drawio.png`). Readers see the image in any
wiki; PowerWiki users can open it in the draw.io editor.

Needs the PowerWiki MCP server's `diagrams` toolset. Creating or changing a
diagram also needs the draw.io desktop app on the user's machine. If a tool
answers that the app is not installed, tell the user, show the install command
it gives, and ask whether to install it. Run that command only with their
agreement and only if you can run commands; otherwise they run it. Then call the
tool again (no restart is needed). If they would rather not install it, offer a
Mermaid diagram instead. Never edit a `.drawio.png` as text or upload a hand-made PNG.

## Mermaid or draw.io?

Use Mermaid (`powerwiki-mermaid`) for flows and sequences that lay themselves
out. Use draw.io when position matters: architecture, networks, cloud
resources, swimlanes, floor plans, or a diagram the team will keep editing by
hand.

## Write the XML

```xml
<mxfile>
  <diagram name="Page-1">
    <mxGraphModel>
      <root>
        <mxCell id="0"/>
        <mxCell id="1" parent="0"/>
        <mxCell id="web" value="Web app" style="rounded=1;whiteSpace=wrap;html=1;" vertex="1" parent="1">
          <mxGeometry x="40" y="40" width="160" height="60" as="geometry"/>
        </mxCell>
        <mxCell id="db" value="Database" style="shape=cylinder3;whiteSpace=wrap;html=1;" vertex="1" parent="1">
          <mxGeometry x="300" y="30" width="100" height="80" as="geometry"/>
        </mxCell>
        <mxCell id="e1" value="SQL" style="endArrow=block;html=1;" edge="1" parent="1" source="web" target="db">
          <mxGeometry relative="1" as="geometry"/>
        </mxCell>
      </root>
    </mxGraphModel>
  </diagram>
</mxfile>
```

- Always include cells `0` and `1`; every shape and edge has `parent="1"`
  (or a container's id).
- Give cells readable ids (`web`, `db`), and connect edges by `source` and
  `target` so they follow the shapes when someone moves them.
- Lay shapes out on a grid (multiples of 10 or 20) with even spacing; leave
  room for edge labels.
- Keep colours neutral or a light fill with a darker stroke of the same hue
  (`fillColor=#dae8fc;strokeColor=#6c8ebf;`): the image is stored with a white
  background and must read in both themes.
- Use built-in shape styles (`shape=cylinder3`, `ellipse`, `swimlane`,
  `shape=mxgraph.azure.*`, `shape=mxgraph.aws4.*`) rather than images.
- Escape `&`, `<`, `>` and `"` in labels.

## Add, check, revise

1. `read_page` for the version, then `add_drawio_diagram` with `xml`, a
   `title` (used for the file name and alt text), `version` and
   `after_heading`.
2. Look at the image it returns. If labels overlap or the layout is cramped,
   fix the XML and use `update_drawio_diagram`.
3. To change an existing diagram: `get_drawio_diagram` (with `index` if the
   page has several) returns its XML. Edit that XML, keeping ids and styles you
   don't need to change, then `update_drawio_diagram` with the page version.
   In Azure DevOps this stores a new revision and repoints every page that
   shows the diagram.
