# Architecture

WorldNotes is a single Fastify application: a Postgres-backed pages store, an
OIDC auth layer with per-account roles, a server-rendered read path for
visitors (anonymous access can be switched off from `/admin`), and a
client-side inline markdown editor that **replaces** the read view for
editors/admins (the editor lives at `/{slug}` too).

```
Browser (anonymous)                  Browser (authenticated)
   │ GET /{slug}  (SSR, ETag)          │ GET /{slug} → client editor bundle
   ▼                                   │ PUT /api/pages/{slug} (If-Match)
┌──────────────────────────── Fastify ────────────────────────────┐
│ core static renderer (SSR) ── bounded LRU + ETag                │
│ / → home|index · /all · /search/{terms} · /{slug} catch-all    │
│   (editor for editor|admin, LAST) · 404/403 status documents  │
│ OIDC RP (state+PKCE+nonce) ── AES-GCM cookie sessions (claims)  │
│ role resolver ── users row per request (sole req.user writer)   │
│ /api/pages CRUD ── requireRole(editor|admin) + same-origin      │
│ /api/settings, /api/users/role ── requireRole(admin)            │
│ login-only gate ── settings.requireLogin (HTML 403 / JSON 403)  │
│ /api/settings ── SettingsRepository ── key/value table          │
│ /api/users/role ── UsersRepository (advisory-locked guard)      │
│ /api/media[/photos] ── MediaRepository (pg bytea) ── /media/{id}│
│ /api/themes CRUD ── ThemeService/ThemesRepository ── requireRole(admin) │
│ @fastify/static /assets/* (dist/client) · /icons/* (public)     │
└──────────────────────────────────────────────────────────────────┘
                              │ pg pool + advisory-locked migrations
                              ▼
              PostgreSQL `pages`, `settings`, `media`, `users`, `themes`
```

## Source layout

| Directory     | Runs in        | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------- | -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/core/`   | browser + node | The ONE render engine: line tokenizer + document-level **block pass** (`document.ts` — fenced code, pipe tables as multi-line regions; `cachedDocument` memoises the last pass so the decoration walker, key commands and table controls share one parse per document version), content plugins (each with a static `renderToHTML()`, a DOM-free `decorate()` for the editor, optional pure `keymap` commands and `rewriteLink`; block plugins add a declarative `BlockDef`; one table row splitter `splitRow` in `plugins/table.ts`; pure table commands in `plugins/table-ops.ts`), DOM-free static renderer (`static-renderer.ts`, used by the SSR read path), decoration walker (`decorate.ts`), pure edit helpers (`text-edit.ts`), the CodeMirror 6 editor (`editor.ts` mount, `editor-session-nav.ts` page switching/sessions, `cm6/` view/commands/live preview/widgets/table controls/page sessions/images/theme), DOM-free autosave (`editor-save.ts`), header chrome sync (`editor-chrome-sync.ts`), shortcut table (`shortcuts.ts`), pure formatting (`editor-format.ts`), toolbar + link field, plugin registry, `PageStore` contract, editor stylesheets (`styles.ts`) |
| `src/client/` | browser        | Editor bootstrap: `main.ts` mounts the editor over `api-page-store.ts` (fetch + versions + last server-confirmed text + conflicts), follows the shown page's live events (`live-sync.ts`) and builds the header actions (Search / All pages / sign-out; no Admin link — admins visit `/admin` directly)                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `src/server/` | node           | Fastify app: config, auth (OIDC/sessions/role resolver/login gate), DB (pool/migrations/repositories incl. users and OAuth), `pages/` (the one page-write service, the token-API/MCP operations layer, content hash, link extraction, snippets), `oauth/` (authorization-server helpers: config, credentials, CIMD fetcher, bearer verification, CORS, form bodies), render (reader adapter over core static renderer, layout, status documents, title extraction), routes, LRU cache |
| `src/shared/` | both           | Env-agnostic code: `slug.ts` policy, `roles.ts` (role enum, single source of truth), `url-policy.ts`, `url-helpers.ts`, `dto.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

Boundary rules (enforced by tooling):

- `src/shared` may be imported everywhere and must touch no platform APIs
  (ESLint gives Node globals only to `src/server`; core/client tsconfigs use
  `types: []`).
- The server may import DOM-free parts of `src/core` (tokenizer, navigation).
  A node-project smoke test (`src/server/__tests__/node-smoke.test.ts`) fails
  if any top-level DOM usage creeps in.
- **Single renderer:** the read path IS the core engine —
  `src/server/render/reader.ts` wraps `renderDocumentHtml` from
  `src/core/static-renderer.ts` (import it directly, never the core barrel).
  The reader emits plugin `renderToHTML` output: `div[data-line]` lines,
  dimmed `wn-punct` markers, literal markdown source; multi-line blocks
  arrive as `div.{wrapperClass}[data-block]` regions grouped generically
  (plugins declare detection + metadata via `BlockDef` — there are no
  structural render hooks). The editor is a CodeMirror 6 view over the exact
  markdown source: `decorate.ts` walks the SAME `buildDocument` model and
  asks each token's plugin `decorate()` for `DecorationSpan`s (line classes,
  marks, hidden punctuation, replace/widget stand-ins), which
  `cm6/live-preview.ts` maps to CM6 decorations. Each token has ONE decision
  site — its plugin, where `decorate` and `renderToHTML` share the same
  helpers (href/src safety, link class, link base). Grammar lives only in
  `src/core/plugins/` and the block pass (`src/core/document.ts`); parity
  tests compare the editor's collapsed text and class vocabulary with the
  reader's. Sanctioned divergences: internal links are `<a href>` statically
  but a `data-page` span in the editor; table column widths are
  proportional in the editor only (the reader keeps equal flex cells); and
  `BlockDef.inactiveLineClass` (the collapsed table separator) is
  editor-only.
