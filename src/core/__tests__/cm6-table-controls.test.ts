// @vitest-environment happy-dom

// Table +/− controls on a real EditorView: visibility, placement, labels,
// disabled states and the edits the buttons dispatch.

import { describe, it, expect, afterEach } from 'vitest'
import { EditorState } from '@codemirror/state'
import type { Extension } from '@codemirror/state'
import { history, undo } from '@codemirror/commands'
import { Decoration, EditorView } from '@codemirror/view'
import { tableControls } from '../cm6/table-controls'
import { defaultPlugins } from '../plugins/defaults'

let view: EditorView | null = null

function unmount(): void {
  view?.dom.parentElement?.remove()
  view?.destroy()
  view = null
}

afterEach(unmount)

/** Mount `doc`; '^' marks the caret. */
function mount(doc: string, extra: Extension[] = []): EditorView {
  unmount()
  const caret = doc.indexOf('^')
  const parent = document.createElement('div')
  document.body.appendChild(parent)
  view = new EditorView({
    state: EditorState.create({
      doc: doc.replace('^', ''),
      selection: { anchor: Math.max(0, caret) },
      extensions: [tableControls(defaultPlugins), ...extra],
    }),
    parent,
  })
  return view
}

function controls(selector = '.wn-table-ctl'): HTMLButtonElement[] {
  return Array.from(view!.dom.querySelectorAll<HTMLButtonElement>(selector))
}

function labels(): string[] {
  return controls()
    .map((b) => b.getAttribute('aria-label')!)
    .sort()
}

function button(label: string): HTMLButtonElement {
  const b = controls().find((el) => el.getAttribute('aria-label') === label)
  if (!b) throw new Error(`no control "${label}" in [${labels().join(', ')}]`)
  return b
}

/** Document with '^' at the main selection head. */
function docWithCaret(): string {
  const text = view!.state.doc.toString()
  const head = view!.state.selection.main.head
  return text.slice(0, head) + '^' + text.slice(head)
}

/** The .cm-line element showing source line `n` (0-based). */
function lineEl(n: number): HTMLElement {
  return view!.dom.querySelectorAll<HTMLElement>('.cm-line')[n]!
}

const TABLE = '| a | b |\n| --- | --- |\n| c | d |\n| e | f |'

describe('table controls visibility', () => {
  it('renders nothing while the caret is outside a table', () => {
    mount('intro^ | not a table\n\n' + TABLE)
    expect(controls()).toHaveLength(0)
    expect(view!.dom.querySelector('.wn-table-has-controls')).toBeNull()
  })

  it('renders nothing for pipe lines inside a code fence', () => {
    mount('```\n| a^ | b |\n| - | - |\n```')
    expect(controls()).toHaveLength(0)
  })

  it('shows every boundary control plus the caret row/column deletes', () => {
    mount('text\n' + TABLE.replace('| c', '| c^'))
    expect(labels()).toEqual(
      [
        'Insert row below row 1',
        'Insert row below row 2',
        'Insert row below row 3',
        'Delete row 2',
        'Insert column before column 1',
        'Insert column after column 1',
        'Insert column after column 2',
        'Delete column 1',
      ].sort(),
    )
    for (const b of controls()) {
      expect(b.type).toBe('button')
      expect(b.closest('.cm-line')!.classList.contains('wn-table-has-controls')).toBe(true)
    }
    expect(controls('.wn-table-ctl-row-add').every((b) => b.textContent === '+')).toBe(true)
    expect(button('Delete row 2').textContent).toBe('−')
    // Every table line is a positioning context; the line above is not.
    expect(lineEl(0).classList.contains('wn-table-has-controls')).toBe(false)
    for (let n = 1; n <= 4; n++)
      expect(lineEl(n).classList.contains('wn-table-has-controls')).toBe(true)
  })

  it('places row controls on row lines and column controls on the header line', () => {
    mount(TABLE.replace('| e', '| e^'))
    expect(lineEl(2).contains(button('Insert row below row 1'))).toBe(true)
    expect(lineEl(3).contains(button('Insert row below row 2'))).toBe(true)
    const append = button('Insert row below row 3')
    expect(lineEl(3).contains(append)).toBe(true)
    expect(append.classList.contains('wn-table-ctl-after')).toBe(true)
    expect(lineEl(3).contains(button('Delete row 3'))).toBe(true)
    for (const b of controls('.wn-table-ctl-col-add, .wn-table-ctl-col-del')) {
      expect(lineEl(0).contains(b)).toBe(true)
    }
  })

  it('puts column controls inside the header cell marks', () => {
    // Stand-in for live preview's cell marks over " a " and " b ".
    const cells = EditorView.decorations.of(
      Decoration.set([
        Decoration.mark({ class: 'wn-table-cell' }).range(1, 4),
        Decoration.mark({ class: 'wn-table-cell' }).range(5, 8),
      ]),
    )
    mount(TABLE.replace('| d', '| d^'), [cells])
    const cellOf = (label: string): Element | null => button(label).closest('.wn-table-cell')
    const [first, second] = Array.from(lineEl(0).querySelectorAll('.wn-table-cell'))
    expect(cellOf('Insert column before column 1')).toBe(first)
    expect(cellOf('Insert column after column 1')).toBe(second)
    const last = button('Insert column after column 2')
    expect(last.closest('.wn-table-cell')).toBe(second)
    expect(last.classList.contains('wn-table-ctl-end')).toBe(true)
    expect(cellOf('Delete column 2')).toBe(second)
  })

  it('follows the caret between rows and columns', () => {
    mount(TABLE.replace('| c', '| c^'))
    expect(labels()).toContain('Delete row 2')
    expect(labels()).toContain('Delete column 1')
    view!.dispatch({ selection: { anchor: view!.state.doc.toString().indexOf('f') } })
    expect(labels()).toContain('Delete row 3')
    expect(labels()).toContain('Delete column 2')
    expect(labels()).not.toContain('Delete row 2')
    expect(lineEl(3).contains(button('Delete row 3'))).toBe(true)
    view!.dispatch({ selection: { anchor: 0 } })
    view!.dispatch({ selection: { anchor: view!.state.doc.length } })
    expect(labels()).toContain('Delete row 3')
    view!.dispatch({ changes: { from: 0, insert: 'x\n\n' }, selection: { anchor: 0 } })
    expect(controls()).toHaveLength(0)
  })
})

