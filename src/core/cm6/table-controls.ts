// ─── Table controls — +/− row/column buttons while the caret is in a table ──
// A ViewPlugin (no StateField): while the main selection head sits in a table
// region it emits zero-width button widgets overlaid on the table's own
// edges — row "+" on every row boundary and "−" for the caret's row (left
// edge), plus ONE column bar at the header line start holding column "+" on
// every column boundary and "−" for the caret's column (header top edge).
// Nothing is reserved for them, so they never move the table. Clicks run the
// pure, indexed `table-ops` commands and apply their `TextEdit` as ONE
// transaction, so the document stays the exact markdown source and undo sees
// one step.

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

/** A column control and its position in the column bar (percent of the content box). */
interface Placed {
  control: Control
  left: string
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

const sameControl = (a: Control, b: Control): boolean =>
  a.kind === b.kind &&
  a.index === b.index &&
  a.label === b.label &&
  a.disabled === b.disabled &&
  a.place === b.place

function controlButton(view: EditorView, c: Control, plugins: ContentPlugin[]): HTMLElement {
  const { kind, index, label, disabled, place } = c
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
    if (!disabled) runControl(view, kind, index, plugins)
  })
  return button
}

class ControlWidget extends WidgetType {
  constructor(
    readonly control: Control,
    readonly plugins: ContentPlugin[],
  ) {
    super()
  }

  eq(other: ControlWidget): boolean {
    return this.plugins === other.plugins && sameControl(this.control, other.control)
  }

  toDOM(view: EditorView): HTMLElement {
    return controlButton(view, this.control, this.plugins)
  }

  /** The editor ignores every event inside the button; the button handles them. */
  ignoreEvent(): boolean {
    return true
  }
}

/** The header's column controls, absolutely placed over its content box. */
class ColumnBarWidget extends WidgetType {
  constructor(
    readonly items: Placed[],
    readonly plugins: ContentPlugin[],
  ) {
    super()
  }

  eq(other: ColumnBarWidget): boolean {
    return (
      this.plugins === other.plugins &&
      this.items.length === other.items.length &&
      this.items.every(
        (it, i) =>
          it.left === other.items[i]!.left && sameControl(it.control, other.items[i]!.control),
      )
    )
  }

  toDOM(view: EditorView): HTMLElement {
    const bar = document.createElement('span')
    bar.className = 'wn-table-colbar'
    for (const { control, left } of this.items) {
      const button = controlButton(view, control, this.plugins)
      button.style.left = left
      bar.append(button)
    }
    return bar
  }

  /** The editor ignores every event inside the bar; its buttons handle them. */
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
 * Column "+" on every column boundary and "−" for the caret's column, as ONE
 * zero-width bar at the header line start (`headerFrom`). A widget inside a
 * cell mark would split the cell's element in two (doubled boxes and
 * widths), so the bar sits before every cell and CSS places each button at
 * the boundary the cells' percentage widths give, over the content box. The
 * table's right-edge "+" is `-last` (its touch area extends inwards only).
 */
function columnControls(
  t: Table,
  headerFrom: number,
  refused: Refused,
  plugins: ContentPlugin[],
): Range<Decoration> {
  const edges = [0]
  for (const w of t.widths) edges.push(edges[edges.length - 1]! + parseFloat(w))
  const percent = (n: number): string => `${Number(n.toFixed(2))}%`
  const items: Placed[] = edges.map((edge, k) => ({
    control: {
      kind: 'col-add',
      index: k,
      label: k === 0 ? 'Insert column before column 1' : `Insert column after column ${k}`,
      disabled: false,
      place: k === t.widths.length ? 'wn-table-ctl-last' : '',
    },
    left: percent(edge),
  }))
  const col = Math.min(t.col, t.columns - 1)
  items.push({
    control: {
      kind: 'col-del',
      index: col,
      label: `Delete column ${col + 1}`,
      disabled: refused('col-del', col),
      place: '',
    },
    left: percent((edges[col]! + edges[col + 1]!) / 2),
  })
  return Decoration.widget({ widget: new ColumnBarWidget(items, plugins), side: -3 }).range(
    headerFrom,
  )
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
    columnControls(t, lineFrom[0]!, refused, plugins),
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
 * Layout for the controls: small overlays centred on the table's own edges,
 * nothing reserved (the table never moves when they appear). The CM6
 * scroller does not clip (`CM6_CSS`), so a control's outer half lies in the
 * editor area's padding (`.wn-editor-wrap`), not over cell text. Lines
 * carrying controls become the positioning context. Row "+" are centred on
 * the left edge at each row boundary and the caret row's "−" at the middle
 * of that edge (small enough that a "+", "−", "+" stack touches without
 * overlapping on a one-line row). The header's column bar spans its content
 * box (the same box the cells' percentage widths use); column "+" are
 * centred on each boundary of the header's top edge and the caret column's
 * "−" on that edge, centred on the column.
 */
export const TABLE_CONTROLS_CSS = `
.cm-line.wn-table-has-controls { position: relative; }
.wn-table-colbar { position: absolute; top: 0; left: 0; right: 0; height: 0; }
.wn-table-ctl {
  position: absolute;
  z-index: 2;
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: var(--wn-table-ctl-size, .875rem);
  height: var(--wn-table-ctl-size, .875rem);
  margin: 0;
  padding: 0;
  border: 1px solid var(--wn-color-border, #e3ded4);
  border-radius: 50%;
  background: var(--wn-color-surface, #fbfaf7);
  color: var(--wn-color-accent, #1a5fb4);
  font: 600 .75rem/1 var(--wn-font-ui, system-ui, sans-serif);
  cursor: pointer;
  user-select: none;
  -webkit-user-select: none;
}
.wn-table-ctl:hover { background: var(--wn-color-accent, #1a5fb4); border-color: var(--wn-color-accent, #1a5fb4); color: var(--wn-color-bg, #fbfaf7); }
.wn-table-ctl:focus-visible { outline: 2px solid var(--wn-color-focus-ring, #1a5fb4); outline-offset: 1px; }
.wn-table-ctl[aria-disabled="true"] { opacity: .4; cursor: default; }
.wn-table-ctl[aria-disabled="true"]:hover { background: var(--wn-color-surface, #fbfaf7); border-color: var(--wn-color-border, #e3ded4); color: var(--wn-color-accent, #1a5fb4); }
.wn-table-ctl-row-add { left: 0; top: 0; transform: translate(-50%, -50%); }
.wn-table-ctl-row-add.wn-table-ctl-after { top: auto; bottom: 0; transform: translate(-50%, 50%); }
.wn-table-ctl-row-del { left: 0; top: 50%; transform: translate(-50%, -50%); }
.wn-table-ctl-col-add, .wn-table-ctl-col-del { top: 0; transform: translate(-50%, -50%); }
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
  /* Inwards only: past the table's right edge it would widen the scroll area. */
  .wn-table-ctl-last::after { left: auto; right: 0; transform: translateY(-50%); }
}
`
