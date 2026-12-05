// ─── Table controls — +/− row/column buttons while the caret is in a table ──
// A ViewPlugin (no StateField): while the main selection head sits in a table
// region it emits zero-width button widgets — row "+" on every row boundary
// (left gutter), column "+" on every column boundary (above the header), and
// "−" for the caret's row and column. Clicks run the pure, indexed
// `table-ops` commands and apply their `TextEdit` as ONE transaction, so the
// document stays the exact markdown source and undo sees one step.

import type { Extension, Range } from '@codemirror/state'
import { Decoration, ViewPlugin, WidgetType } from '@codemirror/view'
import type { DecorationSet, EditorView, ViewUpdate } from '@codemirror/view'
import type { ContentPlugin, TextEdit, TextSelection } from '../types'
import { deleteColumn, deleteRow, insertColumn, insertRow, tableAt } from '../plugins/table-ops'
import type { Table } from '../plugins/table-ops'
import { applyTextEdit } from './commands'

type ControlKind = 'row-add' | 'row-del' | 'col-add' | 'col-del'

type IndexedOp = (
  text: string,
  sel: TextSelection,
  ctx: { plugins: ContentPlugin[] },
  index: number,
) => TextEdit | null

const OPS: Record<ControlKind, IndexedOp> = {
  'row-add': insertRow,
  'row-del': deleteRow,
  'col-add': insertColumn,
  'col-del': deleteColumn,
}

interface Control {
  kind: ControlKind
  /** Table row (0 header, 1 separator, 2… body) or column index for the op. */
  index: number
  label: string
  disabled: boolean
  /** Placement modifier class ('' for the kind's default placement). */
  place: string
}

/** Run a control's op against the current state; a refused op does nothing. */
function runControl(
  view: EditorView,
  kind: ControlKind,
  index: number,
  plugins: ContentPlugin[],
): void {
  const { anchor, head } = view.state.selection.main
  const edit = OPS[kind](view.state.doc.toString(), { anchor, head }, { plugins }, index)
  if (!edit) return
  applyTextEdit(view, edit, 'input.table')
  view.focus()
}

class ControlWidget extends WidgetType {
  constructor(
    readonly control: Control,
    readonly plugins: ContentPlugin[],
  ) {
    super()
  }

  eq(other: ControlWidget): boolean {
    const a = this.control
    const b = other.control
    return (
      a.kind === b.kind &&
      a.index === b.index &&
      a.label === b.label &&
      a.disabled === b.disabled &&
      a.place === b.place &&
      this.plugins === other.plugins
    )
  }

  toDOM(view: EditorView): HTMLElement {
    const { kind, index, label, disabled, place } = this.control
    const button = document.createElement('button')
    button.type = 'button'
    button.className = `wn-table-ctl wn-table-ctl-${kind}${place ? ' ' + place : ''}`
    button.textContent = kind.endsWith('add') ? '+' : '−'
    button.setAttribute('aria-label', label)
    // aria-disabled (not `disabled`): a disabled button swallows mousedown,
    // so focus would leave the editor.
    if (disabled) button.setAttribute('aria-disabled', 'true')
    button.addEventListener('mousedown', (e) => e.preventDefault())
    button.addEventListener('click', (e) => {
      e.preventDefault()
      if (!disabled) runControl(view, kind, index, this.plugins)
    })
    return button
  }

  /** The editor ignores every event inside the button; the button handles them. */
  ignoreEvent(): boolean {
    return true
  }
}

/** Human row number: header is row 1, body row k (table row index k) is row k. */
const rowNumber = (k: number): number => (k <= 1 ? 1 : k)

const hasControlsLine = Decoration.line({ class: 'wn-table-has-controls' })

function widget(
  c: Control,
  plugins: ContentPlugin[],
  pos: number,
  side: number,
): Range<Decoration> {
  return Decoration.widget({ widget: new ControlWidget(c, plugins), side }).range(pos)
}