- **Admin-trusted HTML is the one raw sink:** the `headerHtml`/`footerHtml`
  settings are emitted verbatim — on the read path by `render/layout.ts`
  inside `<main>`, and in the editor via the config embedded by
  `render/editor-shell.ts`, which the client injects with `insertSiteBands`
  (`src/core/editor-dom.ts`) around the content column. Everything else on
  the read path is escaped or safety-gated inside the plugins (href/src
  policy, no raw-HTML markdown plugin); these bands are deliberately outside
  that invariant and writable only via `PUT /api/settings` (**admin role** —
  see `docs/api.md` trust model). The `/admin` tabs omit the bands so
  broken branding can never hide the recovery form.
- **Nav-page links are engine-extracted chrome:** the `navSlug` setting
  designates a page whose top-level list items containing internal links
  become header nav links (reader layout + editor shell). Extraction
  (`src/server/render/nav.ts`) rides the ONE engine — `buildDocument` + the
  shared inline scan — so list-marker grammar, fence/table regions, and
  image-vs-link precedence can never drift from the rendered page; hrefs are
  `validateSlug`-gated (the same charset guard that makes wiki-link hrefs
  injection-safe). The parse is memoized in the render cache under
  `nav:{slug}`; a nav-page write evicts it, a `navSlug` change is
  self-busting (different key + settings revision). Chrome, not renderer
  grammar.
- **Link state (existing vs missing page) rides the ONE engine, with
  existence resolved BEFORE render:** internal links (`[[wiki]]` and
  `[text](internal)`) get `wn-link-missing` when the target is known not to
  exist — chosen in one place (`plugins/link-class.ts`, `wikiLinkClass`) for
  both plugins and both surfaces, driven by an optional `pageExists(slug)`
  on `StaticRenderContext` / `DecorateContext` (`true`/`false`/`undefined`;
  **unknown renders like an existing page** — a false "missing" is worse than
  a missed one). Reader: `render/reader.ts` collects the document's link
  slugs (`core/link-slugs.ts` records what the plugins ask during a real
  render, so nesting/fences cannot drift), answers them with ONE
  `PagesRepository.existing()` query, and renders synchronously with the
  result. Because cached article HTML now depends on OTHER pages' existence,
  `app.ts` `invalidate(slug, change)` clears the whole render cache on page
  create/delete (`PageWriteChange` from `pages/page-service.ts`); content-only
  writes keep per-slug eviction. Editor: `EditorOptions.pageExists` is a
  `PageExistenceResolver` (core stays transport-agnostic); the client's
  `link-existence.ts` seeds from the shell embed (`#wn-page.linkExists`,
  computed server-side with the same `resolveLinkExistence`), batches
  further lookups to `GET /api/pages-exist` (150 ms debounce, 60 s
  staleness, failures stay unknown) and records its own saves/deletes. Answers
  arriving after render re-class links by re-running decorations with a fresh
  `pageExists` (`refreshLinks` in `cm6/view.ts`), never by touching the
  document. Styling is CSS-only (`styles.ts`; tokens in `docs/theming.md`).
- **Page titles are one rule, `core/page-title.ts`:** a page's title is its
  first H1 (block-aware, so fenced `# x` never counts), else its humanized
  slug. The server stores it in `pages.title` on every create/save/move
  (request bodies carry no title). Reader: the tab title is the stored
  title, and every breadcrumb crumb is its ancestor's stored title (one
  `PagesRepository.titles()` query on a cache miss; crumbs are cached with
  the article and mixed into the ETag; a save that changes a title reports
  `PageWriteChange` `retitled`, which clears the render cache like
  create/delete). Editor: crumbs come from the page's buffer when loaded
  (live while the H1 is typed), else `EditorOptions.pageTitles`
  (`PageTitleResolver`; the client's `page-titles.ts` seeds from
  `#wn-page.titles` and asks `GET /api/page-titles` once per slug), else
  the humanized slug; `onTitleChange` drives `document.title`.
- **Favicon & uploads are server chrome, not renderer grammar:** the icon
  `<link>` tags come from `render/icons.ts`, fed by the `faviconMediaId`
  setting, and are emitted synchronously in BOTH the reader head
  (`render/layout.ts`) and the editor shell head — never client-side, so
  `EditorShellConfig` (shared `dto.ts`) is unchanged. Uploaded images live in
  the Postgres `media` table (`MediaRepository` pg/memory pair) served
  immutably at `/media/{id}`; the upload gate (`media-types.ts`) trusts magic
  bytes and declared dimensions, never the client's content type. The
  `public/icons/` set ships in the Docker image; `/favicon.ico` and
  `/apple-touch-icon.png` are explicit routes (registered before the SSR
  catch-all, which would otherwise 404 them as invalid slugs) reading
  `node:fs` directly — NOT `reply.sendFile`, which is only decorated when the
  `/assets/` static mount registers (never in tests). `@fastify/static` is
  skip-override, so the second mount uses `decorateReply: false` (a duplicate
  `sendFile` decorator would throw at boot). No core/rendering change.
- **Themes are an admin-trusted CSS sink (second raw sink, after the
  bands):** `themes` rows (`ThemesRepository` pg/memory pair, validation in
  `src/server/themes.ts`) hold raw CSS; the active one is the
  `activeThemeId` setting. `ThemeService.activeCss()` (memoized, cleared on
  every theme write) feeds `LayoutOptions.themeCss` on every reader surface
  — emitted as `<style id="worldnotes-theme">` AFTER the default sheet — and
  `EditorShellConfig.themeCss`, which the client hands to
  `EditorOptions.themeAppend` so `injectStyles` (`editor-dom.ts`) appends the
  same-id style directly after `#worldnotes-styles` (the older `theme` option
  still REPLACES the base sheet and is untouched). Reader ETags hash the theme
  CSS; the `/admin` tabs are deliberately passed no `themeCss` (anti-lockout). Admin
  `?previewTheme=<id>` is resolved per request in `routes/pages-html.ts`
  (`resolveTheme`) and forces `no-store`/no-304. No renderer grammar changes.
