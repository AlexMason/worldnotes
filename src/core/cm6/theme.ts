// ─── CM6 theme — layout CSS for the CodeMirror surface ───────────────────────
// The live-preview layer emits the SAME class vocabulary as the reader
// (`wn-h1`, `wn-bold`, `wn-wiki-link`, …), so EDITOR_TOKENS_CSS +
// EDITOR_CONTENT_CSS style it unchanged. These rules cover what a flat list of
// `.cm-line` siblings needs instead of the old per-region wrapper elements.
// Joined into the base sheet by `injectStyles` (the admin theme sheet stays
// last) and specific enough to beat CM6's base theme without important-flags.

export const CM6_CSS = `
/* Layout (column width, padding, scroll) comes from the shared .wn-editor-wrap / .wn-editor-col chrome. */
.wn-cm-host { min-height: 100%; }
.wn-cm-host .cm-editor { background: transparent; color: var(--wn-color-fg, #23211d); font-size: var(--wn-font-size-body, 16px); line-height: var(--wn-line-height, 1.65); }
.wn-cm-host .cm-editor.cm-focused { outline: none; }
.wn-cm-host .cm-scroller { font-family: var(--wn-font-family, serif); line-height: inherit; }
/* The editor grows with its content and .wn-editor-wrap scrolls, so the CM6
   scroller need not clip: overlays on a table's edges (table-controls.ts)
   may reach into the wrap's padding instead of covering cell text. */
.wn-cm-host .cm-editor .cm-scroller { overflow: visible; }
.wn-cm-host .cm-content { padding: 0; caret-color: var(--wn-caret-color, #1a5fb4); }
.wn-cm-host .cm-line { padding: 0; }
.wn-cm-host .cm-cursor { border-left-color: var(--wn-caret-color, #1a5fb4); }
.wn-cm-host .cm-editor .cm-selectionLayer .cm-selectionBackground,
.wn-cm-host .cm-editor.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground { background: color-mix(in srgb, var(--wn-color-accent, #1a5fb4) 22%, transparent); }

/* Region wrappers are per-line here: first/last classes rebuild the box. */
.wn-cm-host .cm-line.wn-code-block { margin: 0; padding: 0 .9em; border-radius: 0; }
.wn-cm-host .cm-line.wn-code-block.wn-region-first { margin-top: .5em; padding-top: .6em; border-radius: var(--wn-radius-code, 4px) var(--wn-radius-code, 4px) 0 0; }
.wn-cm-host .cm-line.wn-code-block.wn-region-last { margin-bottom: .5em; padding-bottom: .6em; border-radius: 0 0 var(--wn-radius-code, 4px) var(--wn-radius-code, 4px); }
.wn-cm-host .cm-line.wn-table { margin: 0; }
/* Table rows: per-cell inline-block marks sized by the plugin's proportional
   column widths (inline style). One shared grid, as in a collapsed-border
   table: every cell draws its right + bottom border, the row its left and
   the header row its top. Pipes are zero-width in every state (only the
   caret's row shows them, faintly, drawn leftwards from the cell edge so
   they never widen the row or the scroller), so entering a table never
   moves a cell. */
.wn-cm-host .cm-line.wn-table-row { display: flex; flex-wrap: nowrap; border-left: 1px solid var(--wn-color-table-border, var(--wn-color-border, #e3ded4)); }
.wn-cm-host .cm-line.wn-table-head { border-top: 1px solid var(--wn-color-table-border, var(--wn-color-border, #e3ded4)); }
.wn-cm-host .cm-line.wn-table-row .wn-table-cell { display: inline-block; box-sizing: border-box; flex: 0 1 auto; min-width: 0; white-space: pre-wrap; border-width: 0 1px 1px 0; }
.wn-cm-host .cm-line.wn-table-row .wn-table-cell-empty { min-height: 1.5em; }
.wn-cm-host .cm-line.wn-table-row .wn-punct { display: inline; }
.wn-cm-host .cm-line.wn-table-row .wn-table-pipe { display: inline-block; position: relative; flex: none; width: 0; overflow: visible; white-space: pre; direction: rtl; }
/* Separator: zero height (and no rule) unless the caret is on it. */
.wn-cm-host .cm-line.wn-table-sep { border-bottom: none; }
.wn-cm-host .cm-line.wn-table-sep-collapsed { height: 0; overflow: hidden; }
.wn-cm-host .cm-line.wn-table-sep.wn-line-active { font-size: var(--wn-font-size-small, 14px); line-height: 1.5; color: var(--wn-color-punct, #a39b8d); }
`
