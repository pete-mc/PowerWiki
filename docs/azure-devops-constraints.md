# Azure DevOps API and build constraints (reference)

Measured constraints and traps that have already cost real time. Summarised in `AGENTS.md`; the detail lives here unchanged. Do not re-litigate the ones marked ruled out.

The wiki **attachments API is create-only**. `PUT .../attachments?name=` returns
201 the first time and then fails with HTTP 500 `"The path '/.attachments/…'
specified in the add operation already exists. Please specify a new path."` for
that name — `If-Match` makes no difference, and there is no update or delete
endpoint. This was probed exhaustively: every other method (DELETE, POST, PATCH,
HEAD, GET) returns 405 with `allow: PUT`, on every api-version from 4.1 to
7.2-preview, and deleting a page does not cascade to its attachments. Don't
re-litigate it — a stored attachment cannot be replaced or removed without
`vso.code_write`. The pages API *can* update in place but always writes `<path>.md`, so
it cannot store a binary. Anything needing mutable binary content therefore has
to write a new file and repoint its references (see `src/drawio/`), unless the
extension takes `vso.code_write` to push to the wiki repository directly — which
would force every organization to re-approve the extension, so don't.

**Azure DevOps Server uses the backing Git remote's base for Git API URLs.** The
Wiki API's `remoteUrl` is a web URL (`.../_wiki/wikis/<id>`), not a Git remote,
so it cannot build a Git Items URL. Ask the Git client for the backing
repository's `remoteUrl`; it can take the modern Services form
`https://dev.azure.com/{org}/{project}/_git/{repository}`, a legacy Services
form `https://{org}.visualstudio.com/{project}/_git/{repository}`, or an Azure
DevOps Server form with a collection and, optionally, a virtual directory, such
as `https://server/tfs/{collection}/{project}/_git/{repository}`. For all of
them, derive the API base from everything before `/_git/`, rather than
reconstructing it from an organization and project. That preserves Server
collection and virtual-directory paths. Measured on Azure DevOps Server with a
`/DefaultCollection/test` base: the Git Items URL rendered a stored attachment;
the old fallback request to `/.attachments/<name>` returned 404. Direct absolute
attachment URLs must match that origin and base path; CDN attachment URLs are
handled separately.