- **Text fidelity:** the editor document IS the markdown source. Live
  preview only decorates it — punctuation is hidden or dimmed, bullets and
  images are replace widgets, fences/pipes/separator dashes stay text — so
  there is no DOM↔source mapping: selections, clipboard, undo and saves all
  work on source offsets. Edits the editor defines itself (formatting,
  list/table commands, link and image insertion) are pure string functions
  returning a `TextEdit`, dispatched as one minimal CM6 change
  (`applyTextEdit` in `cm6/commands.ts`, `minimalChange` in `text-edit.ts`)
  — never a whole-document replace.
- **Tables are flex rows, not `<table>`:** the reader renders
  `.wn-table-row{display:flex}` + `flex:1 1 0` cells (equal width; real
  `<table>` tags were ruled out — the HTML parser drops stray `<tr>` in the
  string path). In the editor each cell is an inline-block `wn-table-cell`
  mark sized by the plugin's proportional column widths (longest cell
  source per column, 8 % floor), with `:---:` alignment honoured, inline
  markup parsed in cells and a spacer widget for empty cells. Pipes are
  hidden while the caret is outside the table and dimmed inside it; the
  separator row collapses to zero height outside.

## Content model & save flow

Each page the editor has open keeps its own CodeMirror `EditorState` in
`cm6/page-sessions.ts` (`Map<slug, EditorState>`): navigating swaps
`view.setState`, so every page keeps its own CM6 history across
navigation; moves re-key the map; loading or seeding a page from the store
starts a fresh state (empty history; the loaded text is the baseline).
`historyDepth` maps to CM6 `history({ minDepth })`. Every document change
schedules a save through `editor-save.ts` (DOM-free): debounced autosave
calls `PageStore.save(page, content)`; the HTTP store PUTs `{content}` with
`If-Match: "<version>"` and handles 409 (conflict toast with _Load theirs_),
404 (create-on-save), and 401 (auth-expired toast); any other failure shows
_Failed to save page_. The debounce captures its page at SCHEDULE time, not
fire time — a save still pending when the user navigates persists the page
that was TYPED ON (a fire-time "current page" would instead save the
destination's seeded text and silently skip the originating page's edits).
`flush()` runs a pending save and awaits every save in flight;
`retarget(from, to)` makes a pending save follow a moved page. `setContent`
(server text) is undoable but never schedules a save; `isSaving()` reports a
pending or in-flight save (`onSave` runs once it has left the in-flight set).

**Live updates (saves made elsewhere):** every page write funnels through
the pages API's `onWrite` hook into an in-process hub (`server/live.ts`),
which reads the page's current state (`{version}`, `{version:null}`, or
`{version:null, movedTo}`) once per write — serialized per slug, so states
arrive in commit order — and fans it out to the open `GET /api/page-events`
streams following that slug (`routes/page-events.ts`, SSE, one page per
stream, 25 s heartbeats, 1000-stream cap → 503). A stream also gets the
current state on (re)connect, which is how a dropped connection or an
in-memory editor session shown again catches up. The editor side is
`client/live-sync.ts`: a state whose version differs from the store's is
fetched; a buffer with nothing pending/in flight whose text equals the
store's last server-confirmed text (`syncedText`) adopts it and shows it via
`setContent`; otherwise the conflict toast is raised without adopting the
version, so the next save still meets the 409. While a save is pending or
in flight the state is only recorded — `onSave` re-checks it. A moved page
reloads at its new address when clean. The reading view carries the same
behavior as an inline script (`render/live-reader.ts`): it swaps the
article, breadcrumbs and title from a revalidating fetch of its own URL.
The hub is single-process, like the render cache.

**Image lightbox:** clicking an engine-rendered image (`img.wn-image-img`)
opens it full screen on both surfaces. ONE hand-written inline script
(`render/lightbox.ts`, `LIGHTBOX_SCRIPT`) is emitted by `renderLayout` on
every reader page and by the editor shell. It listens for clicks at the
document level, so it survives live-reader article swaps and CM6 widget
re-creation. Collapsed-line image widgets ignore CM6 events, so the click
never moves the caret or edits text. The script opens a lazily created,
reused native modal `<dialog class="wn-lightbox">` on `<body>`. The image is
fitted but never upscaled, a click anywhere or Escape closes the dialog,
and the browser restores focus. It skips images inside links, non-primary
buttons and already-handled clicks, and does nothing without
`HTMLDialogElement`. The src is copied from an `<img>` the image plugin
already gated with `isSafeImageUrl`. Styles live in `EDITOR_CONTENT_CSS`.

**Wiki-link resolution (relative vs root):** `[[beta]]` resolves under the
page it is written on, `[[/beta]]` from the site root, and the configured
home page (served at `/`) resolves relative targets from the root. The rule
lives in ONE env-agnostic pair in `shared/slug.ts`: `wikiLinkBase(pageSlug,
homeSlug)` picks the base and `wikiLinkAddress(target, base)` turns a target
into a root-absolute address (`/alpha/beta`). Only the wiki-link plugin knows
a token is a wiki link, so it converts there — `data-page`, the reader
`href`, and the editor's link clicks all carry the address — and every
downstream consumer (navigation folding below, `wikiLinkClass`, the API
store) keeps its single root-semantics fold. The base travels as
`linkBase` on `LinkContext` (shared by `StaticRenderContext` and
`DecorateContext`): the editor derives it from the page in the view and
the RAW `homeSlug` option; the server's `createReaderRenderer(pages,
getHomeSlug)` derives it from the page slug every caller must pass
(`render(src, pageSlug)`, `linkExistence(src, pageSlug)` for the editor
shell seed; status pages pass their own slug). Nav extraction resolves
under the nav page. `PUT /api/settings` clears the render cache when
`homeSlug` changes. Markdown links keep root semantics. Targets that are not
page addresses (`classifyLinkTarget` in `shared/url-policy.ts` ≠ `internal`:
schemes, `#`, `?`) and targets that fold to nothing are never prefixed, so
navigation refuses them on every page exactly as it does at the root.

