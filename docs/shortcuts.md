# Keyboard Shortcuts

The inline editor (authenticated edit surface, CodeMirror 6) supports VS
Code-style editing shortcuts. The authoritative list lives in
`SHORTCUT_BINDINGS` (`src/core/shortcuts.ts`) — the in-editor help overlay
renders from it, and this page mirrors it. Ctrl means **Ctrl or Cmd**
throughout; Alt means **Alt/Option**.

## Reference

### Lines

| Keys              | Action                                                                                                                         |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `Alt+↑` / `Alt+↓` | Move the caret line — or every line the selection touches — up/down. The selection follows the block; no-ops at document edges |
| `Ctrl+Shift+D`    | Duplicate the selected line(s) below                                                                                           |
| `Ctrl+Shift+K`    | Delete the selected line(s)                                                                                                    |

### Words

| Keys                                 | Action                                                                                                                                                                 |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Ctrl+Backspace`                     | Delete the word to the left (a run of word characters, whitespace or punctuation); at a line start it joins with the previous line; a live selection is simply deleted |
| `Ctrl+←` / `Ctrl+→` (also `Alt+←/→`) | Jump the caret by word, crossing line breaks                                                                                                                           |
| `Ctrl+Shift+←` / `Ctrl+Shift+→`      | Extend/shrink the selection by word                                                                                                                                    |

### Formatting

| Keys     | Action                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Ctrl+B` | Toggle `**bold**` around the selection. Collapsed caret: inserts `****` with the caret between. Press again to unwrap                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `Ctrl+I` | Same for `*italic*`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `Ctrl+U` | Same for `<u>underline</u>` (the exact `<u>…</u>` pair is grammar; other HTML stays literal text). Also stops the browser's view-source chord                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `Ctrl+K` | Open the link field in the toolbar row (same as the toolbar **Link** button). With text selected the field starts **filled with that text, fully selected**: type to replace it, or just press **Link** to link the selection to the page it names (a selection that is a URL becomes a URL link). Type a page name or a URL: URLs (a scheme, `www.`, or a dotted host like `example.com`) become `[selection](url)`, anything else a wiki link `[[page\|selection]]`; matching page names are suggested as you type (↑/↓ + Enter). Inside an existing link it edits that link's target (prefilled) and keeps its text. `Escape` or the ✕ button cancels, as does clicking away with a mouse; invalid input (`javascript:` URLs, unfoldable page names, a multi-line selection) shows an inline error and writes nothing. **On touch devices** confirm with the on-screen **Link** button or the keyboard's Go/Enter key; dismissing the keyboard leaves the field open until ✕ |

Formatting chords are inert **inside fenced code and tables** (the key
event is consumed, nothing changes) so markdown markers can never splice
into real code. The toolbar buttons (including **Table**, which inserts a
3-column table) run the same actions.

### Tables

| Keys                | Action                                                                                                                                  |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `Tab` / `Shift+Tab` | Next / previous cell; `Tab` in the last cell adds a row                                                                                 |
| `Enter`             | Same column in the next row; at the last row it adds a row, or, when that row is empty, turns it into an empty line that ends the table |

These apply only while the caret is in a table. While it is, +/− buttons
appear: "+" on each row boundary (left edge of the table) and on each
column boundary (top edge of the header) inserts there, "−" removes the
caret's row or column. The header row and the last column cannot be removed.

### Document

| Keys                                | Action                                                                                                                                                                                                                                                                        |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Ctrl+Z`                            | Undo                                                                                                                                                                                                                                                                          |
| `Ctrl+Shift+Z` / `Ctrl+Y`           | Redo                                                                                                                                                                                                                                                                          |
| `Ctrl+S`                            | Save immediately (flushes the debounced autosave; no browser save dialog)                                                                                                                                                                                                     |
| `Ctrl+Click` (`Cmd+Click` on macOS) | Open an external link (`https:`, `mailto:` …) in a new tab; unsafe schemes never open. On the line being edited it also follows an internal link; elsewhere a plain click on an internal/wiki link navigates in-app, while a plain click on an external link places the caret |
| `Ctrl+A`                            | Select the whole page — the document only, never the surrounding page chrome                                                                                                                                                                                                  |
| `Ctrl+/`                            | Show / hide the in-editor shortcuts overlay (`Escape` also closes)                                                                                                                                                                                                            |

## Behavior notes

- **Copy / cut / paste:** the editor's text IS the markdown, so `Ctrl+C` /
  `Ctrl+X` put the exact source on the clipboard (wiki-link targets, `- `
  bullets, table pipes, image URLs — not the rendered text). With nothing
  selected they take the whole caret line (CodeMirror's linewise copy/cut).
  Pasting an image uploads it and inserts `![name](url)`.
- **Undo:** typing is grouped into undo steps by pauses (CodeMirror's
  time-based grouping); every shortcut, toolbar action and table control
  that changes text records exactly ONE undo step (`Ctrl+Z` reverts the
  whole line move / wrap in one press). Pure motion shortcuts never touch
  the document or the undo stack. Each page keeps its own undo history
  while you navigate between pages.
- **Autosave:** text-changing shortcuts schedule the same debounced save as
  typing — nothing waits for the next keystroke.
- **Lists:** `Enter` continues a list item (an empty item ends the list),
  `Tab` / `Shift+Tab` indent / outdent it.
- **Plain `Tab`** (outside lists and tables, including inside code fences)
  inserts two spaces; it never moves focus out of the editor.
- **Ctrl+S requires focus in the editor** (the keymap listens on the edit
  surface).

## Browser & platform caveats

Verified against browser behavior documentation and public web-app
precedent (not instrumented live — the hard list below is stable):

| Chord                                     | Status                                                                                                                                                                                                                                                                                                                             |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Ctrl+S`                                  | Preventable in all major browsers ✓                                                                                                                                                                                                                                                                                                |
| `Ctrl+B` / `Ctrl+K` / `Ctrl+I` / `Ctrl+U` | Reach pages and `preventDefault` wins (Google Docs bold and underline, GitHub command palette, MDN search all rely on this in Firefox AND Chrome). `Ctrl+U` is also the browsers' view-source chord: the editor consumes it. Chrome additionally toggles the bookmark bar with `Ctrl+B` only when focus is NOT in editable content |
| `Ctrl+/`                                  | Not browser-reserved ✓                                                                                                                                                                                                                                                                                                             |
| `Alt+↑/↓`                                 | Not browser-reserved in Firefox/Chrome ✓                                                                                                                                                                                                                                                                                           |
| `Alt+←/→`                                 | Firefox/Chrome use Alt+←/→ for back/forward navigation; while focus is in the editor the page receives the event and `preventDefault` wins, so the alias only shadows navigation there. `Ctrl+←/→` stays the primary binding                                                                                                       |
| `Ctrl+Shift+K`                            | ⚠️ Firefox registers the Web Console (DevTools) toggle on this chord; depending on DevTools state the page may not see the event, or the console opens alongside the line delete. Chrome/Edge do not reserve it. If it misbehaves in Firefox, unbind it via `devtools.*` keybinding prefs in `about:config`                        |
| `Ctrl+←/→` on macOS                       | ⚠️ macOS Mission Control may swallow these; use the `Alt+←/→` alias (Option+arrows)                                                                                                                                                                                                                                                |
| Linux                                     | Some window managers grab `Ctrl+Alt+←/→` (workspace switching); plain `Alt+←/→` is usually free                                                                                                                                                                                                                                    |