**A code wiki's page writes must name its branch.** A project wiki has one
branch and every pages call can omit `versionDescriptor`. A code wiki (a Git
folder published as a wiki) reads fine without one, but creating and editing a
page fail with `"The versionType should be 'branch' and version cannot be
null Parameter name: versionDescriptor"` (issue #85). Measured on a code wiki:
create, edit, move, delete and attachment upload all return that 400 without
the branch and succeed with it; reads succeed either way. The client therefore sends
`versionDescriptor.version=<versions[0]>&versionDescriptor.versionType=branch`
on every pages, pageMoves and attachments request to a code wiki, reads included
so reads and writes agree on the branch, and nothing extra to a project wiki
(`wikiBranch` in `src/wiki/AzureDevOpsWikiRepositoryClient.ts`). A code wiki with
several published versions is edited on its first one, the one PowerWiki shows.
A code wiki's attachment upload also answers with the *repository* path
(`/docs/.attachments/x.png` for a wiki mapped to `/docs`), not the wiki path a
project wiki returns; `wikiAttachmentPath` trims it to `/.attachments/x.png` so
the mapped folder is not added twice when the page renders.

**Signing in drops the URL fragment, so a shareable link cannot rely on the
hash alone.** An unauthenticated request for a hub URL is answered with a 302 to
`*.vssps.visualstudio.com/_signin?...&reply_to=<url>`. `reply_to` is built
server-side, where the fragment never arrives, and the `Location` carries a
fragment of its own (`#ctx=...`), which replaces the user's instead of letting the
browser keep it. A PowerWiki deep link (`...wiki#/Page`) therefore opened the
wiki's home page the first time in a browser session, and worked the second time
only because no redirect happened once signed in. The query string survives
(`reply_to` includes it), so `buildHubPageUrl` writes the route to `?route=` as
well as to the hash. The hub host also writes `?route=` alongside every hash it
sets, so the URL in the address bar - what people actually copy - survives
sign-in too; before it did, that URL held the route only in the hash, and
opening it in a browser with no session showed the home page. Reading prefers a
route in the hash (the page on screen) and falls back to `?route=` when sign-in
has left `ctx=...` or nothing (`withQueryRoute` in
`src/host/azureDevOpsWikiHost.ts`). Check the redirect with
`curl -sD - -o /dev/null "https://dev.azure.com/<org>/<project>/_apps/hub/<id>?route=/x"`.

**Once the route is in the query, Back and Forward stop reaching the
extension.** Measured on Services (#138): `setQueryParams` replaces the current
history entry's query (one entry per navigation, not two), but when Back or
Forward changes the query *and* the hash, the host does not call
`onHashChanged`. The address moves and the page does not; with the route in the
hash alone (public 1.10.3) Back worked. `withQueryRoute` therefore also polls
`getHash()` every 500 ms while the page is visible, delivers each change once
whichever source sees it first, and discards a poll that crossed one of its own
`setHash` calls. A hash changed outside PowerWiki leaves the query behind, so
delivering a change also rewrites `?route=` (#139). `pw:verify` checks one Back
press, the query after Back, and a copied URL with its hash dropped.

**The host reads a raw `+` in the hash as a space, and the navigation service
can be slow to arrive.** Measured on 1.11.1 (AB#1967): a route written with
`encodeURI` kept `+` raw, the host stored it as a space, and the hash poll then
took the host's spelling for a navigation and opened "Page not found" (and
rewrote `?route=` to match). Routes are now written with each segment escaped
as a URI component (`encodeRoutePath` in `src/app/wiki/routePath.ts`, used by
both hosts), and the poll compares hashes decoded, with `+` read as a space. On
a throttled cold load the navigation service took more than the three seconds
the hub used to wait; the iframe's own hash never holds the route, so the link
opened Home and host navigation stayed off for the session (5 of 9 runs). The
hub now waits up to 20 s, showing "Loading wiki", and if the service still
arrives later it is adopted and its route applied unless the user has already
moved. `pw:verify` opens a `+` page by `?route=` alone.

**Wiki search is a different service on a different host, and it reports
trouble as success.** Search lives on `almsearch.dev.azure.com`, not
`dev.azure.com`, and `azure-devops-extension-api` ships no Search client — hence
the hand-rolled request in `src/wiki/wikiSearch.ts`, with the token-authenticated
POST kept separately in `src/wiki/wikiSearchTransport.ts` so the request building
and response mapping stay testable without a network. The `vso.wiki` scope
already covers searching, so this needs no new scope. The trap: an organization
whose index is not ready answers a *valid* query with HTTP 200, `count: 0` and an
`infoCode` saying why. Rendering that as "no results found" tells the user their
content is missing when the index is merely still building, so every status
`interpretInfoCode` can return has to reach the UI. Search snippets arrive
wrapped in the service's own `<highlighthit>` markup around wiki content, so they
are parsed into `{ text, isMatch }` segments and rendered as React text nodes —
they must never reach `innerHTML`.

**Do not call Azure DevOps Server's Elasticsearch service directly.** Server
installs Wiki Search as an Azure DevOps-managed extension backed by a modified
Elasticsearch service; its address and credentials are administrator-managed,
not a browser API. Server instead exposes a collection-local browser route at
`<collection-uri>/<project-guid>/_apis/search/wikiSearchResults?api-version=7.1`.
Its result shape matches Services, but its request requires `filters: {}` and
limits pages to 25 items. Its browser contract is `Vss-Fetch` plus the
same-origin session cookie. Keep the collection URI's virtual-directory path
(for example `/tfs/Collection/`), and never send a Server token to
`almsearch.dev.azure.com`. Older Server versions omit `host.isHosted`; only an
explicit `true` identifies Services.

**The work item form tab cannot have an icon, and cannot be icon-only.**
Microsoft documents it plainly on the extensibility-points reference: `icon` and
`iconName` "work for hubs, menus, and toolbars only. They don't work for tab
contributions." The `ms.vss-work-web.work-item-form-page` schema exposes only
`name` and `uri`, and `name` is the sole source of the tab's label — the on-prem
layout XML confirms it, where `<ControlContribution>` takes a `Label` and
`<PageContribution>` takes none. Azure DevOps *does* render icon-only pivots on
that form (History, Links, Attachments), but does not expose the capability to
extensions.

`media/screenshots/powerwiki-workitem.png`, shot against the published build, is
the proof: the same `media/logo_new.png` renders beside the hub entries in the
left rail and is absent from all three "Power Wiki" form tabs. The `icon` on that
contribution was therefore dead weight and has been removed. Don't add it back,
and don't try to shorten the tab to a glyph by blanking `name` — an unlabelled
tab is not a documented state, and the one approximation (an emoji in `name`) is
unthemed and unreadable to a screen reader.

**The work item form must never write the browser's URL.** This is the cause of
the "the modal closes by itself" reports, and it is measured rather than
deduced. The host navigation service (`ms.vss-features.host-navigation-service`)
writes the **top page's** URL, not the extension iframe's. Azure DevOps keeps the
open work item dialog in that same URL: an item opened from a backlog or board is
`..._backlogs/backlog/<team>/Issues?workitem=601`. So a hash written from the tab
is a route change on the page the dialog belongs to, and the dialog is dismissed.

Driving the canary with `tools/pw/`, opening 601 from the backlog and clicking the
tab took the URL from `?workitem=601` to
`?workitem=601#/PowerWiki%20Showcase/Mermaid%20Gallery`, and the `[role="dialog"]`
count went 1 → 0 in the same step. Any action that changes the active page did it:
selecting a linked page, and linking a new one (which then opens it). Full screen
was unaffected, because there is no dialog for the route change to dismiss — which
is exactly why it looked intermittent and unrelated to what the user had clicked.

`getNavigation()` therefore returns `undefined` on the `workItem` surface, and the
route lives on the iframe's own URL instead. The app already supports a host with
no navigation service — the sandbox has none — so this degrades to not restoring a
page across a reload, on a surface where a URL into one tab of one work item was
never a place anyone links to. `buildPageUrl` is untouched, so the shareable link
to the page itself still works. `azureDevOpsWikiHostNavigation.test.ts` pins it,
including that the hub still asks, so the check cannot pass vacuously.

**The work item form iframe is not sandboxed at all, so `window.confirm` works
there.** This was an open worry — a VS Code webview is sandboxed without
`allow-modals`, where `confirm()` returns false *silently*, and nobody had
checked whether the form page behaves the same way. Measured against the
published 1.4.2 build: the extension iframe on the work item form carries **no
`sandbox` attribute**, and clicking the rail's unlink button raises a real
`confirm` (Playwright's `dialog` event fires with the button's own message). So
`browserDialogs` is sound on this surface and no
`IHostPageLayoutService.openMessageDialog` fallback is needed. Do not re-open
this without a new measurement; the answer is a property of the host, not of our
code.

**What is still unverified about that surface:**

- Whether `openWorkItem()` called from *inside* a dialog stacks, replaces, or
  closes it. Undocumented. The one call that provably navigated the open form was
  the rail's old "Manage links…" button, on the item already on screen, and it is
  gone.

Ruled out, so do not re-investigate: PowerWiki binds no hover, pointer, focus or
blur handler anywhere, and DOM events do not cross an iframe boundary, so nothing
here can propagate an `Escape` or a click to the host dialog's dismiss handler.
Chrome's removal of `alert`/`confirm`/`prompt` in cross-origin iframes is **not** a
factor — it shipped in Chrome 92, broke the web, was rolled back, and is marked
"No longer pursuing".

One thing that *is* documented: a `work-item-form-page` contribution is unloaded
the moment the dialog closes, which is why `onSaved` has to be observed from a
`ms.vss-work-web.work-item-notifications` contribution instead.

**The hub iframe cannot go browser-fullscreen.** `document.fullscreenEnabled`
is `false` inside the extension's iframe (measured with `pw:verify`, 1.8.0), so
`requestFullscreen()` cannot reach past the Azure DevOps header and navigation.
Azure DevOps' own full-screen mode can:
`IHostPageLayoutService.setFullScreenMode` (`ms.vss-features.host-page-layout-service`),
exposed as `WikiHost.fullScreen` and used by the draw.io dialog's Maximize. It is
not offered on the work item form, where the tab sits inside the work item dialog.

**The hub iframe can host third-party frames; a VS Code webview effectively
cannot.** Azure DevOps' Content-Security-Policy applies to its own top page, not
to frames nested inside the extension's iframe, which is an https page on the
extension CDN: the draw.io editor (`embed.diagrams.net`) has always loaded there,
and link embeds (AB#1948) rely on the same. What the hub iframe does *not* allow
is full screen (above), so an embedded player's full-screen button is inert. A
VS Code webview has a `vscode-webview:` origin, so a nested frame gets no
Referer, and YouTube refuses to play without one (player error 153); Power BI's
secure-embed sign-in is documented not to work inside desktop applications. So
`capabilities.embeds` is off in VS Code and its CSP gains no `frame-src` hosts.
Unverified: whether Azure DevOps Server installations serve extension content
over https (Power BI secure embed requires an https host page).

**PowerWiki cannot selectively invalidate the built-in Wiki's page-tree cache.**
The native Wiki is a separate Azure DevOps hub, outside PowerWiki's iframe.
On Services, a native Wiki open in another tab did not show a page added in
PowerWiki until a browser reload. A page created through the REST API behaved
the same way, so this is not specific to PowerWiki. In a single-tab Services
test, navigating through the project menu from Wiki to PowerWiki and back via
Overview showed the new page without a reload. On Server, switching from the
native Wiki to PowerWiki, creating a page, and returning without a reload left
the new page absent until refresh. The extension SDK exposes host navigation and a
whole-host `reload()`, but no native-Wiki lifecycle, tree-refresh,
cache-invalidation, or cross-tab broadcast API. A host reload can refresh only
the creator's current tab; it cannot affect other users or tabs.

People who have the built-in Wiki open may need to refresh it to see a page
added elsewhere. In the tests above, a browser reload rebuilt the tree from the
backing wiki.
PowerWiki cannot trigger that selective refresh because the native hub's DOM
and private client cache sit outside its iframe; relying on those internals
would be unsupported and brittle.

**On a phone (AB#1978, measured 22 Dec 2026).** Against canary 1.20.0.125,
using Playwright with Edge on Windows and Chromium device emulation (Pixel 7:
412x839, DPR 2.625, an Android user agent with Client Hints, and touch). No
real phone was used. The only real-device data point is that the owner reports
the canary "looks good" on a Samsung Galaxy Fold in Edge for Android, with no
detail of screen or layout. Earlier on the Fold's cover screen, Azure DevOps
showed its compact top bar with a menu button and no left navigation.

*Measured:*

- **Azure DevOps serves its mobile chrome to a mobile user agent.** It shows a
  48px top bar and no left navigation, and the extension frame starts at x=0 and
  takes the full width below the bar. A cold `?route=` link opened in a fresh
  tab with the mobile user agent reached PowerWiki's routing. A mistyped path
  showed "Page not found", as on the desktop.
- **Azure DevOps' page has an empty viewport meta (`<meta name="viewport"
  content="">`).** With true mobile emulation the top page therefore lays out
  at **980 CSS px** and is shown zoomed out (`visualViewport.scale` 0.42 on a
  412px screen). The extension frame is 980x1947, so PowerWiki picks its
  **medium** layout, not narrow. The frame's own viewport meta does not apply,
  because the browser ignores viewport meta in a subframe. Inside the frame
  `screen.width` is still 412, so the frame *can* tell that it is in a
  zoomed-out page (`innerWidth` 980 > `screen.width` 412). Caveat: this needs
  the frame in the page's renderer (`--disable-site-isolation-trials`), which
  matches typical Android. As a cross-origin OOPIF, Chromium's emulation gives
  the frame an inconsistent 373px viewport that matches no real device, and
  screenshots under mobile emulation are garbled. Treat those numbers as
  emulation artefacts.
  **A real phone disagrees (22 Dec 2026):** on a Samsung Galaxy Fold in Edge
  for Android, canary 1.20.0.125 showed PowerWiki's **narrow** layout (the ≡
  page-tree button left of the title), so the frame was phone-width there. Treat
  the 980px result as an emulation artefact unless another real device shows
  it; iPhone Safari is still unchecked.
- **The iframe has no `allow` and no `sandbox` attribute.** Permissions Policy
  inside the frame denies `web-share`, `clipboard-write`/`-read`, `fullscreen`,
  `camera`, `microphone`, `geolocation`, `screen-wake-lock` and `local-fonts`,
  and allows `storage-access`. With a real click (user activation):
  - `navigator.share` exists, `canShare({url})` is `false`, and `share()`
    rejects with `NotAllowedError: Permission denied`.
  - `navigator.clipboard.writeText` rejects (blocked by permissions policy).
    **`document.execCommand("copy")` from a click succeeds.**
  - `requestFullscreen` gives `TypeError: Disallowed by permissions policy`, and
    a wake lock is `NotAllowedError`.
  - `navigator.vibrate` returns `true`; whether a device buzzes is unmeasured.
- **`<input type=file accept="image/*" capture="environment">` opens a file
  chooser from a click in the frame.** Desktop Chromium has no `capture`
  property, so whether Android offers the camera directly is unmeasured. The
  capture attribute does not need the `camera` policy.
- **`visualViewport` exists in the frame and fires `resize` when the host
  resizes the frame,** for example on rotation or a shorter window. Pinch zoom
  works on the top page, because the empty viewport meta does not disable it,
  but the frame does not see it: its `visualViewport.scale` stays 1.
  `env(safe-area-inset-*)` is 0px in the frame. `navigator.virtualKeyboard`
  exists, but the frame cannot control the top page's keyboard behaviour.
- **Rotation follows.** At 839x412 the frame is 839px wide and PowerWiki
  switches to medium, with the tree docked. The Azure DevOps bar (48px) and
  PowerWiki's header (77px) together take 125 of the 412px height.
- **Offline storage is unavailable or unsuitable.** `navigator.serviceWorker`
  exists, but registration on the extension CDN path fails: the CDN does not
  serve our script, and the path is versioned per release, so a worker could
  never outlive an update. The Cache API, `localStorage` and IndexedDB all work
  in the frame. These are partitioned storage, keyed to `dev.azure.com` plus the
  CDN origin.
- **Speed.** These figures use CDP throttling of 9 Mbps down, 1.5 Mbps up and
  150 ms RTT, with CPU ×4, a mobile user agent at 412px, and the frame
  in-process. Each figure is the median of 3 runs, measured from navigation to
  the page's first readable text.

  | Page | Cold | Warm |
  | --- | --- | --- |
  | Home | 7.1 s | 4.1 s |
  | Largest page (7 KB of Markdown) | 7.2 s | 4.8 s |
  | Page 5 levels deep (1 run) | 11.0 s | 5.6 s |

  Unthrottled and warm, Home takes about 3.1–3.3 s. PowerWiki's shell mounts at
  about 3.0 s cold and 0.85 s warm. About 1.5–2 s passes between the shell
  mounting and the first wiki call. The REST chain before first text is fully
  sequential, at about 580 ms per call cold and 300 ms warm:
  1. `wikis`
  2. `git/repositories/{id}` for each wiki, in parallel. This is the clone URL,
     awaited inside `getWikis`.
  3. `pages?path=/&recursionLevel=1`
  4. `pages?path=<target>`
  5. One `pages?path=<ancestor>` for each ancestor level, one after another.

  Where the 1.1–1.4 s before the first wiki call goes (measured on 1.20.0.126,
  throttled and warm, from the messages the host sends the frame): the SDK
  handshake answers about 350 ms after the frame's document loads; the REST
  clients' location-service lookups take another 350 ms, and their resource
  area lookups 300 ms more; the first access token then took 450 ms. The
  navigation service and its hash had both answered long before the token, so
  waiting for the route was never the slow part, but the wiki list was only
  asked for after it. Since AB#1983 the hub asks for the navigation service,
  the wiki list and a token as soon as the SDK is ready; the wiki list no
  longer waits for the clone URL; the root list, the page, its ancestors'
  lists and the clone URL go out together; and a return visit starts from the
  wiki list and page tree kept in the frame's localStorage (names and paths
  only, never page content).
  The budget that follows from this is in `docs/testing-layers.md`.

*Unmeasured:* WebKit and iOS Safari, since the signed-in profile is Chromium
only. Also unmeasured: a real on-screen keyboard (`interactive-widget`, whether
the frame is resized or overlaid), the camera behind `capture`, haptics, Edge
for Android's own text scaling, and whether a real device keeps the frame
in-process.

**Anything read back out of the rendered DOM has not been sanitized.**
`sanitizeRenderedHtml` runs once, before the HTML is inserted; the preview's
enrichers then read attributes back out and write them to real sinks. DOMPurify
leaves `data-*` attributes untouched (it validates URIs only on known
attributes such as `src`/`href`), so a page author can plant any value in one
with raw HTML. An enricher that copies such a value into a URL sink therefore
bypasses the sanitizer — validate it first, as `enrichImages` does via
`toSafeImageUrl` (`src/rendering/safeImageUrl.ts`). This was CodeQL's
`js/xss-through-dom` finding; keep new enrichers to the same rule.

Note the shape of that guard: it **returns the parsed value**, and the caller
assigns *that*. A boolean `if (isSafe(x)) use(x)` does not fix the problem — the
original untrusted string still reaches the sink, the check and the sink can
drift apart later, and CodeQL keeps reporting it (correctly). Validate by
replacing the value, not by asserting about it.

**markdown-it 15 removed its deep export paths.** `markdown-it/lib/token.mjs`
and `markdown-it/lib/rules_inline/state_inline.mjs` no longer resolve — the
package only exports `.` and `./browser`. Import the types by name from the
package root instead (`import type { MarkdownIt, Token, StateInline } from
"markdown-it"`). The root's *default* export is the callable constructor, while
`MarkdownIt` itself is only a type, so a module needing both must import them
separately (see `createMarkdownRenderer.ts`). `Token` has no runtime export at
all: build tokens with the constructor the parser exposes as `state.Token` (see
`adoWorkItemsPlugin.ts`). Attribute values are now typed `string | number`, so
`attrGet`/`attrs[i][1]` need normalising where a string is required.

**The webpack build transpiles only; `tsc` is what checks types.** TypeScript 7
is the native compiler port and no longer exposes the JS compiler-host API that
`ts-loader` drove, so the bundle is produced by `esbuild-loader` instead. That is
safe because `tsconfig.json` sets `isolatedModules`, which makes TypeScript
guarantee every file can be transpiled on its own — but it does mean **a type
error will not fail `npm run build`**. Always run `npm test` (which runs
`tsc --noEmit` first); CI runs both. Keep the loader's `target` and `jsx` options
in step with `tsconfig.json` if you change either.

Node 24.15+ is required to build and test (jsdom 30 and its undici 8 dropped
Node 20, which is EOL). This affects contributors and CI only — the extension
itself runs in the browser.

Mermaid is loaded as a lazily-imported async chunk (`import("mermaid")` in `renderMermaidDiagrams`) to keep the initial hub bundle small, and webpack uses `output.publicPath: "auto"` so those chunks load from the extension's own CDN `dist/` path. Mermaid 13 splits each diagram type into its own async chunk, and the plugins `renderMermaidDiagrams` registers fetch their engines only on demand: ELK (about 1.4 MiB) when a diagram uses `layout: elk`, MathJax (about 1.8 MiB) for `$$…$$` in a label, Rough.js for `look: handDrawn`. `renderMermaidDiagrams` pins dagre per diagram type so ordinary pages never load ELK. Do not reintroduce a single-chunk limit (`LimitChunkCountPlugin`); if you change the webpack config, confirm Mermaid still renders in the iframe with `npm run pw:verify`.