**Navigation folding:** every in-editor navigation source (link clicks,
breadcrumb/header nav, popstate, `instance.navigate`) funnels through the
editor's `navigateTo` (`editor.ts`), which folds the target through
`pageAddressToSlug` (`editor-navigation.ts`, over `navTargetToSlug` in
`shared/slug.ts` — the same fold the API store and the plugins' static
hrefs use) BEFORE anything is keyed: session keys, trail segments, the
pushState URL, and saves share one canonical slug, so
`[x](/Blog/First-Post)` and `[[blog/first-post]]` open the SAME page. A
target that cannot fold (empty, non-latin like `[[中文]]`, a reserved route
like `/all`, or an absolute URL — refused pre-fold, since `slugify` would
otherwise mangle `https://x/y` into a junk `https/x/y` page) is REFUSED with
a warning toast: the reader renders such targets as literal text, and opening
a raw-keyed phantom page would produce a page that can never persist.
Missing pages are not a dead end: navigation opens a seeded
`# Human Title` editor and the create-on-save flow persists the first edit
(the client has no 404 status page and no create dialog; the reader keeps
its plain anonymous 404). The store load runs BEFORE the trail changes; a
failure leaves the editor on the previous page with a toast.
**No-blank-pages invariant (route-level):** a PUT whose content is
whitespace-only deletes the page (version-guarded `deleteIfMatch` → 204, so
a stale client can never destroy newer content); blank/absent POSTs are
refused (400). The editor stays on the deleted page with a _Page deleted_
toast — the store drops the tracked version, so undoing or typing again
recreates the page through the create path; a blank save of a never-created
page performs no network at all. Undo follows CM6 history: typing groups by
time (`newGroupDelay`), every command is one step.

## Keyboard handling

Keys are CodeMirror keymaps, in precedence order (`cm6/view.ts`):

1. **worldnotes keymap** (`worldnotesKeymap` in `cm6/commands.ts`,
   `Prec.high`): format chords `Ctrl+B/I/U`, `Ctrl+K` link field, `Ctrl+S`
   save flush, line move/duplicate/delete and word delete/motion mapped to
   CM6 built-ins (`moveLineUp/Down`, `copyLineDown`, `deleteLine`,
   `deleteGroupBackward`, `cursorGroup*`, `selectGroup*`), undo/redo
   (`Ctrl+Z` / `Ctrl+Shift+Z` / `Ctrl+Y`). `Ctrl+/` is declined so the help
   overlay gets it. Formatting inside block regions is consume-and-noop.
2. **Plugin keymaps** (`pluginKeyBindings`): each content plugin's
   `keymap` is a list of pure `TextCommand`s (`(text, selection, ctx) →
   TextEdit | null`, DOM- and CM6-free so `plugins/defaults` stays
   loadable by the server) — list Enter/Tab/Shift-Tab, table
   Tab/Shift-Tab/Enter. A `null` answer falls through to the next binding.
3. **CM6 defaults** (`defaultKeymap` + `historyKeymap`) minus the keys
   worldnotes owns (`Ctrl+I`, `Ctrl+U`, `Ctrl+/` never reach
   `selectParentSyntax`, `undoSelection` or `toggleComment`).

The binding table (single source for the help overlay and
`docs/shortcuts.md`) is `SHORTCUT_BINDINGS` in `src/core/shortcuts.ts`; each
row names the CM6 keys it documents, and a test holds them against the
keymaps both ways.

**Formatting toolbar.** `editor-toolbar.ts` fills the `wn-toolbar` row
(mounted by `editor.ts`, not a UIPlugin: buttons need the view). Each button
runs `formatAction` (`cm6/commands.ts`) — the same code as its chord — so
toggling, the single undo step, autosave and inert-in-blocks can't drift; the
**Table** button inserts a 3-column table on its own lines with the caret in
the first header cell. Selection is CM6 state and survives blur, so buttons
act on it whatever the browser did to the DOM selection; `mousedown` is
cancelled so a press keeps focus (and the soft keyboard) in the editor.
Enabled/pressed state is derived from the markdown source (`activeFormats`
in `editor-format.ts`) on selection/document changes, never from DOM
styling.

**Link field.** The toolbar's **Link** button and `Ctrl+K` both call
`editor-link.ts` `open()`: it captures the page, the document AND the
selection from CM6 state, opens `link-field.ts` in the toolbar row (a
combobox like the page-move field), and on a valid answer applies the link
as one minimal change — dropping it without a write if the page or its text
changed while the field was open. Input classification and link
construction are the pure `link-input.ts` (URL vs wiki target, `isSafeHref`,
slug fold under the current page's link base, `findLinkAt` for editing an
existing link). Page-name suggestions come from the optional
`PageStore.suggest`, which `ApiPageStore` serves from
`GET /api/pages?scope=name` (slug/title only, so body matches cannot crowd
out pages named like the query). The field opens prefilled — with an
existing link's target, else the single-line selected text (≤ 200 chars) —
and fully selected, so typing replaces it and **Link** alone links the
selection to the page it names.

The field is a native `<form>` (`enterkeyhint="go"`): its `submit` event is
the single commit path, so desktop Enter, a soft keyboard's Go/Enter key (which
reports composition input, so `keydown` sniffing would swallow it) and the
visible **Link** button all behave the same, and Enter mid-IME-composition
never submits. The ✕ button cancels. Blur cancels only on fine-pointer devices
and never when focus moves to the field's own controls; on touch the soft
keyboard closing must not abandon the field.

**Link clicks.** On a collapsed line a click on an internal link navigates;
on the active line a plain click places the caret and `Ctrl+Click`
navigates. External links open in a new tab only with `Ctrl+Click`, re-gated
through `classifyLinkTarget` + `isSafeHref` at click time.

**Clipboard carries source.** The document is the markdown, so CM6's native
copy/cut/paste already move source text (wiki-link targets, `- ` bullets,
table pipes, image URLs), with CM6's linewise copy/cut of the caret line
when nothing is selected. worldnotes adds only image paste (below) and a
`text/uri-list` fallback when the clipboard has no `text/plain`.

