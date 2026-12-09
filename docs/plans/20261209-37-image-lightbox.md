---
issue: 37
title: Click an embedded image to view it full screen (lightbox)
type: feature
branch: feature/37-image-lightbox
status: filed
created: 2026-12-09
mode: automated
manual_review: deployed
workspace: worktree   # chosen when landmark-plan creates the branch
pr: "https://github.com/AlexMason/worldnotes/pull/38"
---

# Click an embedded image to view it full screen (lightbox)

Issue: #37

## Goal

Clicking an embedded markdown image (`![alt](src)`) in either the anonymous read view or the CM6 editor opens it in a full-screen lightbox: a dimmed overlay covering the viewport with the image scaled down to fit (never enlarged past its natural size). A click or tap anywhere, or Escape, closes it and leaves the page exactly as it was (scroll position, editor text, selection).

## Non-goals

- Zooming or panning inside the lightbox (pinch, wheel, drag), apart from the browser's own pinch zoom.
- Gallery navigation (next/previous, swipe) between a page's images.
- Open/close animations.
- A visible close button. Closing is click/tap anywhere or Escape.
- A caption. The alt text stays on the lightbox `<img>` for assistive tech only.
- Images that are not engine-rendered `img.wn-image-img`: admin header/footer band HTML, the admin favicon preview, and images inside links (`[![a](i)](u)` renders no `<img>` today anyway).
- A no-JS fallback. Without `HTMLDialogElement` the image just stays inline, as it does today.
- Upscaling small images to fill the screen.

## Context

- Images render as `<img class="wn-image-img" … loading="lazy" referrerpolicy="no-referrer">` on both surfaces:
  - reader: `src/core/plugins/image.ts` `renderToHTML`, wrapped in `span.wn-image` with hidden punct/alt/src spans;
  - editor: `src/core/cm6/widgets.ts` `ImageWidget.toDOM`, which only appears on *inactive* lines (`src/core/cm6/live-preview.ts:111-116`); an active line shows the source and no image.
- CM6 ignores events on that widget. `WidgetType.ignoreEvent` defaults to `true`, and `eventBelongsToEditor` (`@codemirror/view`) drops them, so a click on an editor image does nothing today: no caret move and no `domEventHandlers`. A document-level listener still receives the click, and the lightbox cannot collide with caret placement or the link-click handler in `src/core/cm6/view.ts`.
- The reader already ships hand-written ES5 inline scripts, so it is no longer zero-JS:
  - `SEARCH_SCRIPT` in `src/server/render/layout.ts`;
  - `liveReaderScript` in `src/server/render/live-reader.ts`, which swaps `article.wn-article` in place on live updates;
  - `SW_REGISTER_SCRIPT` in `src/server/render/pwa.ts`.

  `renderLayout` emits them in `<script>` tags at the end of `<body>` (`layout.ts:359-362`). The editor shell (`src/server/render/editor-shell.ts:116`) inlines `SW_REGISTER_SCRIPT` the same way before the client module.
- Inline-script test pattern: `src/client/__tests__/live-reader-script.test.ts` runs the string with `new Function(...)()` under happy-dom (dom project). happy-dom 20.9 supports `HTMLDialogElement.showModal()`/`close()` (verified while planning).
- Shared CSS: `EDITOR_CONTENT_CSS` in `src/core/styles.ts` is in the reader `<style>` (`layout.ts:376`) and in the editor's injected `#worldnotes-styles` (`src/core/editor-dom.ts:520-526`). `.wn-image-img` is styled at `styles.ts:337`. Theme tokens are `--wn-*` with `var()` fallbacks, documented in `docs/theming.md` (§3 per-surface overrides table, "Selectors worth knowing").
- No CSP header is set anywhere, so inline scripts need no nonce.
- Route tests: `src/server/__tests__/pages-html.test.ts` (reader HTML) and `src/server/__tests__/edit-routes.test.ts` (editor shell HTML).

## Decisions