/** True when the control's op would be refused for the current state. */
type Refused = (kind: ControlKind, index: number) => boolean

/**
 * Row "+" on every row boundary (the top edge of body row k inserts there;
 * the last one sits on the bottom edge of the last row and appends) and "−"
 * for the caret's row. `lineFrom[k]` is table row k's line start.
 */
function rowControls(
  t: Table,
  lineFrom: number[],
  refused: Refused,
  plugins: ContentPlugin[],
): Range<Decoration>[] {
  const out: Range<Decoration>[] = []
  const rowCount = t.rows.length
  for (let k = 2; k <= rowCount; k++) {
    const after = k === rowCount
    const control: Control = {
      kind: 'row-add',
      index: k,
      label: `Insert row below row ${rowNumber(k - 1)}`,
      disabled: false,
      place: after ? 'wn-table-ctl-after' : '',
    }
    out.push(widget(control, plugins, lineFrom[after ? rowCount - 1 : k]!, -2))
  }
  const del: Control = {
    kind: 'row-del',
    index: t.row,
    label: `Delete row ${rowNumber(t.row)}`,
    disabled: refused('row-del', t.row),
    place: '',
  }
  out.push(widget(del, plugins, lineFrom[t.row]!, -1))
  return out
}

/**
 * Column "+" on every column boundary and "−" for the caret's column, on
 * the header line starting at `headerFrom`. They live strictly INSIDE a
 * header cell (a widget at a mark's edge renders outside it), so CSS can
 * position them against the cell box.
 */
function columnControls(
  t: Table,
  headerFrom: number,
  refused: Refused,
  plugins: ContentPlugin[],
): Range<Decoration>[] {
  const { cells, offsets } = t.rows[0]!
  const inside = (c: number): number | null =>
    c < cells.length && cells[c]!.length >= 2 ? headerFrom + offsets[c]! + 1 : null
  const out: Range<Decoration>[] = []
  for (let k = 0; k <= cells.length; k++) {
    const own = inside(k)
    const prev = k > 0 ? inside(k - 1) : null
    const edge = k < cells.length ? offsets[k]! : offsets[k - 1]! + cells[k - 1]!.length
    const control: Control = {
      kind: 'col-add',
      index: k,
      label: k === 0 ? 'Insert column before column 1' : `Insert column after column ${k}`,
      disabled: false,
      place: own === null && prev !== null ? 'wn-table-ctl-end' : '',
    }
    out.push(widget(control, plugins, own ?? prev ?? headerFrom + edge, 1))
  }
  const col = Math.min(t.col, cells.length - 1)
  const del: Control = {
    kind: 'col-del',
    index: col,
    label: `Delete column ${col + 1}`,
    disabled: refused('col-del', col),
    place: '',
  }
  out.push(widget(del, plugins, inside(col) ?? headerFrom + offsets[col]!, 2))
  return out
}

interface Built {
  deco: DecorationSet
  /** Identity of what the decorations depend on, to skip selection-only rebuilds. */
  key: string
}

const NONE: Built = { deco: Decoration.none, key: '' }

function build(view: EditorView, plugins: ContentPlugin[], prevKey: string): Built | null {
  const { state } = view
  const sel = state.selection.main
  // Every table line holds a pipe: skip the block pass everywhere else.
  if (!state.doc.lineAt(sel.head).text.includes('|')) return NONE
  const text = state.doc.toString()
  const selection = { anchor: sel.anchor, head: sel.head }
  // The SAME table lookup the ops use, so labels and edits never disagree.
  const t = tableAt(text, selection, { plugins })
  if (!t) return NONE
  const key = `${t.from}:${t.row}:${t.col}:${sel.anchor === sel.head}`
  // `null`: nothing the controls depend on changed (caller keeps its set).
  if (key === prevKey) return null

  const refused: Refused = (kind, index) => OPS[kind](text, selection, { plugins }, index) === null
  const first = state.doc.lineAt(t.from).number
  const lineFrom = t.rows.map((_, k) => state.doc.line(first + k).from)
  const ranges = [
    ...lineFrom.map((from) => hasControlsLine.range(from)),
    ...rowControls(t, lineFrom, refused, plugins),
    ...columnControls(t, lineFrom[0]!, refused, plugins),
  ]
  return { deco: Decoration.set(ranges, true), key }
}

