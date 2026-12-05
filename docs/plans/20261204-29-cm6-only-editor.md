---
issue: 29
title: Make CodeMirror 6 the only editor (retire the contenteditable editor)
type: feature
branch: feature/29-cm6-only-editor
status: filed
created: 2026-12-04
mode: automated
manual_review: local
workspace: in-place
pr: "https://github.com/AlexMason/worldnotes/pull/30"
---

# Make CodeMirror 6 the only editor (retire the contenteditable editor)

Issue: #29

## Goal

Editors edit pages in a CodeMirror 6 `EditorView` whose document is always the exact markdown source; the hand-rolled contenteditable editor (DOM↔source mapping, browser-mutated DOM read back into markdown) is deleted. Every editing feature that exists today keeps working on CM6, tables get a real cell layout with +/− row/column controls, Tab/Enter cell navigation and a toolbar "Table" button, and the reader and editor take every grammar and href/src-safety decision from one place per token in `src/core/plugins/`. Quirks such as forward-Delete on an empty line above a list item garbling the bullet become impossible by construction: every keystroke is a CM6 transaction on the source string.

## Non-goals

- No change to the anonymous reader's HTML or CSS (`static-renderer.ts`, `renderToHTML`, `VIEW_CSS`). Reader tables keep their flex layout; proportional column widths are editor-only.
- No new markdown grammar beyond what the plugins already parse.
- No Playwright/e2e harness or browser in CI; real-browser checks are an agent-driven pass during review plus the local manual review.
- No bundle minification or code-splitting work (CM6 moves into the main edit chunk; size noted under Risks).
- No multiplayer/Yjs, no read-only editor mode (viewers keep getting the SSR reader).
- No incremental/viewport-scoped decoration engine (whole-document pass, cached per document version).
- No migration of user-authored admin theme CSS that targets old editor DOM (`div[data-line]` inside `.wn-editor`, `.wn-table[data-expanded]`).

## Context