| # | Decision | Alternative considered | Reason |
| - | -------- | ---------------------- | ------ |
| 1 | One hand-written ES5 inline script (`LIGHTBOX_SCRIPT`, new `src/server/render/lightbox.ts`) emitted on every `renderLayout` page AND in the editor shell. | A TS module in the client bundle plus a separate reader script; or a CM6 extension for the editor. | One implementation for both surfaces, so they can't drift. The editor widget swallows CM6 events anyway, so a document listener is the only hook that needs no widget change. This matches the existing `live-reader`/`pwa` inline-script pattern. |
| 2 | Document-level delegated `click` listener matching `img.wn-image-img`. | Per-image listeners (plugin markup or `ImageWidget.toDOM`). | Keeps working after live-reader article swaps and CM6 widget re-creation. Plugin output and widget DOM stay untouched, so reader/editor parity tests are unaffected. |
| 3 | Native `<dialog>` opened with `showModal()`. | A hand-rolled fixed `<div>` overlay with its own Escape/focus handling. | The browser handles Escape (`cancel`), the top layer, background inertness, and focus return on close. Less code, fewer a11y bugs. |
| 4 | Size: `max-width/max-height: 100%` of the viewport-sized dialog, `object-fit: contain`, no width/height set, so the image fits but is never upscaled. | Always scale to fill the screen. | User choice: small images stay sharp. |
| 5 | Close on any click/tap inside the dialog (it covers the viewport) or Escape; no button. | An added × button. | User choice. |
| 6 | No caption; the lightbox `<img>` copies `alt`. | Show the alt text as a caption. | User choice. |
| 7 | Editor: a plain primary click on a collapsed-line image opens the lightbox (same gesture as the reader). | Ctrl/Cmd-click only. | User choice. It can't steal caret placement: the click is a no-op today, and active lines show source, not the image. |
| 8 | The backdrop colour lives on the dialog element, via token `--wn-color-lightbox-backdrop` (fallback `rgba(0, 0, 0, 0.85)`). `::backdrop` is transparent. | Styling `::backdrop` with the token. | `::backdrop` inherits custom properties only in recent engines (Chrome 122 / Firefox 120 / Safari 17.4). A viewport-sized dialog reads `:root` tokens everywhere. |
| 9 | Lock page scroll while open: `html:has(dialog.wn-lightbox[open]) { overflow: hidden; }`. | No lock. | Wheel/touch scrolling behind the modal would move the page, which breaks "returns where you were". `:has` is already used in the reader CSS (`layout.ts:193`). |
| 10 | Ignore non-primary buttons, already-`defaultPrevented` clicks, and images inside an `<a>`. Modifier keys do NOT suppress opening. | Also skip modifier clicks. | Never hijack link navigation. Images carry no Mod-click semantics of their own. |
| 11 | Feature-detect `window.HTMLDialogElement`; without it the script does nothing. | Polyfill or fallback overlay. | Every supported browser has `<dialog>`, and the degradation is "image stays inline", which is today's behaviour. |
| 12 | Review mode: fresh-context sub-agents. | Shell-driven or same-context review. | The harness can spawn fresh-context sub-agents. |

## Design

**`src/server/render/lightbox.ts`** exports `LIGHTBOX_SCRIPT: string`, a hand-written ES5 IIFE string like `SW_REGISTER_SCRIPT`, so bundler/tsx transforms can't rewrite it. File header comment in the live-reader style. Behaviour:

```js
(function(){
if(!window.HTMLDialogElement)return;
var dlg=null,big=null;
document.addEventListener('click',function(e){
  if(e.defaultPrevented||e.button!==0)return;
  var t=e.target;
  if(!t||!t.matches||!t.matches('img.wn-image-img')||t.closest('a'))return;
  if(!dlg){
    dlg=document.createElement('dialog');dlg.className='wn-lightbox';
    dlg.setAttribute('aria-label','Image viewer');
    big=document.createElement('img');big.className='wn-lightbox-img';
    big.setAttribute('referrerpolicy','no-referrer');
    dlg.appendChild(big);
    dlg.addEventListener('click',function(){dlg.close()});
    document.body.appendChild(dlg);
  }
  big.setAttribute('src',t.getAttribute('src'));big.setAttribute('alt',t.getAttribute('alt')||'');
  if(!dlg.open)dlg.showModal();
});
})();
```

- The dialog is created lazily once and reused. It lives on `<body>`, outside `article.wn-article` and `#wn-app`'s editor DOM, so live swaps and CM6 never touch it.
- `src` is copied from an engine-rendered `<img>` whose src already passed `isSafeImageUrl`, so no new URL sink. `referrerpolicy="no-referrer"` matches the inline image.
- Escape is native (`cancel` → close). Focus returns to the previously focused element natively, so the editor keeps its caret/selection. No document text is touched.

**CSS**, appended to `EDITOR_CONTENT_CSS` in `src/core/styles.ts` (both surfaces):

```css
.wn-image-img { cursor: zoom-in; }   /* merged into the existing rule */
html:has(dialog.wn-lightbox[open]) { overflow: hidden; }
dialog.wn-lightbox { box-sizing: border-box; width: 100vw; height: 100vh; height: 100dvh;
  max-width: none; max-height: none; margin: 0; padding: 0; border: 0;
  background: var(--wn-color-lightbox-backdrop, rgba(0, 0, 0, 0.85)); cursor: zoom-out; }
dialog.wn-lightbox[open] { display: flex; align-items: center; justify-content: center; }
dialog.wn-lightbox::backdrop { background: transparent; }
.wn-lightbox-img { max-width: 100%; max-height: 100%; object-fit: contain; }
```

**Wiring:**

- `renderLayout` (`layout.ts`) appends `<script>${LIGHTBOX_SCRIPT}</script>` next to `SW_REGISTER_SCRIPT`, on every layout page. It's cheap and inert where there are no `.wn-image-img` images.
- `editorShellHtml` adds the same tag before the client module script.

## Testing

Unit (dom project), new `src/client/__tests__/lightbox-script.test.ts`: run `LIGHTBOX_SCRIPT` with `new Function` in happy-dom (pattern from `live-reader-script.test.ts`) and cover:

- A click on `img.wn-image-img` opens `dialog.wn-lightbox` with `showModal`. The lightbox img has the same `src`/`alt` and `referrerpolicy="no-referrer"`.
- A click inside the open dialog closes it. A second image click reuses the one dialog with the new src.
- No-ops:
  - a non-`wn-image-img` `<img>`;
  - an image inside `<a>`;
  - a non-primary button;
  - a `defaultPrevented` click;
  - `HTMLDialogElement` absent (stubbed).
- Live-swap resilience: replace the container's DOM (as the live reader does), click a new image, and the lightbox opens.
- Editor: mount the CM6 editor (`createEditorExtensions` + `defaultPlugins`, as in `src/core/__tests__/cm6-view.test.ts`) with `![a](https://x.test/a.png)\nx` and the caret on line 2. Clicking the widget `img` opens the dialog; the document text and selection are unchanged.

Route tests:

- `pages-html.test.ts`: the reader page body contains the lightbox script.
- `edit-routes.test.ts`: the editor shell body contains it.

Static checks: `npm run typecheck`, `npm run lint`. Full gate at filing: `npm run test:coverage`. The script is a string, so it adds no uncovered lines.

Real-browser check during implementation (Brave devtools MCP, `npm run dev`), since happy-dom doesn't emulate native dialog Escape, top-layer layout, or scroll lock:

- reader and editor: click an image → full-viewport dimmed overlay, image fitted;
- a small image is not upscaled;
- Escape closes, and a click closes;
- page scroll is unchanged after closing;
- mobile emulation (390×844): tap opens, tap closes;
- editor: text unchanged and the caret is where it was.

Screenshots go in Implementation notes. Manual review is `deployed`: the user tests after merge.

## Steps

- [x] 1. `feature: lightbox inline script and styles (#37 step 1/3)`. Add `src/server/render/lightbox.ts` (`LIGHTBOX_SCRIPT`), the lightbox CSS in `src/core/styles.ts` (`cursor: zoom-in` on `.wn-image-img`, dialog/img/scroll-lock rules, `--wn-color-lightbox-backdrop`), and `src/client/__tests__/lightbox-script.test.ts` (all unit cases above, including the CM6 editor case).
- [x] 2. `feature: emit the lightbox on reader pages and the editor shell (#37 step 2/3)`. Add the `<script>` tag in `renderLayout` and `editorShellHtml`, plus assertions in `pages-html.test.ts` and `edit-routes.test.ts`. Then run the real-browser check (reader + editor, desktop + mobile emulation) and record the results in Implementation notes.
- [x] 3. `docs: document the image lightbox (#37 step 3/3)`.
  - `docs/theming.md`: add `--wn-color-lightbox-backdrop` to the §3 table (new "Image lightbox" row) and `.wn-lightbox` / `.wn-lightbox-img` to "Selectors worth knowing".
  - `docs/architecture.md`: the lightbox inline script, its document-level delegation, and that it is emitted on reader pages and the editor shell.

## Risks & open questions

- *accepted*: Browsers without `:has()` (pre-2023) won't lock page scroll while the lightbox is open. That is cosmetic, and the lightbox still works.
- *accepted*: An admin theme that restyles `.wn-image-img` with `pointer-events: none` would disable the lightbox. That is the theme author's choice.

## Implementation notes

- 2026-12-09, worktree provisioning: `node_modules` (hard-linked copy) and `.env` came from the main checkout, as for #17/#20.
- 2026-12-09, minor deviation (real-browser check): the Testing section named `npm run dev`, but `manual_review: deployed` forbids running `dev_environment`. The check used a throwaway harness in `/tmp` instead, not committed and deleted afterwards. It held:
  - a reader page generated with `renderLayout` + `renderReaderHtml`;
  - the editor shell from `editorShellHtml`, mounting `createEditor` over an in-memory page store (esbuild bundle);
  - a 2400×1600 SVG and a 160×100 SVG, served by `python3 -m http.server`.

  Results:
  - Reader, desktop (Brave, real clicks):
    - Clicking an image opens a viewport-sized modal dialog with background `rgba(0, 0, 0, 0.85)` and `html { overflow: hidden }`.
    - The big image is fitted (887×591 in a 1101×591 viewport). The small one stays 160×100, centred, not upscaled.
    - Escape closes it, and so does a click.
    - `scrollY` is the same before opening and after closing.
    - One early run showed a scroll jump to the page bottom on Escape. It did not reproduce in four later runs (fresh reloads, same sequence), so it is attributed to the harness tab's first lazy-image load.
  - Editor (headless Chromium, real clicks):
    - Clicking the collapsed-line image widget opens the lightbox.
    - The active line, caret (anchor/offset) and editor scroll are unchanged.
    - Focus moves to the dialog and returns to `.cm-content` on Escape.
  - Mobile emulation (390×844, touch): tapping opens it, with the image fitted to 390×260. Tapping the backdrop closes it, and scroll is unchanged.

## Review

Mode: sub-agents

Review skipped at the user's request (2026-12-09): no reviewers were dispatched, so there are no findings. Verification rests on the unit, route and real-browser checks recorded in Implementation notes.

Sign-off: given at plan approval (manual_review: deployed)