**Photos: convert in the browser, validate on the server.** When
`EditorOptions.imageUploader` is set (the client passes
`createMediaUploader()`), image pastes, file drops (`cm6/view.ts`) and
`instance.insertImages(files)` (the toolbar picker's entry point) go through
`cm6/images.ts`, with the clipboard rule and markdown in the pure
`core/editor-image.ts`. Core never touches the network: the
uploader (`client/media-upload.ts`) first runs `client/photo-convert.ts`
(`createImageBitmap` with EXIF orientation → canvas downscale to
`PHOTO_MAX_SIDE` = 2048 px → PNG; a PNG that already fits is sent as-is), then
POSTs it to `POST /api/media/photos`. The paste rule: an image on the
clipboard wins unless the clipboard also carries both `text/plain` and
`text/html` (Word/Excel attach a rendered PNG next to real text). Images are
inserted as `![name](/media/N)` at the caret (one undo step each), refused
inside fences/tables, and never inserted into a different page than the one
the upload started on.
The server never trusts the client's conversion: `png-sanitize.ts` verifies
the PNG chunk structure and CRCs, enforces the same `PHOTO_MAX_SIDE`
(`shared/media-policy.ts`), and rewrites the file with an allowlist of
chunks (EXIF/text/animation chunks and trailing bytes never reach
Postgres). There is no server-side image decoding and no native
dependency.

**Animated GIFs stay GIFs.** `preparePhoto` (`client/photo-convert.ts`) sends
a GIF with more than one frame byte-for-byte (frame count from the shared,
DOM-free `shared/gif.ts`); a single-frame GIF converts to PNG like any photo,
and an animated GIF over 2048 px falls back to a still PNG with a warning
toast (frames cannot be downscaled without an encoder). The server
(`POST /api/media/photos` dispatches on magic bytes) validates GIFs with the
same `shared/gif.ts` walker — no LZW decoding — and rewrites them keeping only
graphic-control/loop/image blocks, with caps on dimensions, frame count and
the summed frame areas; they are stored as `image/gif`. A browser's "Copy
image" puts only a still PNG on the clipboard plus the source URL in
`text/html`, so when that HTML names an absolute `https:` `.gif`
(`gifUrlFromClipboardHtml`) and the host supplied
`EditorOptions.imageFetcher` (`client/media-fetch.ts`), `insertImages`
fetches the original instead of uploading the still. The fetch is bare (CORS
mode, `credentials: 'omit'`, no referrer, 15 s timeout, GIF magic bytes
required, 64 MiB cap); if it fails the user gets an error and nothing is
inserted. The server never fetches URLs (no SSRF surface); the cost is that
the GIF's host sees the editor's IP once, as when viewing the page that hosted
it, and hosts without CORS headers cannot be fetched (save the file and drop
it in).

**Extension seam for other attachment types (not built).** `media` is a
generic `(media_type, bytes)` store and `GET /media/{id}` serves whatever
type is stored. A new type (PDF, BMP, …) adds a migration widening the
`media_type` CHECK (and a `filename` column if downloads need names), a
server validator in the style of `png-sanitize.ts`, a client converter where
conversion is wanted, and its route. The serve headers will need revisiting
for PDFs (`CSP default-src 'none'` blocks in-browser viewing;
`Content-Disposition`).

**Tables.** While the caret is in a table, `Tab` / `Shift+Tab` move to the
next / previous cell (`Tab` in the last cell appends a row) and `Enter`
moves to the same column in the next row (appending one at the end) — the
table plugin's `keymap` over `plugins/table-ops.ts`. `cm6/table-controls.ts`
shows +/− buttons only while the caret is in a table (same on touch), as
small overlays on the table's own edges (nothing reserved, no layout
change): "+" on each row boundary at the left edge and on each column
boundary of the header's top edge, "−" for the caret's row and column. Each
runs one indexed `table-ops` command as a single transaction (one undo
step); deleting the header row or the last column is refused and that
control is disabled.

`Ctrl+/` + `Escape` are owned by the shortcuts-help overlay UIPlugin
(document capture + stopPropagation), NOT the keymap — single owner, no
double-toggle. See `docs/shortcuts.md` for the user-facing table and
platform caveats.

## Routing

Public, no query strings anywhere:

| Route                                                     | Handler                                                                                                    | Auth                            |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------- | ---- | ----- |
| `GET /`                                                   | configured home page, else the index listing                                                               | anon ok                         |
| `GET /all`                                                | index (page list + search form island)                                                                     | anon ok                         |
| `GET /search`, `GET /search/{terms}`                      | search form + ranked fuzzy results with snippets (`PagesRepository.search`)                                | anon ok                         |
| `GET /admin`, `GET /admin/{tab}`                          | settings tabs: General (`/admin`), `appearance`, `access`, `users`, `integrations`; data loaded per tab (`routes/admin.ts`), markup in `render/admin-page.ts`, inline scripts in `render/admin-scripts.ts`; bands and theme omitted | admins (`403` HTML for others; unknown tab 404) |
| `GET /edit`, `GET /edit/{slug}`                           | legacy 302s → `/`, `/{slug}`                                                                               | —                               |
| `GET /{slug}` (catch-all, last)                           | editor shell (editor\|admin) / SSR article (viewer/anon); former slug → 301 to the current one; miss → 404 document (customizable) | mixed (anon reads gate)         |
| `GET /api/pages`, `GET /api/pages/{slug}`                 | JSON reads + ETags (former slug → 301)                                                                     | anon ok (403 when login-only)   |
| `GET /api/pages-exist?slugs=a,b`                          | batched existence lookup (≤100 slugs) for the editor's missing-link styling; outside `/api/pages/*` so the slug wildcard cannot claim it | anon ok (403 when login-only)   |
| `GET /api/page-titles?slugs=a,b`                          | batched stored-title lookup (≤100 slugs) for the editor's breadcrumb labels; outside `/api/pages/*` likewise | anon ok (403 when login-only)   |
| `POST/PUT/DELETE /api/pages[/{slug}]`                     | writes; `requireSameOrigin` + `requireRole(editor,admin)`; former slug → 409 `{movedTo}`                   | editors                         |
| `POST /api/page-moves`                                    | move a page + subtree, rewrite links, leave aliases; outside `/api/pages/*` (see Page moves)               | editors                         |
| `PUT /api/settings`                                       | instance settings write; `requireSameOrigin` + `requireRole(admin)`                                        | admins                          |
| `GET/POST /api/themes`, `GET/PUT/DELETE /api/themes/{id}` | theme gallery CRUD (409 deleting the active theme); `requireRole(admin)` (+ `requireSameOrigin` on writes) | admins                          |
| `PUT /api/users/role`                                     | guarded role change; **strict** Origin (no Origin-less pass)                                               | admins                          |
| `POST /api/oauth-clients[/rotate\|/delete\|/block]`, `POST /api/oauth-grants/revoke` | OAuth client and connection administration; **strict** Origin (only with `PUBLIC_URL`)  | admins                          |
| `GET /.well-known/oauth-authorization-server`, `GET\|POST /oauth/authorize`, `POST /oauth/token`, `POST /oauth/revoke` | built-in OAuth 2 authorization server (`routes/oauth-as.ts`; only with `PUBLIC_URL`) | mixed (see `docs/api.md`) |
| `/api/v1/*`, `GET /.well-known/oauth-protected-resource/api/v1` | token API over the page operations (`routes/api-v1.ts`)                                          | bearer (client credentials)     |
| `GET\|POST\|DELETE /mcp`, `GET /.well-known/oauth-protected-resource/mcp` | MCP server over the same operations (`routes/mcp.ts`)                                   | bearer (user or machine)        |
| `POST /api/media`                                         | multipart upload; sniff + size/dimension caps                                                              | editors (`onRequest`)           |
| `POST /api/media/photos`                                  | PNG-only upload (browser-converted); chunk validation + metadata strip, ≤ 2048 px, `PHOTO_MAX_BYTES`      | editors (`onRequest`)           |
| `GET /media/{id}`                                         | stored bytes, immutable cache + hardening headers                                                          | anon ok (gated when login-only) |
| `GET /favicon.ico`, `GET /apple-touch-icon.png`           | blind-request favicon (override row or bundled `public/icons/`)                                            | anon ok                         |
| `GET /oidc/login                                          | callback                                                                                                   | logout`, `GET /api/me`          | auth | mixed |
| `GET /assets/*`                                           | built client bundle                                                                                        | anon ok                         |
| `GET /manifest.webmanifest`, `GET /sw.js`                 | PWA manifest + network-only service worker (offline fallback page, no Cache API); `render/pwa.ts` + `routes/pwa.ts` | anon ok (never gated)           |
| `GET /healthz`                                            | liveness                                                                                                   | anon ok                         |

Slugs are lowercase `[a-z0-9-]` segments (`blog/post-name`), validated by a
shared `validateSlug()` **and** a DB `CHECK` constraint. Nesting is cosmetic:
no parent must exist; breadcrumbs follow segments, each crumb labelled with
that page's title (its humanized segment when the page does not exist). First segments
`api, oidc, edit, search, assets, static, healthz, favicon.ico, icons, media,
all, admin, oauth, mcp`
are reserved.

### Page moves

A page keeps its identity (`pages.id`) when its slug changes. `POST
/api/page-moves` (`routes/pages-api.ts`; the token API and MCP `move_page`
reach the same `PageService.move`) relocates a page **and its
subtree** in one `PagesRepository.move` call — on Postgres a single
transaction under `pg_try_advisory_xact_lock('wnmv')` (a second concurrent
move answers "busy" instead of queueing on a pool connection) with `FOR
UPDATE` on the moved rows and every row whose content contains `[` (planning
shared with the memory repo in `db/page-move.ts`). Inside it:

- **Links are rewritten through the ONE engine.** `src/core/link-rewrite.ts`
  (DOM-free) walks `buildDocument` output — fence lines stay verbatim — and
  asks the link plugins' `rewriteLink` hook (`wikiLink.ts`, `link.ts`; the
  grammar never leaves the plugins). Container plugins are not special-cased:
  their `renderToHTML` runs with a recording `renderInline`, which reveals
  exactly the inner text the engine treats as inline markdown, and rewritten
  inner text is spliced back into the token raw (an unlocatable splice keeps
  the token byte-exact). Rewritten targets keep their author's style
  (`styleLinkPath`/`rewriteWikiTarget` in `shared/slug.ts`); a link is
  rewritten only when it pointed at a moved page and no longer resolves to
  its new slug, so relative links inside the moved subtree stay untouched.
- **Aliases.** Every old slug gets a `page_aliases` row pointing at the page
  id (no redirect chains; cascade on delete; a move onto an alias reclaims
  it). Page and alias slugs are kept disjoint by the repository. The read path
  301s aliases (`pages-html.ts` `redirectIfMoved`, before the editor shell
  could seed a page over one); the JSON API 301s reads and answers writes
  `409 {movedTo}` — never 404, because the edit client's 404 → recreate path
  would resurrect the old page. `existing()` counts aliases, so links to
  them never render as missing.
- **Settings follow** the page (`homeSlug`, `navSlug`, `notFoundSlug`,
  `forbiddenSlug`) right after the transaction commits, judged against the
  settings as they are then; `onWrite(…, 'moved')` clears the render cache
  first (existence changed for two slugs), so a failing settings write — logged,
  move still 200 — cannot leave stale reader HTML. An anonymous `/` whose home
  setting still names a former slug redirects like any alias.