- **Production editor** (to delete): `src/core/editor.ts` (`createEditor` builder → `mountEditor`), `editor-lifecycle.ts` (812 lines: input, keydown, beforeinput, clipboard, drop/paste, selectionchange, goal column, autosave `saveNow`/`scheduleSave`/`flushSaves`/`retargetSave`, UI slots, public instance), `editor-render.ts` (render, breadcrumb, titles from H1, move field glue), `editor-navigation.ts` (`createEditorNavigation`; pure `pageAddressToSlug`, `seedContentFor`, `applyTrailNavigation` survive), `editor-commit.ts`, `caret-offset.ts`, `content-text.ts`, `cursor.ts` (already dead), `renderer.ts`, `line-renderer.ts`, `link-existence-sync.ts`, `editor-keymap.ts` (`createEditingKeymap`; `SHORTCUT_BINDINGS` survives), `editor-text-ops.ts`, `page-buffers.ts` + `editor-history.ts`.
- **Root cause of the reported quirks:** collapsed-caret forward Delete is not intercepted (`editor-lifecycle.ts` keydown handles Backspace only; `beforeinput` only intercepts non-collapsed ranges), so the browser merges rendered list DOM and `extractContentText` reads back whatever survived.
- **CM6 spike** (#5): `src/core/cm6/{grammar-spans,live-preview,editor,theme}.ts`, `src/client/cm6-spike.ts`, opt-in `?cm6=1` (`src/client/main.ts:78`). Findings: `docs/research/cm6-spike-findings.md`. `grammar-spans.ts` re-implements per-token decisions in its own switch (`isSafeHref`, `isSafeImageUrl`, wiki slug fold, `isBulletMarker`, `<img>` attrs) and lags the reader: no underline, no relative wiki links (#12, `linkBase`), no missing-link class (#10, `wikiLinkClass`), tables only dimmed pipes. Spike lacks toolbar, link field, page move, images, titles, per-page undo, format chords.
- **Pure modules that carry over:** `editor-format.ts` (`toggleWrap`, `toggleList`, `activeFormats`), `editor-indentation.ts`, `link-input.ts`, `page-title.ts`, `navigation.ts`, `editor-image.ts` pure helpers, `editor-state.ts` (trail/current page), `editor-page-move.ts` (mover; needs new render/session interface).
- **Chrome that carries over:** `editor-dom.ts` (`EDITOR_CHROME_CSS`, `injectStyles`, `createEditorDOM`, `insertSiteBands`), `breadcrumb.ts`, `page-move-field.ts`, `link-field.ts`, `editor-link.ts` (re-bind selection source), `editor-toolbar.ts` (re-bind), `notifications.ts`, `plugins/shortcuts-help.ts`, all of `src/client/*` except `cm6-spike.ts`.
- **Save/conflict transport** lives in `src/client/api-page-store.ts` (If-Match, 409 conflict/move-follow, 428, 401/403) and `src/client/chrome.ts` (`createStoreEvents`, toasts, "Load theirs" → `instance.setContent`). Unchanged.
- **Plugin contract today** (`src/core/types.ts:304`): required DOM `render`, optional `onNavigate`, `onUpdate`, `onKeydown`, `renderToHTML`, `rewriteLink`, `blocks`. Table rows are `table-row` tokens with `RowMeta` (`alignments`, `cellStart`, `outerEnd`, `columns`) from `plugins/table.ts`.
- **Server import seam** (`node-smoke.test.ts`): server imports `plugins/defaults`, which reaches `listItem.ts → caret-offset → content-text` and `shortcuts-help.ts → editor-keymap → caret-offset/editor-text-ops/editor-format/editor-commit`. These edges must be cut before deleting the modules.
- **CSS:** `src/core/styles.ts` (`EDITOR_TOKENS_CSS`, `EDITOR_CONTENT_CSS`, shared with reader), `editor-dom.ts` `EDITOR_CHROME_CSS`. Spike appends `CM6_CSS` after the theme sheet (cascade bug) and uses `!important` (contradicts `docs/theming.md`).
- **Tests:** Vitest `dom` (happy-dom) + `node` projects, 80% coverage thresholds (`vitest.config.ts`). CM6 state, decorations, keymaps and widgets run in happy-dom (spike tests; probe on 2026-12-04 confirmed inline-block cell marks nest inner marks/hidden ranges correctly). No layout, no real selection/clipboard/IME in happy-dom.
- **Edit shell:** `src/server/render/editor-shell.ts` serves `#wn-app` + `#wn-config` + `#wn-page`; unchanged.

## Decisions

| # | Decision | Alternative considered | Reason |
| - | -------- | ---------------------- | ------ |
| 1 | Each content plugin gets a DOM-free `decorate(token, ctx) → DecorationSpan[]`; a generic walker (`src/core/decorate.ts`) replaces the spike's `grammar-spans.ts` switch. `render`, `onNavigate`, `onKeydown`, `onUpdate` are removed from `ContentPlugin`. | Central span switch in `src/core/cm6/` | One decision site per token next to `renderToHTML`; href/src safety stays inside plugins (AGENTS.md); spike switch already drifted from the reader. |
| 2 | Plugin key handling is a DOM- and CM6-free `keymap?: PluginKeyBinding[]` of pure `TextCommand`s (`(text, selection, ctx) → TextEdit \| null`); the CM6 layer adapts them. | Plugins export CM6 `KeyBinding`s directly | Keeps `plugins/defaults` importable by the server in plain Node (node-smoke); commands unit-test as strings. |
| 3 | Tables render as per-cell inline-block marks with proportional column widths (longest cell's source length per column, floor 8%), `:---:` alignment honoured, inline markup parsed in cells, drawn as one shared grid border (no double borders) aligned with the text column. Pipes are zero-width in every state, shown faintly only on the caret's own row; tables activate per line (only the caret's row expands its markup), and the separator row stays zero-height unless the caret is on it, so entering a table never shifts the layout. Empty cells get a spacer widget so columns align. *(Amended 2026-12-04 at manual review.)* | Block widget of reader HTML when inactive; always-raw source (spike); pipes visible and the whole table expanded while the caret is inside (original wording) | User choice: native caret/selection inside cells with a table layout; manual review showed layout jumps and misplaced clicks when the whole table expanded. |
| 4 | Table +/− controls appear only while the caret is in the table: "+" on each row boundary and each column boundary inserts there; "−" for the current row and current column removes it. Controls are small overlays on the table's own edges, fully inside the editor's scroll area; no space is reserved for them in any state. Same on touch. *(Amended 2026-12-04 at manual review: placement only.)* | Show on hover (desktop); controls only around the caret's cell (offered at manual review, declined) | User choice; no hover dependency, one behaviour on all devices. |
| 5 | Inside a table: Tab / Shift+Tab move to next / previous cell (Tab in the last cell appends a row); Enter moves to the same column in the next row (appends a row at the end); Enter on an empty last row turns that row into a blank line below the table (the caret leaves the table), like an empty list item ends a list. *(Amended 2026-12-04 at manual review.)* | Plain Tab/Enter; Enter on the last row always leaves the table | User choice; a table on the last line must be escapable with Enter. |
| 6 | Toolbar gains a "Table" button inserting a 3-column table (header + one body row) on its own lines, caret in the first header cell; no-op inside fences/tables like other formatting. | Rows × columns picker popover | User choice; size is adjustable with the +/− controls. |
| 7 | Keep today's documented binding set exactly: Alt+↑/↓ move lines, Ctrl+Shift+D duplicate, Ctrl+Shift+K delete lines, Ctrl+Backspace, Ctrl/Alt+←/→, Ctrl+Shift+←/→, Ctrl+B/I/U/K/S/A, Ctrl+/, Ctrl+Click, Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y. Line/word ops map to CM6 built-in commands (`moveLineUp/Down`, `copyLineDown`, `deleteLine`, `deleteGroupBackward`, `cursorGroup*`, `selectGroup*`); clashing CM6 defaults (Mod-i, Mod-u, Mod-/, Mod-Alt-…/Mod-[ etc. that collide) are overridden by worldnotes bindings at higher precedence. `editor-text-ops.ts` is deleted. | Adopt CM6 keymap wholesale | User choice; documented shortcuts stay valid; CM6 commands are tested upstream. |
| 8 | Per-page undo survives navigation: one `EditorState` per page kept in a session map (`src/core/cm6/page-sessions.ts`); navigating swaps `view.setState`; moves re-key the map; loading/seeding a page from the store starts a fresh state. `PageBuffers`/`EditorHistory` are deleted; `historyDepth` maps to CM6 `history({ minDepth })`. Typing groups per CM6 `newGroupDelay`. | Fresh history per page load (spike) | User choice; matches today's behaviour. |
| 9 | Pure string operations (`editor-format`, `link-input.applyLink`, list/table commands, image insertion) dispatch through one adapter that turns `(nextText, selection)` or `TextEdit` into a minimal CM6 change (common prefix/suffix diff) — never a whole-document replace. | Whole-document `setState`/replace per op | Keeps history, selection mapping and decorations stable; one adapter instead of per-op change math. |
| 10 | Autosave keeps production semantics (page captured at schedule time, `flushSaves` before moves, `retargetSave` on move, "Failed to save page" toast); ported into a DOM-free `src/core/editor-save.ts`. | Spike's dirty-flag + flush-before-navigate | Production behaviour is the contract users have; spike's was a shortcut. |
| 11 | The CM6 content element carries class `wn-editor` and the placeholder class `wn-placeholder`; CM6 layout CSS joins the base sheet inside `injectStyles` (theme sheet stays last); no `!important`. | Keep `CM6_CSS` appended after the theme | Documented theme hooks keep working; fixes cascade-order bug; honours theming.md. |
| 12 | `surface-parity.test.ts` (tree shape) is replaced by span-level collapsed-text parity against the reader, extended to underline, tables, `linkBase` and `pageExists`. | Keep tree-shape parity | No editor tree exists under CM6 (findings §12). |
| 13 | Toolbar and link field read and restore selection from CM6 state; the pointerdown selection-snapshot machinery in `editor-toolbar.ts` is deleted. | Keep snapshot hack | CM6 selection is state and survives blur; the hack existed for contenteditable. |
| 14 | Verification: unit/integration tests on CM6 state in happy-dom, an agent-driven real-browser regression pass (Brave devtools MCP) during review, and `manual_review: local` (user signs off on a running dev server before merge). | Keep `deployed`; add Playwright | Under trunk a merge to `main` ships to production; a full editor rewrite gets human hands-on first. Changed from the issue's `deployed` on the user's answer. |
| 15 | Keep the `createEditor(el, options).mount()` builder API, UI plugin slots and `PluginRegistry`; drop `EditorInstance.insertText/deleteForward/deleteBackward` if only old tests use them. | Redesign the mount API | `main.ts` and the UI plugin contract stay stable; removes contenteditable test hooks only. |

## Design

### Module layout after the cutover

```
src/core/
  decorate.ts            walker: buildDocument → plugin.decorate → absolute DecorationSpan[] (+ blocks, lineStarts); cached per doc string
  text-edit.ts           TextEdit/TextCommand types helpers; minimalChange(old, next) → {from,to,insert}
  shortcuts.ts           SHORTCUT_BINDINGS (moved from editor-keymap.ts; pure)
  editor-save.ts         DOM-free autosave scheduler (ported from editor-lifecycle.ts)
  editor.ts              createEditor builder + mount on CM6 (rewritten)
  cm6/
    view.ts              EditorView factory: extensions, keymaps, plugin keymaps, link clicks, paste/drop
    live-preview.ts      spans → Decorations (line/mark/hide/replace/widget), active-line set, existence refresh effect
    widgets.ts           TextWidget, ImageWidget, CellSpacerWidget, table control widgets
    table-controls.ts    +/− row/column controls (StateField-free ViewPlugin over table regions)
    page-sessions.ts     Map<slug, EditorState>; get/put/rename/drop; fresh state on load/seed
    commands.ts          worldnotes keymap → CM6 commands; format/link/list/table adapters via text-edit
    theme.ts             CM6 layout CSS exported for injectStyles (no !important)
  plugins/
    table-ops.ts         pure: insertRow/deleteRow/insertColumn/deleteColumn/nextCell/prevCell/insertTable
```

Deleted: `caret-offset.ts`, `content-text.ts`, `cursor.ts`, `renderer.ts`, `line-renderer.ts`, `editor-commit.ts`, `editor-lifecycle.ts`, `editor-render.ts`, `link-existence-sync.ts`, `editor-keymap.ts`, `editor-text-ops.ts`, `editor-history.ts`, `page-buffers.ts`, `cm6/grammar-spans.ts`, `cm6/editor.ts`, `src/client/cm6-spike.ts`, `createEditorNavigation` (pure exports of `editor-navigation.ts` stay), plus their tests. Breadcrumb painting, titles-from-H1 and move-field glue from `editor-render.ts` move into `editor.ts` (or a small `editor-chrome-sync.ts` if it exceeds ~150 lines).

### Plugin contract (types.ts)

```ts
export type SpanKind = 'line' | 'mark' | 'hide' | 'replace' | 'widget'
export type WidgetSpec =
  | { type: 'text'; text: string; cls: string }            // bullet •
  | { type: 'image'; src: string; alt: string }             // safe src only
  | { type: 'cell-spacer'; width: string }                  // empty table cell
export interface DecorationSpan {
  kind: SpanKind
  from: number            // relative to token start (walker makes absolute)
  to: number
  cls?: string
  inactiveCls?: string    // line spans: applied only while the line is collapsed
  activeCls?: string      // line/mark spans: applied only while the line is active
  attrs?: Record<string, string>   // data-page, data-href, style (cell width) …
  widget?: WidgetSpec     // 'replace' (collapsed text) and 'widget' (zero-width)
}
export interface DecorateContext extends LinkContext {
  /** Spans for inline content that starts at `at` within the current token. */
  decorateInline(text: string, at: number): DecorationSpan[]
}
export interface TextSelection { anchor: number; head: number }
export interface TextEdit { from: number; to: number; insert: string; selection: TextSelection }
export type TextCommand = (text: string, sel: TextSelection, ctx: { plugins: ContentPlugin[] }) => TextEdit | null
export interface PluginKeyBinding { key: string; run: TextCommand }   // CM6 key names, e.g. 'Enter', 'Shift-Tab'
export interface ContentPlugin extends PluginLifecycle {
  name; version; kind: 'content'; tokens; blocks?
  decorate?(token: Token, ctx: DecorateContext): DecorationSpan[]
  keymap?: PluginKeyBinding[]
  renderToHTML?(token, ctx: StaticRenderContext): string
  rewriteLink?(token, ctx: LinkRewriteContext): string | null
}
```

- `decorate` implementations move the spike's per-token logic into each plugin, reusing the plugin's own helpers already used by `renderToHTML` (one safety helper call site per plugin, shared by both methods): headings, hr, blockquote, list item (bullet `replace` widget `• `, ordered mark, indent mark, inline content), code block (region line classes via the walker), table (see below), wiki link (`wikiLinkAddress(page, ctx.linkBase)`, literal when unfoldable, class from `wikiLinkClass(address, ctx.pageExists)`), link (`classifyLinkTarget`, `isSafeHref`, internal fold + `wikiLinkClass`, external `data-href`), image (`isSafeImageUrl`, hide source + `image` widget), bold, italic, strikethrough, underline, inline code.
- Walker (`decorate.ts`): region lines get `line` spans `wrapperClass + lineClass + wn-region-first/-last`; `token`-mode region lines are decorated by the owning plugin; inline content via `scanInline` with inline defs; result `{ spans (absolute, with line index), blocks, lineStarts, doc }` memoised on the document string so selection-only updates reuse it and the title/H1 pass shares the same `DocModel`.
- `TextWidget` emits `aria-hidden`; image widget attributes match the reader's `<img>` (`wn-image-img`, `loading=lazy`, `referrerpolicy=no-referrer`).

### Tables

- `TableState` (table.ts `match`) additionally computes `widths: string[]` (percent per column: longest trimmed cell source length per column / sum, floor 8%, renormalised) and stores it in `RowMeta.widths`.
- `decorate(table-row)`: per row, pipes → zero-width `mark` spans (faint only on the caret's row; tables activate per line, not block-expanded); each cell → `mark` `wn-table-cell wn-align-*` with `style="width:…"` plus inline spans for its content; empty or whitespace-only cell → `cell-spacer` widget with the same width; outer edges hidden. Header row line class `wn-table-head`. Separator line: zero height unless the caret is on it.
- `table-ops.ts` (pure, operating on full text + selection, returning `TextEdit`): `insertRow(at)`, `deleteRow(row)`, `insertColumn(at)`, `deleteColumn(col)`, `nextCell`, `prevCell`, `nextRowSameColumn`, `insertTable()`; rows rebuilt from `stripOuter` segments preserving outer-pipe style; deleting the last body row is allowed, deleting the header row or the last column is refused (returns null → controls disabled). Caret lands inside the target cell's content start.
- Table plugin `keymap`: `Tab`, `Shift-Tab`, `Enter` (only when the selection is inside a table region; otherwise `null` so the next binding runs). `Enter` on a last row whose cells are all blank replaces the row with an empty line (ends the table; caret on that line).
- `cm6/table-controls.ts`: ViewPlugin building zero-width widgets when the main selection is inside a table region: row "+" on each row boundary and column "+" on each column boundary, "−" for the caret's row and column, all absolutely positioned as small overlays on the table's edges inside the scroller (no reserved gutter or top band). Widgets `ignoreEvent() → true` with `mousedown` `preventDefault` (focus stays) and dispatch the matching `table-ops` edit through the adapter. Buttons have `aria-label`s ("Insert row below row 2", "Delete column 3") and 44px touch targets under `(pointer: coarse)`.

### Editor view (cm6/view.ts, commands.ts)

Extensions in precedence order: worldnotes keymap (`Prec.high`: format chords Mod-b/i/u, Mod-k link field, Mod-s save, Mod-Shift-d `copyLineDown`, Alt-↑/↓ `moveLine*`, Mod-Shift-k `deleteLine`, Mod-Backspace `deleteGroupBackward`, Mod/Alt-←/→ `cursorGroup*`, Mod-Shift-←/→ `selectGroup*`, Mod-z/Mod-Shift-z/Mod-y history, overrides that make Mod-i/Mod-u/Mod-/ not run CM6 defaults); plugin keymaps (list Enter/Tab/Shift-Tab, table Tab/Shift-Tab/Enter) via the `TextCommand` adapter, with block-region guards evaluated on the cached walker result (no second `buildDocument` per key); `defaultKeymap`; `historyKeymap`; `history({ minDepth: historyDepth })`; `EditorView.lineWrapping`; `placeholder` (class `wn-placeholder`); live preview; table controls; link clicks (`data-page` → `navigate` on collapsed lines or with Mod; `data-href` with Mod → `window.open(…, 'noopener,noreferrer')` re-gated by `classifyLinkTarget` + `isSafeHref`); `domEventHandlers` for paste (images first, then `text/plain`, then `text/uri-list` minus `#` lines) and drop/dragover (image files only, caret via `view.posAtCoords`); `contentAttributes: { class: 'wn-editor', 'aria-label': 'Page editor', spellcheck: 'true' }`; update listener → session store + autosave + title/toolbar refresh.

Formatting (Mod-b/i/u, toolbar list, Table insert): `editor-format.ts` pure functions over `view.state.doc.toString()` + selection, guarded by "selection inside block region → consumed no-op", dispatched via `minimalChange`. Copy/cut/paste of text and empty-selection linewise copy are CM6-native (source text). Line separators: `EditorState.lineSeparator` left default; documents are already `\n`-normalised on paste.

### Mount (editor.ts)

`createEditor(el, EditorOptions).mount()` builds: `createEditorState` (trail/current page), `createEditorDOM` (shell; `.wn-editor-wrap` hosts the view), notifications, `PageSessions`, `editor-save` scheduler, `EditorView`, toolbar (`editor-toolbar.ts` re-bound: `getSelection`/`apply` via the view; Table button added), link controller (`editor-link.ts` re-bound: capture `{text, from, to, page}` from state; staleness check on doc/page change; apply via adapter), page mover (`editor-page-move.ts` with an interface of `sessions.rename`, `save.retarget/flush`, `refreshChrome`), breadcrumb (`breadcrumb.ts`), UI plugin slots. Navigation: `pageAddressToSlug` → `canonicalOf` → session hit or `store.load` / `seedContentFor` → fresh state → `applyTrailNavigation` → `view.setState` → chrome refresh → caret at start; failures toast as today. `setContent` ("Load theirs") dispatches an undoable whole-doc change without scheduling a save. `pageExists.onChange` → `view.dispatch({ effects: refreshDecorations })`. Titles: on doc change, `titleOfDoc(cached DocModel)` → crumb label + `onTitleChange` when changed. `insertImages(files)` and toolbar Image picker use the pure `editor-image.ts` helpers plus the adapter (refuse inside blocks, cap 10, GIF original fetch, upload toasts, URL validation, one undo step per image).

### Error handling

Unchanged user-visible toasts and texts from today's editor (save failure, load failure, invalid address, image refusals, link staleness, move failures). Plugin `TextCommand`s that cannot apply return `null` (binding falls through). Table ops that would break the table (delete header/last column) return `null` and the corresponding control renders disabled.

## Testing

All in the existing Vitest projects; tests co-located in `src/core/__tests__` / `src/client/__tests__`.

- **Unit (pure):** `decorate` per plugin (offsets, safety: unsafe link/image/wiki stay literal; `linkBase` resolution; `pageExists` → `wn-link-missing`; underline; bullet vs ordered); walker (regions, absolute offsets, memoisation); `table-ops` (insert/delete row/column with and without outer pipes, ragged rows, alignment preserved, refusals, caret placement, `insertTable`); table widths (proportions, floor, renormalisation); list `TextCommand`s (ported from `listItem.test.ts` onKeydown cases); `minimalChange`; `editor-save` scheduler (page captured at schedule, flush, retarget, failure toast) ported from lifecycle tests.
- **Parity:** collapsed-text parity of spans vs reader `textContent` (minus `.wn-punct`, image alt/src) over a corpus that includes underline, tables, fences, `linkBase` and `pageExists`; same-class-vocabulary assertions for link classes.
- **CM6 integration (happy-dom, real `EditorView`):** regressions from the issue — forward Delete at the end of an empty line before `- item` yields `- item` on that line; Backspace at the start of a list line; Alt+↑/↓ on a single line moves exactly one line, on a multi-line selection moves the block; Enter list continuation / empty item ends list; Tab/Shift-Tab in lists and tables; format chords and Mod-i/Mod-u/Mod-/ not reaching CM6 defaults; Ctrl+Shift+D/K; per-page undo surviving navigate-away-and-back and page move; link clicks (collapsed vs active, Mod-click external with safety re-gate); table decorations (cell marks with widths, spacer for empty cells, pipes hidden/dimmed, separator) and table controls dispatching edits; toolbar (aria-pressed from `activeFormats`, Table button, disabled inside blocks); link field flow (prefill, apply, staleness); image paste/drop/picker (mocked uploader/fetcher); titles from H1; link-existence refresh; autosave/conflict `setContent`; UI plugin slots; shortcuts overlay table matches bindings.
- **Server:** `node-smoke.test.ts` stays green (plugins/defaults imports no DOM/CM6 modules).
- **Coverage:** `npm run test:coverage` ≥ 80% on all four metrics with legacy modules gone.
- **Real browser (review phase, agent-driven via Brave devtools MCP against `npm run dev`):** forward Delete / Backspace around list items, headings, links and fences; Alt+↑/↓; Ctrl+B/I/U/K; table +/−, Tab/Enter in cells, column alignment; copy/cut/paste incl. linewise; image paste; undo across navigation; mobile emulation (toolbar link on touch, table controls); IME not automatable — listed for manual review.
- **Manual review (local, `npm run dev`, user signs in or uses auth-disabled dev config):** open a page with lists/table/code/links; reproduce the original Delete-before-list case; move lines with Alt+↑/↓; edit a table with the +/− controls, Tab and Enter; use the toolbar Table button; navigate away and back and undo; paste an image; change the slug; on a phone or mobile emulation, use the toolbar and edit a table.

Commands: `npm run typecheck`, `npm run lint`, `npm test`, `WN_TEST_PG_URL=postgres://postgres@localhost:54432/worldnotes npm run test:coverage`, `npm run build`.

## Steps

- [x] 1. Plugin `decorate()` contract and walker: add `DecorationSpan`/`WidgetSpec`/`DecorateContext` types and `decorate` on every content plugin (incl. underline, `linkBase`, `wikiLinkClass`, table cells with proportional widths/alignment/spacers); `src/core/decorate.ts` walker with per-document memo; spike `live-preview.ts` consumes it; delete `cm6/grammar-spans.ts`; parity tests extended (underline, tables, `linkBase`, `pageExists`). `render()` still present.
- [x] 2. Pure key commands and shortcut table: `TextEdit`/`TextCommand`/`PluginKeyBinding` + `minimalChange` (`src/core/text-edit.ts`); list Enter/Tab/Shift-Tab as `listItem.keymap`; `plugins/table-ops.ts` + table `keymap` (Tab/Shift-Tab/Enter); move `SHORTCUT_BINDINGS` to `src/core/shortcuts.ts` (add table rows) and point `shortcuts-help.ts` at it; `listItem.onKeydown` deleted so `plugins/defaults` no longer imports `caret-offset`/`editor-keymap`; node-smoke green.
- [x] 3. CM6 editing surface: `cm6/view.ts`, `cm6/commands.ts`, `cm6/widgets.ts`, `cm6/page-sessions.ts`, `cm6/theme.ts` into `injectStyles` (no `!important`, theme last), `.wn-editor`/`.wn-placeholder` hooks; worldnotes keymap with overrides, plugin keymaps, format chords, link clicks, paste/drop hooks (callbacks), existence refresh effect; regression tests from the issue (Delete before list, Alt+↑/↓, etc.). Spike surface switches to these modules.
- [x] 4. Table controls: `cm6/table-controls.ts` (+/− row/column widgets while the caret is in a table, aria labels, touch targets, disabled states) and table CSS for cells/gutter/controls; tests.
- [x] 5. Mount on CM6: rewrite `editor.ts` (builder API kept) with navigation, per-page sessions, `editor-save.ts` autosave (production semantics), `setContent`, page move/`pageMoved`, breadcrumb + titles from H1, link existence, UI plugin slots, image insertion (`insertImages`, paste/drop/picker); `main.ts` mounts it unconditionally (no `?cm6`); `cm6-spike.ts` and its test removed; client tests updated.
- [x] 6. Toolbar and link field on CM6: re-bind `editor-toolbar.ts` (selection from state, snapshot machinery removed, Table button, Image picker) and `editor-link.ts`/`link-field.ts` to the view; shortcuts overlay lists the CM6 binding set; tests.
- [x] 7. Delete the contenteditable editor: remove the legacy modules and their tests listed in Design, `render`/`onNavigate`/`onKeydown`/`onUpdate` from `ContentPlugin` and all plugins, `EditorContext` remnants, unused `EditorInstance` test hooks, dead CSS (`.wn-remote-cursor-label`, `[data-expanded]` rule), `surface-parity.test.ts` (replaced in step 1); update `index.ts`; coverage ≥ 80%.
- [x] 8. Docs: `docs/architecture.md` (source layout, single renderer, content model, keyboard handling, page moves), `docs/theming.md` (editor hooks, CM6 classes, table cells/controls, collapsed vs active), `docs/shortcuts.md` (CM6 bindings, table keys, undo grouping), `docs/overview.md`, `docs/api.md` line 459, `AGENTS.md` editing guidelines (single renderer / text fidelity rewritten for `decorate` + CM6), `docs/research/cm6-spike-findings.md` marked superseded by #29.

## Risks & open questions

- *Accepted:* CM6 (+ `@codemirror/language`/lezer via `commands`) moves into the main edit chunk (~446 kB unminified / ~91 kB gzip minified per findings). Only editors download it; minification is a non-goal.
- *Accepted:* Undo granularity changes to CM6 time-grouped typing (`newGroupDelay`); command-level edits stay one step each.
- *Accepted:* User-authored admin theme CSS targeting old editor DOM (`div[data-line]` inside `.wn-editor`, `.wn-table[data-expanded]`) stops matching in the editor; no themes ship with the repo; the reader is unchanged.
- *Accepted:* Inline-block table cells and gutter controls depend on real layout that happy-dom cannot check; covered by the agent browser pass and the local manual review.
- *Accepted:* IME composition, screen-reader behaviour and real mobile keyboards are verified only manually (local review), not by automated tests.
- *Accepted:* Whole-document decoration pass per document change (memoised for selection-only updates); fine to ~5k lines per spike measurements.
- *Accepted:* Proportional table widths are editor-only; the reader keeps its flex layout (sanctioned divergence, documented in theming.md).

## Implementation notes

- 2026-12-04 (step 1, minor): verbatim region lines (the table separator) never reach `decorate`, so the collapsed-separator class is carried by a new optional, editor-only `BlockDef.inactiveLineClass` that the walker applies, instead of a `line` span from the plugin. The reader ignores it.
- 2026-12-04 (step 1, minor): the cell-spacer widget is used only for zero-length cells (`||`); whitespace-only cells keep a width-styled mark so the caret can sit inside them.
- 2026-12-04 (step 1, minor): the column width floor fixes floored columns at 8% and splits the remainder proportionally (plain renormalising pushed floored columns back under 8%); 13+ columns fall back to equal widths.
- 2026-12-04 (step 2, minor): to keep the branch working while the legacy editor is still the default, `editor-lifecycle.ts` gained a temporary adapter that runs plugin `keymap` bindings (Enter/Tab/Shift-Tab); it is removed with the legacy editor in step 7. Indexed table ops take a row/column index argument after the `TextCommand` parameters.
- 2026-12-04 (step 3, minor): plugin key commands find block regions through `blockAtLine` (step 2), now memoised on the last (text, plugins) pair instead of reading the view's `decorateDocument` result, which keeps the pure commands free of link context; one block pass per document version either way.
- 2026-12-04 (step 4, minor): control widgets return `true` from `ignoreEvent()` (the Design said `false`): in CM6 `true` is what lets the button own its click without the editor moving the selection. Disabled "−" controls use `aria-disabled` (a `disabled` button would swallow the mousedown that keeps focus in the editor). Column controls sit one character inside header cells because CM6 renders a widget at a mark edge outside the mark.
- 2026-12-04 (step 5, minor): breadcrumb/title/move-field glue lives in `src/core/editor-chrome-sync.ts` and CM6 image insertion in `src/core/cm6/images.ts`. `EditorCallbacks.onDropImages` gained a third `skipped` argument so the "Skipped files that are not images" toast survives. The toolbar and link field are not mounted in this step's commit (Mod-k inert) because their contenteditable-bound modules are re-bound in step 6; their old `[M]` tests were deleted here and are rewritten in step 6. Contenteditable-only test files (clipboard, selection, shortcuts, links) were deleted; their feature-level assertions moved to `editor-integration.test.ts` and `cm6-view.test.ts`. The orphaned legacy lifecycle keeps compiling via a local `LegacyEditorInstance` until step 7.
- 2026-12-04 (step 6, minor): `SHORTCUT_BINDINGS` rows carry a `bindings` field (the CM6 key names each row documents) so a test pins documented keys and the keymap to each other both ways. Toolbar format buttons share `formatAction` in `cm6/commands.ts` with the chords.
- 2026-12-04 (step 7, minor): the internal CM6 link callback is named `onOpenPage` (was `onNavigate`); `createEditorDOM` builds the `.wn-cm-host` directly (`EditorDOM.cmHost` replaces `editorDiv`/`placeholder`); all `.wn-remote-cursor*` CSS removed (nothing creates it); `editor-format.ts` carries its own line-range helper after `editor-text-ops.ts` was deleted; `index.ts` also exports `decorateDocument`, `PluginRegistry`, `defaultUiPlugins` and the decoration / key-command types. Coverage after deletion: statements 90.66%, branches 85.77%, functions 89.65%, lines 91.89%.
- 2026-12-04 (review fixes, minor): page switching moved out of `mountEditor` into `src/core/editor-session-nav.ts` (`createSessionNavigation`); one memoised `cachedDocument(text, plugins)` in `document.ts` replaces the three per-consumer block caches; `plugins/table.ts` exports one `splitRow` used by detection, rendering, `table-ops.ts` and the controls (`RowMeta.cellStart`/`outerEnd` dropped; Design's `stripOuter` is now `splitRow`); column controls moved from inside header cells (step 4 note) to one `.wn-table-colbar` widget at the header line start, positioned from the table's percentage widths; table ops switch a pipeless table to outer pipes when a blank edge cell would otherwise read as an outer pipe; `EditorExtensionOptions.fetchOriginals` gates GIF-HTML paste; plain Tab inserts two spaces (restores today's behaviour); file drops never fall through to CM6's raw-text insertion.
- 2026-12-04 (manual review, amendment agreed by the user): Decisions 3, 4 and 5 amended — zero-width pipes, per-line activation and a collapsed separator for tables (no layout shift on entering a table), one grid border aligned with the text, controls overlaid without reserved space, and Enter on an empty last row leaves the table. Also in scope at the user's request: the editor page declares `color-scheme: light dark` so scrollbars follow the dark scheme (pre-existing on `main`).

## Review

Mode: sub-agents

Reviewers: Lens A (plan conformance & correctness), Lens B (code quality), Lens C (security & scalability), plus an agent-driven real-browser pass (headless Chromium against a dev server on a throwaway database, desktop and 390px mobile emulation). After fixes: `npm run typecheck`, `npm run lint`, `npm run format:check` clean; `npm run test:coverage` with the Postgres suites: 82 files, 1438 tests passed; coverage 94.92 / 89.32 / 95 / 96.27 (statements / branches / functions / lines); `npm run build` ok.

### Fixed (related)

| Finding | Source | Severity | Commit |
| ------- | ------ | -------- | ------ |
| Table ops broke tables without outer pipes (edge column insert, new blank rows) and tests pinned the broken output | A | major | c25b1a9 |
| Plain Tab moved focus out of the editor instead of inserting two spaces | A | major | d974fa6 |
| Column controls inside header cells split each header cell into two boxes (per-character wrapping on mobile) | browser | major | d7bb6ef |
| Dropping a non-image file inserted its raw contents into the page | browser (Step 7 report) | major | 1ae17b5 |
| `editor-save` guards (empty-save skip, in-flight flush) untested | B | major | d88763a |
| Table button below a table merged into it | A | minor | f03bf58 |
| Ctrl/Cmd with any mouse button opened links | A | minor | 3359777 |
| Edge column controls clipped at narrow widths | browser | minor | 06e942b |
| GIF-HTML paste swallowed without an image fetcher | C | minor | 98112d0 |
| Three single-entry block caches; extra full parse per Enter/Tab | C, B | minor | ca409ea |
| Pipe-splitting rule triplicated; controls dispatch bypassed `applyTextEdit`; controls `build` too large | B | minor | 5487d13 |
| `formatAction` non-exhaustive; chord markers duplicated | B | minor | 47f34bc |
| Untyped `Object.assign` callbacks; `blocksOf` defined twice | B | minor | 5d0cc3f |
| `setContent` whole-document replace | B | minor | 303cd61 |
| Shown-page reload after a move untested | B | minor | 1aa5721 |
| Click-time `data-href` re-gate untested | B | minor | 62d1002 |
| `mountEditor` ~340 lines with forward references | B | minor | 2588320 |

### Deferred

- *nit (C):* selection-only moves rebuild all decoration objects (walk itself is memoised); within the accepted whole-document risk.
- *nit (B):* tests asserting absence of retired CSS strings; `buffers` naming left in the page-move test harness.
- *nit (B):* `editor-format.ts` line helper duplicates `text-edit.ts` `lineStarts`/`lineAt`.
- *nit (B):* unused fields/options: `PageSessions.has`, `DecoratedDocument.lineStarts`, `EditorExtensionOptions.placeholder`/`extra`, `EditorExtensions.preview`, `onPasteImages` `pos`, span `target` attr in `link.ts`, unreachable `at < 0` branch in `wikiLink.ts`, unused `DecorationSpan.activeCls`.
- *nit (fix agent):* two table-control clicks within CM6's grouping delay can merge into one undo step.
- *nit (browser):* at 390px a short header label in a narrow column ("Qty") can wrap below the dimmed pipe while the caret is in the table.
- *unrelated, pre-existing (C):* out-of-order navigation loads can land on the wrong page; "Load theirs" from the conflict toast writes into whichever page is shown; a pending autosave for page A is replaced when typing on page B within the debounce (single save-timer slot, same as `main`).

### Dismissed

- None.

### Update from main

`origin/main` is an ancestor of the branch (fetched 2026-12-04): no incoming commits, no conflicts.

### Manual review

| Item | Commit |
| ---- | ------ |
| Plan amended (Decisions 3, 4, 5) after the user's table feedback | 6b7a6ac |
| Editor scrollbars follow the dark scheme (`color-scheme: light dark`) | 8abacf7 |
| Enter on an empty last table row ends the table (escapes a table on the last line) | a2cc712 |
| Entering a table no longer moves its cells (zero-width pipes, per-line activation via editor-only `BlockDef.activation`, collapsed separator); one shared grid border; no stray rule | e25a8df |
| Table controls overlay the table's edges with nothing reserved (no gutter, no top band); `.cm-scroller` no longer clips so edge controls straddle the table edge without covering cell text | 45efc33 |
| Docs for the control placement | 8a9c353 |

Checks after these fixes: typecheck, lint, format check clean; `npm run test:coverage` with the Postgres suites: 82 files, 1440 tests passed (94.86 / 89.27 / 94.92 / 96.22); build ok. Browser (dark, 1457×1017 and 390×800): row positions identical before and after clicking into a table, the click lands on the clicked row, tables align with the text, controls unclipped, Enter on the empty last row leaves the table.

Hand-over at: 8a9c353

Sign-off: user, 2026-12-04 ("review is done, file, merge, clean up").
