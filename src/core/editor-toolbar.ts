// ─── Editor toolbar — formatting buttons over the shared CM6 actions ─────────
//
// Mounted into the `wn-toolbar` row by the editor (not a UIPlugin: buttons
// need the view, which a plugin never receives). Every button runs the SAME
// action as its keyboard chord (`formatAction` in cm6/commands.ts, or the
// link controller for Link/Ctrl+K), so toggle semantics, one-undo-step,
// autosave and the inert-inside-blocks rule can never differ between the two
// entry points.
//
// Selection is CM6 state: it survives the editor losing focus, so a button
// acts on it whatever the browser did to the DOM selection meanwhile (no
// pointer-press snapshot). `mousedown` is still cancelled so a click keeps
// focus (and the soft keyboard) in the editor; activation refocuses the view
// before running the action.
//
// State is derived from the markdown SOURCE (`activeFormats`), recomputed
// when the editor reports a selection/document change (rAF-coalesced;
// skipped while hidden or when nothing it reads changed) and right away after
// a page swap. Buttons disable while the selection sits in a block region.

import type { Text } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import type { TokenDef } from './types'
import { activeFormats, type ActiveFormats } from './editor-format'
import { blockLineSet, selectionInBlock, type BlocksOf, type FormatAction } from './cm6/commands'

export interface EditorToolbarDeps {
  /** The `.wn-toolbar` row. */
  host: HTMLElement
  view: EditorView
  defs: readonly TokenDef[]
  blocksOf: BlocksOf
  format(action: FormatAction): boolean
  /** Open the link field (the Link button; same as Ctrl+K). */
  openLink(): boolean
  /** Upload + insert picked image files (the Image button). Omitted when the
   *  editor has no image uploader: the button is then not rendered at all. */
  insertImages?(files: readonly File[]): Promise<void>
}

export interface EditorToolbar {
  /** Recompute enabled/pressed state now (after a page swap). */
  refresh(): void
  /** Recompute on the next frame (selection/document changes). */
  schedule(): void
  /** Hide the buttons while the link field occupies the row. */
  setHidden(hidden: boolean): void
  destroy(): void
}

interface ButtonSpec {
  action: FormatAction | 'link' | 'image'
  label: string
  name: string
  chord?: string
  /** The ActiveFormats key that presses the button; absent: not a toggle. */
  pressed?: keyof ActiveFormats
}

const BUTTONS: ButtonSpec[] = [
  { action: 'bold', label: 'B', name: 'Bold', chord: 'Ctrl+B', pressed: 'bold' },
  { action: 'italic', label: 'I', name: 'Italic', chord: 'Ctrl+I', pressed: 'italic' },
  { action: 'underline', label: 'U', name: 'Underline', chord: 'Ctrl+U', pressed: 'underline' },
  { action: 'list', label: '\u2022', name: 'Bullet list', pressed: 'list' },
  { action: 'link', label: 'Link', name: 'Link', chord: 'Ctrl+K', pressed: 'link' },
  { action: 'table', label: 'Table', name: 'Insert table' },
]

/** Opens the file picker; not a toggle, so it never carries a pressed state. */
const IMAGE_BUTTON: ButtonSpec = { action: 'image', label: 'Image', name: 'Insert image' }

/** What a refresh reads; an identical read cannot change the buttons. */
interface Seen {
  doc: Text
  from: number
  to: number
}

export function createEditorToolbar(deps: EditorToolbarDeps): EditorToolbar {
  const { view } = deps
  const group = document.createElement('div')
  group.className = 'wn-toolbar-group'
  group.setAttribute('role', 'toolbar')
  group.setAttribute('aria-label', 'Formatting')

  const buttons = new Map<ButtonSpec, HTMLButtonElement>()
  for (const spec of deps.insertImages ? [...BUTTONS, IMAGE_BUTTON] : BUTTONS) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = `wn-toolbar-btn wn-toolbar-btn--${spec.action}`
    button.dataset.action = spec.action
    button.textContent = spec.label
    button.title = spec.chord ? `${spec.name} (${spec.chord})` : spec.name
    button.setAttribute('aria-label', spec.name)
    if (spec.pressed) button.setAttribute('aria-pressed', 'false')
    buttons.set(spec, button)
    group.appendChild(button)
  }

  // The picker lives inside the group (hidden with it while the link field is
  // open). `value` is cleared after every pick so choosing the same file
  // again still fires `change`.
  let fileInput: HTMLInputElement | null = null
  if (deps.insertImages) {
    const insertImages = deps.insertImages
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = 'image/*'
    input.multiple = true
    input.hidden = true
    input.tabIndex = -1
    input.className = 'wn-toolbar-file'
    input.addEventListener('change', () => {
      const files = Array.from(input.files ?? [])
      input.value = ''
      if (files.length > 0) void insertImages(files)
    })
    group.appendChild(input)
    fileInput = input
  }
  // First in the row: UI plugins that mount into the slot follow it.
  deps.host.prepend(group)

  // Focus (and with it the soft keyboard) stays in the editor.
  group.addEventListener('mousedown', (e) => {
    if (e.target instanceof Element && e.target.closest('button')) e.preventDefault()
  })

  group.addEventListener('click', (e) => {
    const button = e.target instanceof Element ? e.target.closest('button') : null
    const action = button?.dataset.action as ButtonSpec['action'] | undefined
    if (!button || button.disabled || !action) return
    if (!view.hasFocus) view.focus()
    if (action === 'link') deps.openLink()
    else if (action === 'image') fileInput?.click()
    else deps.format(action)
    refresh()
  })

  let seen: Seen | null = null

  function refresh(): void {
    const { state } = view
    const { from, to } = state.selection.main
    if (seen && seen.doc === state.doc && seen.from === from && seen.to === to) return
    seen = { doc: state.doc, from, to }

    const blocks = deps.blocksOf(state)
    const usable = !selectionInBlock(state, blocks)
    const active: ActiveFormats | null = usable
      ? activeFormats(state.doc.toString(), from, to, deps.defs, blockLineSet(blocks))
      : null
    for (const [spec, button] of buttons) {
      button.disabled = !usable
      if (spec.pressed) {
        button.setAttribute('aria-pressed', active?.[spec.pressed] ? 'true' : 'false')
      }
    }
  }

  let frame = 0
  const schedule = (): void => {
    if (frame || group.hidden) return
    frame = requestAnimationFrame(() => {
      frame = 0
      refresh()
    })
  }

  refresh()

  return {
    refresh,
    schedule,
    setHidden(hidden) {
      group.hidden = hidden
      seen = null // whatever happened while hidden is unseen
      if (!hidden) refresh()
    },
    destroy() {
      if (frame) cancelAnimationFrame(frame)
      group.remove()
    },
  }
}
