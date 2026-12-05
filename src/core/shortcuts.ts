// ─── Shortcut table — the SINGLE source for the help overlay and docs ───────
// Pure data (no DOM, no editor imports) so `plugins/defaults` stays loadable
// by the server in plain Node.

export interface ShortcutBinding {
  group: 'Lines' | 'Words' | 'Formatting' | 'Tables' | 'Document'
  keys: string
  action: string
  /** The CodeMirror key names this row documents (empty for mouse gestures);
   *  tests hold them against the editor's keymaps. */
  bindings: readonly string[]
}

export const SHORTCUT_BINDINGS: ShortcutBinding[] = [
  {
    group: 'Lines',
    keys: 'Alt+↑ / Alt+↓',
    action: 'Move selected line(s) up / down',
    bindings: ['Alt-ArrowUp', 'Alt-ArrowDown'],
  },
  {
    group: 'Lines',
    keys: 'Ctrl+Shift+D',
    action: 'Duplicate selected line(s)',
    bindings: ['Mod-Shift-d'],
  },
  {
    group: 'Lines',
    keys: 'Ctrl+Shift+K',
    action: 'Delete selected line(s)',
    bindings: ['Mod-Shift-k'],
  },
  {
    group: 'Words',
    keys: 'Ctrl+Backspace',
    action: 'Delete word to the left',
    bindings: ['Mod-Backspace'],
  },
  {
    group: 'Words',
    keys: 'Ctrl+← / Ctrl+→',
    action: 'Jump by word (Alt+←/→ also works)',
    bindings: ['Mod-ArrowLeft', 'Mod-ArrowRight', 'Alt-ArrowLeft', 'Alt-ArrowRight'],
  },
  {
    group: 'Words',
    keys: 'Ctrl+Shift+← / →',
    action: 'Extend selection by word',
    bindings: ['Mod-Shift-ArrowLeft', 'Mod-Shift-ArrowRight'],
  },
  {
    group: 'Formatting',
    keys: 'Ctrl+B',
    action: 'Bold selection (toggle)',
    bindings: ['Mod-b'],
  },
  {
    group: 'Formatting',
    keys: 'Ctrl+I',
    action: 'Italic selection (toggle)',
    bindings: ['Mod-i'],
  },
  {
    group: 'Formatting',
    keys: 'Ctrl+U',
    action: 'Underline selection (toggle)',
    bindings: ['Mod-u'],
  },
  {
    group: 'Formatting',
    keys: 'Ctrl+K',
    action: 'Link to a page or URL',
    bindings: ['Mod-k'],
  },
  {
    group: 'Tables',
    keys: 'Tab / Shift+Tab',
    action: 'Next / previous cell (Tab in the last cell adds a row)',
    bindings: ['Tab', 'Shift-Tab'],
  },
  {
    group: 'Tables',
    keys: 'Enter',
    action:
      'Same column in the next row (adds a row at the end; an empty last row leaves the table)',
    bindings: ['Enter'],
  },
  { group: 'Document', keys: 'Ctrl+Z', action: 'Undo', bindings: ['Mod-z'] },
  {
    group: 'Document',
    keys: 'Ctrl+Shift+Z / Ctrl+Y',
    action: 'Redo',
    bindings: ['Mod-Shift-z', 'Mod-y'],
  },
  { group: 'Document', keys: 'Ctrl+S', action: 'Save now', bindings: ['Mod-s'] },
  {
    group: 'Document',
    keys: 'Ctrl+Click',
    action: 'Open an external link in a new tab',
    bindings: [],
  },
  { group: 'Document', keys: 'Ctrl+A', action: 'Select the whole page', bindings: ['Mod-a'] },
  { group: 'Document', keys: 'Ctrl+/', action: 'Show / hide this help', bindings: ['Mod-/'] },
]