describe('disabled states', () => {
  it('disables deleting the header row but not a body row', () => {
    mount(TABLE.replace('| a', '| a^'))
    const del = button('Delete row 1')
    expect(del.getAttribute('aria-disabled')).toBe('true')
    del.click()
    expect(view!.state.doc.toString()).toBe(TABLE)
    expect(button('Insert row below row 1').hasAttribute('aria-disabled')).toBe(false)
  })

  it('disables deleting the last column', () => {
    mount('| a^ |\n| --- |\n| c |')
    const del = button('Delete column 1')
    expect(del.getAttribute('aria-disabled')).toBe('true')
    del.click()
    expect(view!.state.doc.toString()).toBe('| a |\n| --- |\n| c |')
    mount('| a^ | b |\n| --- | --- |')
    expect(button('Delete column 1').hasAttribute('aria-disabled')).toBe(false)
  })
})

describe('clicking controls', () => {
  it('row + inserts a blank body row at that boundary, caret inside', () => {
    mount(TABLE.replace('| e', '| e^'))
    button('Insert row below row 1').click()
    expect(docWithCaret()).toBe('| a | b |\n| --- | --- |\n| ^ |  |\n| c | d |\n| e | f |')
    expect(labels()).toContain('Delete row 2')
  })

  it('row + after the last row appends', () => {
    mount(TABLE.replace('| a', '| a^'))
    button('Insert row below row 3').click()
    expect(docWithCaret()).toBe(TABLE + '\n| ^ |  |')
  })

  it('row − deletes the caret row', () => {
    mount(TABLE.replace('| c', '| c^'))
    button('Delete row 2').click()
    expect(docWithCaret()).toBe('| a | b |\n| --- | --- |\n| ^e | f |')
  })

  it('column + inserts a column at that boundary', () => {
    mount(TABLE.replace('| c', '| c^'))
    button('Insert column after column 1').click()
    expect(docWithCaret()).toBe('| a |  | b |\n| --- | --- | --- |\n| c | ^ | d |\n| e |  | f |')
    expect(labels()).toContain('Insert column after column 3')
  })

  it('column − deletes the caret column', () => {
    mount(TABLE.replace('| d', '| d^'))
    button('Delete column 2').click()
    expect(docWithCaret()).toBe('| a |\n| --- |\n| ^c |\n| e |')
  })

  it('one undo restores the document after a control edit', () => {
    mount(TABLE.replace('| c', '| c^'), [history()])
    button('Insert column after column 1').click()
    expect(view!.state.doc.toString()).not.toBe(TABLE)
    // happy-dom fires `selectionchange` synchronously while a focused view
    // writes its DOM selection (browsers queue it); undo unfocused.
    view!.contentDOM.blur()
    expect(undo(view!)).toBe(true)
    expect(view!.state.doc.toString()).toBe(TABLE)
  })

  it('mousedown keeps focus in the editor', () => {
    mount(TABLE.replace('| c', '| c^'))
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    button('Delete row 2').dispatchEvent(down)
    expect(down.defaultPrevented).toBe(true)
  })
})
