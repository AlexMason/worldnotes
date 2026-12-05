// ─── CM6 commands — worldnotes keymap and the TextEdit adapter ───────────────
// Pure string operations (editor-format, plugin TextCommands, …) produce a
// `TextEdit`; `applyTextEdit` dispatches it as one minimal CM6 change so
// history, selection mapping and decorations stay stable (Decision 9).
// Line/word ops are CM6 built-ins (Decision 7).

import type { EditorState } from '@codemirror/state'
import type { Command, EditorView, KeyBinding } from '@codemirror/view'
import {
  copyLineDown,
  cursorGroupLeft,
  cursorGroupRight,
  defaultKeymap,
  deleteGroupBackward,
  deleteLine,
  historyKeymap,
  moveLineDown,
  moveLineUp,
  redo,
  selectGroupLeft,
  selectGroupRight,
  undo,
} from '@codemirror/commands'
import type { BlockRegion, ContentPlugin, TextCommand, TextEdit } from '../types'
import { editFromText } from '../text-edit'
import { toggleWrap } from '../editor-format'

/** Dispatch a pure-string edit as a single minimal change. */
export function applyTextEdit(view: EditorView, edit: TextEdit, userEvent = 'input'): void {
  view.dispatch({
    changes: { from: edit.from, to: edit.to, insert: edit.insert },
    selection: edit.selection,
    userEvent,
    scrollIntoView: true,
  })
}

/** Block regions of the current document (callers pass the cached walker result). */
export type BlocksOf = (state: EditorState) => BlockRegion[]

/** True when the main selection starts or ends inside a block region (fence, table). */
export function selectionInBlock(state: EditorState, blocks: BlockRegion[]): boolean {
  const { from, to } = state.selection.main
  const first = state.doc.lineAt(from).number - 1
  const last = state.doc.lineAt(to).number - 1
  return blocks.some(
    (b) => (first >= b.startLine && first <= b.endLine) || (last >= b.startLine && last <= b.endLine),
  )
}

/**
 * Wrap/unwrap the selection with `open`/`close` (bold, italic, underline).
 * Inside a fence or table the chord is consumed and does nothing.
 */
export function formatCommand(blocksOf: BlocksOf, open: string, close: string = open): Command {
  return (view) => {
    const { state } = view
    if (selectionInBlock(state, blocksOf(state))) return true
    const text = state.doc.toString()
    const { from, to } = state.selection.main
    const r = toggleWrap(text, from, to, open, close)
    if (r.text === text) return true
    applyTextEdit(view, editFromText(text, r.text, { anchor: r.start, head: r.end }), 'input.format')
    return true
  }
}

/** Adapt a pure plugin `TextCommand`; null falls through to the next binding. */
export function textCommand(run: TextCommand, plugins: ContentPlugin[]): Command {
  return (view) => {
    const { state } = view
    const { anchor, head } = state.selection.main
    const edit = run(state.doc.toString(), { anchor, head }, { plugins })
    if (!edit) return false
    applyTextEdit(view, edit)
    return true
  }
}

/** Plugin keymaps in registration order (same key: first non-null wins). */
export function pluginKeyBindings(plugins: ContentPlugin[]): KeyBinding[] {
  return plugins.flatMap((p) =>
    (p.keymap ?? []).map((b) => ({ key: b.key, run: textCommand(b.run, plugins) })),
  )
}

export interface WorldnotesKeymapOptions {
  blocksOf: BlocksOf
  /** Mod-k: open the link field. */
  onLinkField(view: EditorView): void
  /** Mod-s: save now. */
  onSave(view: EditorView): void
}

/** Keys worldnotes owns; CM6 defaults bound to them must never run. */
const OWNED_KEYS: Record<string, true> = { 'Mod-i': true, 'Mod-u': true, 'Mod-/': true }

/** `defaultKeymap` + `historyKeymap` minus the bindings worldnotes overrides
 *  (selectParentSyntax, undoSelection, toggleComment). */
export const baseKeymap: readonly KeyBinding[] = [...defaultKeymap, ...historyKeymap].filter(
  (b) => !b.key || !OWNED_KEYS[b.key],
)

/** The worldnotes binding set (Decision 7); install at `Prec.high`. */
export function worldnotesKeymap(opts: WorldnotesKeymapOptions): KeyBinding[] {
  const run =
    (fn: (view: EditorView) => void): Command =>
    (view) => {
      fn(view)
      return true
    }
  return [
    { key: 'Mod-b', run: formatCommand(opts.blocksOf, '**'), preventDefault: true },
    { key: 'Mod-i', run: formatCommand(opts.blocksOf, '*'), preventDefault: true },
    { key: 'Mod-u', run: formatCommand(opts.blocksOf, '<u>', '</u>'), preventDefault: true },
    { key: 'Mod-k', run: run(opts.onLinkField), preventDefault: true },
    { key: 'Mod-s', run: run(opts.onSave), preventDefault: true },
    { key: 'Mod-Shift-d', run: copyLineDown, preventDefault: true },
    { key: 'Alt-ArrowUp', run: moveLineUp, preventDefault: true },
    { key: 'Alt-ArrowDown', run: moveLineDown, preventDefault: true },
    { key: 'Mod-Shift-k', run: deleteLine, preventDefault: true },
    { key: 'Mod-Backspace', run: deleteGroupBackward, preventDefault: true },
    { key: 'Mod-ArrowLeft', run: cursorGroupLeft, preventDefault: true },
    { key: 'Mod-ArrowRight', run: cursorGroupRight, preventDefault: true },
    { key: 'Alt-ArrowLeft', run: cursorGroupLeft, preventDefault: true },
    { key: 'Alt-ArrowRight', run: cursorGroupRight, preventDefault: true },
    { key: 'Mod-Shift-ArrowLeft', run: selectGroupLeft, preventDefault: true },
    { key: 'Mod-Shift-ArrowRight', run: selectGroupRight, preventDefault: true },
    { key: 'Mod-z', run: undo, preventDefault: true },
    { key: 'Mod-Shift-z', run: redo, preventDefault: true },
    { key: 'Mod-y', run: redo, preventDefault: true },
    // Mod-/ belongs to the shortcuts-help overlay (capture listener); the
    // editor declines it, and toggleComment is filtered out of baseKeymap.
    { key: 'Mod-/', run: () => false },
  ]
}