Editor side: the current page's breadcrumb crumb (or "Move page…" in the
header menu, `chrome.ts`) opens `core/page-move-field.ts` in place of the
breadcrumb — input folded like a wiki target, inline slug-policy errors, Enter
moves, Escape/blur cancels. `core/editor-page-move.ts` then **flushes the
pending and in-flight saves first** (`editor-save.ts` `flush`; the
debounced save captures its page at schedule time and would otherwise land
on the old slug) and refuses to move when that flush failed. It calls the
optional `PageStore.move`, re-keys moved page sessions (undo history kept,
`sessions.rename`) **together with any save still pending for them**
(`retarget` — text typed while the move was in flight is saved under the
new slug; a save never runs for a page the editor no longer holds, whose
empty text would read as a deleting blank save), drops sessions of rewritten
pages, reloads the current page if its own text was rewritten and nothing was
typed during the move, moves the trail, and fires `onPageMoved` BEFORE
repainting — so `main.ts` replaces the URL and `onTrailChange` never pushes a
history entry. A move made elsewhere
reaches a stale tab as a save answered `409 {movedTo}`: `ApiPageStore`
re-keys its version, retries once at the new slug and reports `onMoved`
(→ `EditorInstance.pageMoved`). Navigation follows known/learned aliases via
`PageStore.canonicalOf`. Moving the configured home page reloads the editor
(its `homeSlug` option is static).

## Page writes, token API & MCP

**One write path.** Every page write — the editor's session API, the token
API, MCP, moves — goes through `pages/page-service.ts` (`PageService`). It
derives the title, enforces the size and blank rules, computes the page's
outgoing links (`pages/page-links.ts`: a render with a recording
`pageExists`, relative links under the page's base — the home page's from
the root), writes through the repository (which stores the SHA-256
`content_hash` and replaces the page's `page_links` rows in the same
transaction), and calls the `onWrite` hook (`app.ts` `invalidate`: render
cache, nav links, live events). Moves rewrite links through the move
callbacks and re-index every moved or rewritten row under its post-move
base; a `homeSlug` change re-indexes the old and new home page
(`settings-api.ts` → `reindexHome`). Backlinks are `page_links` rows whose
target is the page's slug or one of its aliases.

**One operation set.** `pages/operations.ts` defines what token clients can
do: zod input schemas (which are also the MCP tool input schemas) and
functions returning `{ok, value} | {ok:false, error:{code,…}}`. Each
authorizes first (scope from the token, role from the user or machine
client), validates, and calls the page service; updates, partial edits and
deletes go through `updateIfHash`/`deleteIfHash`, so a write based on stale
content is refused atomically. `routes/api-v1.ts` maps results to HTTP
(ETag = content hash, `If-Match` → `baseHash`, error code → status);
`routes/mcp.ts` maps the same results to tool results. A parity test runs one
scenario through both.

```mermaid
flowchart LR
  client[OAuth client] -->|Bearer| api[/api/v1/]
  client -->|Bearer| mcp[/mcp/]
  api --> bearer[oauth/bearer.ts verifyBearer]
  mcp --> bearer
  bearer --> ops[pages/operations.ts]
  ops --> svc[pages/page-service.ts]
  editor[editor session API] --> svc
  svc --> repo[(PagesRepository)]
  svc --> inv[onWrite: caches, live events]
```

**Authorization server.** `routes/oauth-as.ts` issues opaque tokens stored
as SHA-256 hashes (`OAuthRepository`, `db/oauth-pg.ts` / `db/oauth-memory.ts`,
one contract suite). Users sign in through the existing OIDC session; the
consent form is sealed with the session secrets and bound to the user.
Clients are admin-registered (machine: secret + role + surface; MCP app:
redirect URIs) or self-described by a Client ID Metadata Document fetched by
`oauth/cimd.ts` (public addresses only, connection pinned to the checked
address, total deadline; stored only once a signed-in user reaches consent).
What a redirect URI may be and how it matches (loopback: any port) lives in
`oauth/redirect-uris.ts`, shared by the admin API, CIMD and the AS. Every
token is bound to one resource (`/api/v1` or `/mcp`);
`oauth/bearer.ts` checks hash, expiry, resource, client state and the
user's current role on every request, and builds the RFC 6750/9728
challenges. The MCP route verifies the bearer itself, copies headers set on
the reply (CORS) to the raw response, then hands the request to the SDK
(`createMcpHandler` + `toNodeHandler`, one stateless server per request)
with the actor in `AuthInfo.extra`; per-tool scope challenges come from the
SDK before a tool runs. Tools advertise the operations' zod schemas but
leave validation to the operation, so bad input is the same `invalid`
error on both surfaces. Moves are logged by `PageService` itself. All of it
is registered only when `PUBLIC_URL` is set.

## Auth

Generic OIDC authorization-code flow via `openid-client` v6: discovery,
`state` + PKCE (S256) + `nonce` (ID-token replay binding); `iss`/`aud`
validation by the library; `sub` is the stable identity stored in the session
and on rows (`updated_by`). Sessions are AES-256-GCM sealed cookies
(encrypted, httpOnly, SameSite=Lax, `Secure` in prod, exp enforced, multi-key
rotation). Callback `returnTo` is restricted to same-origin app paths
(open-redirect guard). `AUTH_DISABLED=1` injects a dev identity (role
`admin`) and refuses to boot in production.

**Roles** (`shared/roles.ts`: viewer | editor | admin) are NOT sealed into
the cookie. The session parser stores claims in `req.sessionClaims`; the
role resolver (`auth/roles.ts`) is the **sole writer of `req.user`** — one
indexed `users`-table SELECT per authenticated request (`ensure()` inserts
only on a miss, so GETs never write), publishing `req.user = {claims, role}`.
Structurally, a user object without a role cannot exist, and
`requireRole(...)` fails closed. Login metadata (`email`/`name`/
`last_login_at`) refresh at `/oidc/callback` (`recordLogin`), the only place
a "login" happens. Provisioning on insert: `admin` if the sub is on
`BOOTSTRAP_ADMIN_SUBS` or the table is empty (first login = admin; the grant
is logged at `warn`), else `DEFAULT_ROLE`. Both races that matter — the
bootstrap winner and the last-admin lockout — are serialized by a
`pg_advisory_xact_lock` (key `'wnus'`) inside the repository; the guarded
`setRoleGuarded` is the only role setter.

