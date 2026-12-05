// ─── Link controller — selection capture + edit around the link field ────────
// The Link button and Ctrl+K both call open(). It captures the page, the
// document and the selection from CM6 state, opens the field in the toolbar
// row, and on a valid answer applies the link as one minimal change (one
// undo step; autosave follows the document change).
//
// The captured document is the contract: if the page or its text changed
// while the field was open (a navigation, autosave `setContent`, a move), the
// field closes and the pending link is dropped — never applied at stale
// offsets. The editor calls check() after every document change and page
// swap; apply re-checks.

import type { Text } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import type { PageSuggestion, TokenDef } from './types'
import { editFromText } from './text-edit'
import { applyLink, findLinkAt } from './link-input'
import { openLinkField, type LinkField } from './link-field'
import { applyTextEdit, selectionInBlock, type BlocksOf } from './cm6/commands'

/** A selection longer than this is not offered as a link target (it is prose, not a name). */
const MAX_PREFILL = 200

export interface LinkControllerDeps {
  /** The `.wn-toolbar` row the field mounts into. */
  host: HTMLElement
  view: EditorView
  defs: readonly TokenDef[]
  blocksOf: BlocksOf
  /** The page the view shows. */
  currentPage(): string
  getLinkBase(): string | null
  suggest?(query: string, limit: number): Promise<PageSuggestion[]>
  /** The field opened/closed — the toolbar hides its buttons while it is open. */
  onOpenChange(open: boolean): void
  /** A pending link was dropped because the page changed under the field. */
  onDropped(): void
}

export interface LinkController {
  /**
   * Open the link field for the current selection. Always consumed (true);
   * inside a block region it opens nothing.
   */
  open(): boolean
  /** Drop the open field when its page or text changed (after document changes and page swaps). */
  check(): void
  /** Close without applying (editor teardown). */
  destroy(): void
}

/** What open() captured: the edit is only valid against exactly this. */
interface Capture {
  page: string
  doc: Text
  text: string
  anchor: number
  head: number
}

export function createLinkController(deps: LinkControllerDeps): LinkController {
  const { view } = deps
  let field: LinkField | null = null
  let captured: Capture | null = null

  function teardown(): void {
    field = null
    captured = null
    deps.onOpenChange(false)
  }

  const isStale = (c: Capture): boolean =>
    deps.currentPage() !== c.page || !(view.state.doc === c.doc || view.state.doc.eq(c.doc))

  function drop(): void {
    field?.destroy()
    teardown()
    deps.onDropped()
  }

  function open(): boolean {
    if (field) {
      field.focus()
      return true
    }
    const { state } = view
    if (selectionInBlock(state, deps.blocksOf(state))) return true
    const { anchor, head, from, to } = state.selection.main
    const text = state.doc.toString()
    const c: Capture = { page: deps.currentPage(), doc: state.doc, text, anchor, head }
    const existing = findLinkAt(text, from, to, deps.defs)

    // Prefill: an existing link's target, else the selected text — so "just
    // press Link" links the selection to the page it names (or a URL it is),
    // and typing replaces it (the field selects its content on open).
    const picked = text.slice(from, to).trim()
    const prefill =
      existing?.target ?? (picked.includes('\n') || picked.length > MAX_PREFILL ? '' : picked)

    captured = c
    deps.onOpenChange(true)
    field = openLinkField(deps.host, {
      initial: prefill,
      linkBase: deps.getLinkBase(),
      suggest: deps.suggest,
      apply(input) {
        if (isStale(c)) {
          drop()
          return null
        }
        const result = applyLink(c.text, from, to, input, deps.defs)
        if ('error' in result) return result.error
        // Our own change is not a stale page: stop watching before dispatching.
        captured = null
        const edit = editFromText(c.text, result.text, { anchor: result.start, head: result.end })
        applyTextEdit(view, edit, 'input.link')
        return null
      },
      close(reason) {
        // A drop already tore down (and removed the field).
        if (!field) return
        teardown()
        if (reason === 'blur') return
        // Back to the document; a cancel restores the captured selection.
        if (reason === 'cancel') view.dispatch({ selection: { anchor: c.anchor, head: c.head } })
        view.focus()
      },
    })
    return true
  }

  return {
    open,
    check() {
      if (captured && isStale(captured)) drop()
    },
    destroy() {
      if (!field) return
      field.destroy()
      teardown()
    },
  }
}
