// ─── Shortcut table — the SINGLE source for the help overlay and docs ───────
// Pure data (no DOM, no editor imports) so `plugins/defaults` stays loadable
// by the server in plain Node.

export interface ShortcutBinding {
  group: 'Lines' | 'Words' | 'Formatting' | 'Tables' | 'Document'
  keys: string
  action: string
}

export const SHORTCUT_BINDINGS: ShortcutBinding[] = [
  { group: 'Lines', keys: 'Alt+↑ / Alt+↓', action: 'Move selected line(s) up / down' },
  { group: 'Lines', keys: 'Ctrl+Shift+D', action: 'Duplicate selected line(s)' },
  { group: 'Lines', keys: 'Ctrl+Shift+K', action: 'Delete selected line(s)' },
  { group: 'Words', keys: 'Ctrl+Backspace', action: 'Delete word to the left' },
  { group: 'Words', keys: 'Ctrl+← / Ctrl+→', action: 'Jump by word (Alt+←/→ also works)' },
  { group: 'Words', keys: 'Ctrl+Shift+← / →', action: 'Extend selection by word' },
  { group: 'Formatting', keys: 'Ctrl+B', action: 'Bold selection (toggle)' },
  { group: 'Formatting', keys: 'Ctrl+I', action: 'Italic selection (toggle)' },
  { group: 'Formatting', keys: 'Ctrl+U', action: 'Underline selection (toggle)' },
  { group: 'Formatting', keys: 'Ctrl+K', action: 'Link to a page or URL' },
  {
    group: 'Tables',
    keys: 'Tab / Shift+Tab',
    action: 'Next / previous cell (Tab in the last cell adds a row)',
  },
  { group: 'Tables', keys: 'Enter', action: 'Same column in the next row (adds a row at the end)' },
  { group: 'Document', keys: 'Ctrl+Z', action: 'Undo' },
  { group: 'Document', keys: 'Ctrl+Shift+Z / Ctrl+Y', action: 'Redo' },
  { group: 'Document', keys: 'Ctrl+S', action: 'Save now' },
  { group: 'Document', keys: 'Ctrl+Click', action: 'Open an external link in a new tab' },
  { group: 'Document', keys: 'Ctrl+A', action: 'Select the whole page' },
  { group: 'Document', keys: 'Ctrl+/', action: 'Show / hide this help' },
]