**Login-only mode** (`auth/login-gate.ts`): a settings flag read per request
(not static wiring). HTML read routes answer anonymous requests with the
`403` sign-in document (custom page when `forbiddenSlug` is set; unmatched
`/api|/oidc|/assets` wildcards keep JSON answers); JSON/media reads answer
`403 {error:"login required"}`. The gate runs at preHandler, before the
render cache is consulted, and authenticated cache headers flip to `private`

- `Vary: Cookie` while gated. Status documents (`render/status-page.ts`)
  compose through `renderLayout`, so they inherit chrome — and the chrome
  never points anonymous visitors at override `/media/` URLs in this mode.
  Designated status pages are public surfaces by definition (docs call this
  out loudly in the admin form and in `docs/api.md`).

## Caching

`src/server/cache.ts`: bounded LRU (max entries + TTL). Page entries store
renderer output (auth-independent); layout chrome is composed per request and
responses carry `Vary: Cookie` (the editor/reader split now lives on the same
URLs), so ETags track article bytes **plus a settings revision and the
extracted nav links** — branding
(`siteName`/`headerHtml`/`footerHtml`), nav toggles, and nav-page links
re-render the chrome on
every request, and the revision stamp ensures a settings change busts browser
revalidation instead of 304-ing stale chrome indefinitely. Writes (any page
route) invalidate `p:{slug}`, the index, and `nav:{slug}`. Settings are read per-request
(cached in the `SettingsService`); changing them leaves the article caches
intact (they stay settings-independent) but advances the revision mixed into
every ETag. Reader responses carry `ETag` + `Cache-Control: public,
no-cache` (always revalidated, so a link click never shows a copy older
than the last save); `If-None-Match` → 304. The ETag also mixes in the page
version (the document embeds it for live updates). `GET /api/pages/{slug}`
is `no-cache` too but never answers 304: its ETag is the bare version,
which restarts at 1 when a page is recreated. **4xx is the exception:
404 documents answer `no-store`** — a stale 200 is cosmetic, a cached 404 is
a WRONG answer that outlives its cause (e.g. re-enabling the all-pages
listing), and the 304 shortcut is 200-only by design so a no-store 404 never
negotiates. Single-process scope —
with multiple server instances, each process caches settings in memory and
revisions diverge; branding on every page makes that failure mode visible.

## Database

`migrations/NNN_*.sql` applied at boot inside a transaction under
`pg_try_advisory_lock` (concurrent boots safe), tracked in
`schema_migrations`. `001_init.sql` creates `pages(slug UNIQUE CHECK, title,
content, version, created_at, updated_at, updated_by)` + index on
`updated_at DESC` and seeds the `home` page (fixed in `002` to store real
newlines); `003_settings.sql` adds a `settings(key PK, value, updated_at,
updated_by)` key/value table for instance settings; `006_themes.sql` adds
`themes(id, name UNIQUE, description, css ≤ 64 KiB, timestamps)`;
`007_page_aliases.sql` adds `page_aliases(slug PK CHECK, page_id → pages.id
ON DELETE CASCADE)` — former slugs of moved pages; `008_content_hash.sql`
adds `pages.content_hash` (SHA-256 hex, written by the repositories);
`009_page_links.sql` the link index `page_links(source_id → pages.id,
target_slug)`; `010_search.sql` `pg_trgm`, a generated weighted `search`
tsvector and GIN indexes on it and on title/slug/content trigrams;
`011_oauth.sql` `oauth_clients`, `oauth_grants` (remembered consents),
`oauth_codes`, `oauth_tokens` (hashes only).
After the SQL files, `db/title-backfill.ts` runs once (recorded as
`schema_migrations` row `titles-from-first-h1`, under the same advisory lock
key): it recomputes every stored `pages.title` with the core title rule
(`core/page-title.ts`: first H1, else humanized slug) without touching
`version`/`updated_at`; `db/link-backfill.ts` (row `page-links-index`) then
indexes the links of pages that predate the link index.
`PagesRepository`, `OAuthRepository`,
`SettingsRepository` and `ThemesRepository` each have two implementations (`-pg` production, `-memory`
tests); route tests run against memory, CI also runs the pg suite against a
service container (`WN_TEST_PG_URL`). The page-move, content-hash, link
index, search and OAuth contracts run against both
(`__tests__/helpers/move-contract.ts`, `pages-contract.ts`,
`oauth-contract.ts`); the in-memory search approximates Postgres' ranking
(a `pg_trgm` port without stemming), so only the contract's behaviours are
guaranteed identical.

## Test projects

Vitest projects: `dom` (happy-dom — core/client) and `node` (server/shared).
Coverage thresholds (80 %) include server modules; only bootstrap/composition
roots and type-only files are excluded (`vitest.config.ts`).

## Security posture (read path)

- source-based rendering — all text and attribute positions pass through the
  shared escapers (`src/core/escape.ts`: `escapeHTML` for text, `escapeAttr`
  for every `"`-delimited attribute); author HTML is never emitted —
  including inside verbatim fence lines and table cells (B4 vectors, pinned
  by reader fixtures)
- scheme-based link classification (`src/core/plugins/link.ts`) with the shared
  `url-policy` allowlist (`http/https/mailto` + relative/same-origin); unsafe
  and unfoldable targets render as escaped literal source, never anchors
- image srcs pass a NARROWER policy (`isSafeImageUrl`: no `mailto:`, no
  `data:`); BOTH policies resolve relative forms against a fake base and
  reject backslashes outright — Node and browsers disagree on `\evil.com\x`
  (path vs origin escape), the browser is the threat model
- no CSP is emitted by the server yet (deliberate: self-hosted scope);
  images carry `referrerpolicy="no-referrer"` because allowlisted external
  `src`s make anonymous readers fire third-party requests
- `target=_blank` + `rel="noopener noreferrer nofollow"` on external http(s)
  links; internal anchors ride on `validateSlug`'s charset (AGENTS.md warning)
- cookie sessions encrypted (no claim leakage), SameSite=Lax + origin checks
  for state-changing API calls
- slug validation everywhere (URL, body, DB CHECK); ETag/304 without
  per-user variance