/** +/− row/column controls for the table under the caret. */
export function tableControls(plugins: ContentPlugin[]): Extension {
  return ViewPlugin.fromClass(
    class {
      built: Built
      constructor(view: EditorView) {
        this.built = build(view, plugins, '') ?? NONE
      }
      update(u: ViewUpdate): void {
        if (!u.docChanged && !u.selectionSet) return
        // A document change can alter disabled states and positions.
        const next = build(u.view, plugins, u.docChanged ? '' : this.built.key)
        if (next) this.built = next
      }
    },
    { decorations: (v) => v.built.deco },
  )
}

/**
 * Layout for the controls. Table lines keep a permanent left gutter (no
 * shift when controls appear); the first table line keeps room above for
 * the column controls. Lines carrying controls (and their cells) become the
 * positioning context.
 */
export const TABLE_CONTROLS_CSS = `
.cm-content .cm-line.wn-table { padding-left: var(--wn-table-gutter, 2.75rem); }
.cm-content .cm-line.wn-table.wn-region-first { margin-top: var(--wn-table-controls-space, 1.5rem); }
.cm-line.wn-table-has-controls { position: relative; }
.cm-line.wn-table-has-controls .wn-table-cell { position: relative; }
.wn-table-ctl {
  position: absolute;
  z-index: 2;
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: var(--wn-table-ctl-size, 1.125rem);
  height: var(--wn-table-ctl-size, 1.125rem);
  margin: 0;
  padding: 0;
  border: 1px solid var(--wn-color-border, #e3ded4);
  border-radius: 50%;
  background: var(--wn-color-surface, #fbfaf7);
  color: var(--wn-color-accent, #1a5fb4);
  font: 600 .875rem/1 var(--wn-font-ui, system-ui, sans-serif);
  cursor: pointer;
  user-select: none;
  -webkit-user-select: none;
}
.wn-table-ctl:hover { background: var(--wn-color-accent, #1a5fb4); border-color: var(--wn-color-accent, #1a5fb4); color: var(--wn-color-bg, #fbfaf7); }
.wn-table-ctl:focus-visible { outline: 2px solid var(--wn-color-focus-ring, #1a5fb4); outline-offset: 1px; }
.wn-table-ctl[aria-disabled="true"] { opacity: .4; cursor: default; }
.wn-table-ctl[aria-disabled="true"]:hover { background: var(--wn-color-surface, #fbfaf7); border-color: var(--wn-color-border, #e3ded4); color: var(--wn-color-accent, #1a5fb4); }
.wn-table-ctl-row-add { left: .25rem; top: 0; transform: translateY(-50%); }
.wn-table-ctl-row-add.wn-table-ctl-after { top: auto; bottom: 0; transform: translateY(50%); }
.wn-table-ctl-row-del { left: 1.5rem; top: 50%; transform: translateY(-50%); }
.wn-table-ctl-col-add { left: 0; bottom: 100%; transform: translate(-50%, -.25rem); }
.wn-table-ctl-col-add.wn-table-ctl-end { left: 100%; }
.wn-table-ctl-col-del { left: 50%; bottom: 100%; transform: translate(-50%, -.25rem); }
@media (pointer: coarse) {
  .wn-table-ctl::after {
    content: '';
    position: absolute;
    left: 50%;
    top: 50%;
    width: var(--wn-touch-target, 44px);
    height: var(--wn-touch-target, 44px);
    transform: translate(-50%, -50%);
  }
}
`
