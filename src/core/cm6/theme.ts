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
.wn-cm-host .cm-content { padding: 0; caret-color: var(--wn-caret-color, #1a5fb4); }
.wn-cm-host .cm-line { padding: 0; }
.wn-cm-host .cm-cursor { border-left-color: var(--wn-caret-color, #1a5fb4); }
.wn-cm-host .cm-editor .cm-selectionLayer .cm-selectionBackground,
.wn-cm-host .cm-editor.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground { background: color-mix(in srgb, var(--wn-color-accent, #1a5fb4) 22%, transparent); }
/* The placeholder sits inline in the first line, not over the shell. */
.wn-cm-host .cm-placeholder .wn-placeholder { position: static; }

/* Region wrappers are per-line here: first/last classes rebuild the box. */
.wn-cm-host .cm-line.wn-code-block { margin: 0; padding: 0 .9em; border-radius: 0; }
.wn-cm-host .cm-line.wn-code-block.wn-region-first { margin-top: .5em; padding-top: .6em; border-radius: var(--wn-radius-code, 4px) var(--wn-radius-code, 4px) 0 0; }
.wn-cm-host .cm-line.wn-code-block.wn-region-last { margin-bottom: .5em; padding-bottom: .6em; border-radius: 0 0 var(--wn-radius-code, 4px) var(--wn-radius-code, 4px); }
.wn-cm-host .cm-line.wn-table { margin: 0; }
/* Table rows: per-cell inline-block marks sized by the plugin's proportional
   column widths (inline style); cells may shrink while dimmed pipes show. */
.wn-cm-host .cm-line.wn-table-row { display: flex; flex-wrap: nowrap; }
.wn-cm-host .cm-line.wn-table-row .wn-table-cell { display: inline-block; box-sizing: border-box; flex: 0 1 auto; min-width: 0; white-space: pre-wrap; }
.wn-cm-host .cm-line.wn-table-row .wn-table-cell-empty { min-height: 1.5em; }
.wn-cm-host .cm-line.wn-table-row .wn-punct { display: inline; }
/* Separator collapses unless the caret is anywhere in the table. */
.wn-cm-host .cm-line.wn-table-sep-collapsed { height: 0; overflow: hidden; }
.wn-cm-host .cm-line.wn-table-sep.wn-line-active { font-size: var(--wn-font-size-small, 14px); line-height: 1.5; border-bottom: none; color: var(--wn-color-punct, #a39b8d); }
`
