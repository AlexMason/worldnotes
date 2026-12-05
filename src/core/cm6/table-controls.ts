// ─── Table controls — +/− row/column buttons while the caret is in a table ──
// A ViewPlugin (no StateField): while the main selection head sits in a table
// region it emits zero-width button widgets — row "+" on every row boundary
// (left gutter), column "+" on every column boundary (above the header), and
// "−" for the caret's row and column. Clicks run the pure, indexed
// `table-ops` commands and apply their `TextEdit` as ONE transaction, so the
// document stays the exact markdown source and undo sees one step.

import type { Extension, Range, Text } from '@codemirror/state'
import { Decoration, ViewPlugin, WidgetType } from '@codemirror/view'
import type { DecorationSet, EditorView, ViewUpdate } from '@codemirror/view'
import type { BlockRegion, ContentPlugin, TextEdit, TextSelection } from '../types'
import { buildDocument } from '../document'
import { deleteColumn, deleteRow, insertColumn, insertRow } from '../plugins/table-ops'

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

/** Run a control's op against the current state; false when it is refused. */
function runControl(
  view: EditorView,
  kind: ControlKind,
  index: number,
  plugins: ContentPlugin[],
): boolean {
  const { anchor, head } = view.state.selection.main
  const edit = OPS[kind](view.state.doc.toString(), { anchor, head }, { plugins }, index)
  if (!edit) return false
  view.dispatch({
    changes: { from: edit.from, to: edit.to, insert: edit.insert },
    selection: edit.selection,
    userEvent: 'input.table',
    scrollIntoView: true,
  })
  view.focus()
  return true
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

/** Cell ranges of a row line (line-relative), split exactly like table-ops. */
function cellRanges(line: string): { from: number; to: number }[] {
  const segs = line.split('|')
  let first = 0
  let last = segs.length - 1
  if (segs.length > 1 && segs[0]!.trim() === '') first = 1
  if (last - first + 1 > 1 && segs[last]!.trim() === '') last--
  const out: { from: number; to: number }[] = []
  let pos = 0
  segs.forEach((seg, i) => {
    if (i >= first && i <= last) out.push({ from: pos, to: pos + seg.length })
    pos += seg.length + 1
  })
  return out
}

/** Column under line-relative offset `p`, with table-ops' boundary rule. */
function columnAt(line: string, p: number): number {
  const cells = cellRanges(line)
  let col = 0
  while (col < cells.length - 1 && p > cells[col]!.to) col++
  return col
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

interface Built {
  deco: DecorationSet
  /** Identity of what the decorations depend on, to skip selection-only rebuilds. */
  key: string
}

const NONE: Built = { deco: Decoration.none, key: '' }

function build(
  view: EditorView,
  plugins: ContentPlugin[],
  blocksFor: (doc: Text) => BlockRegion[],
  prevKey: string,
): Built | null {
  const { state } = view
  const sel = state.selection.main
  const caretLine = state.doc.lineAt(sel.head)
  // Every table line holds a pipe: skip the block pass everywhere else.
  if (!caretLine.text.includes('|')) return NONE
  const lineIdx = caretLine.number - 1
  const region = blocksFor(state.doc).find(
    (b) => b.type === 'table' && lineIdx >= b.startLine && lineIdx <= b.endLine,
  )
  if (!region) return NONE

  const header = state.doc.line(region.startLine + 1)
  const cells = cellRanges(header.text)
  const rowCount = region.endLine - region.startLine + 1
  const row = lineIdx - region.startLine
  const col = columnAt(caretLine.text, sel.head - caretLine.from)
  const key = `${region.startLine}:${row}:${col}:${sel.anchor === sel.head}`
  // `null`: nothing the controls depend on changed (caller keeps its set).
  if (key === prevKey) return null

  const text = state.doc.toString()
  const selection = { anchor: sel.anchor, head: sel.head }
  const refused = (kind: ControlKind, index: number): boolean =>
    OPS[kind](text, selection, { plugins }, index) === null
  const lineStart = (k: number): number => state.doc.line(region.startLine + k + 1).from
  const ranges: Range<Decoration>[] = []

  for (let k = 0; k < rowCount; k++) ranges.push(hasControlsLine.range(lineStart(k)))

  // Row "+": the top edge of body row k inserts there; the last one sits on
  // the bottom edge of the last row (appends).
  for (let k = 2; k <= rowCount; k++) {
    const after = k === rowCount
    ranges.push(
      widget(
        {
          kind: 'row-add',
          index: k,
          label: `Insert row below row ${rowNumber(k - 1)}`,
          disabled: false,
          place: after ? 'wn-table-ctl-after' : '',
        },
        plugins,
        lineStart(after ? rowCount - 1 : k),
        -2,
      ),
    )
  }
  ranges.push(
    widget(
      {
        kind: 'row-del',
        index: row,
        label: `Delete row ${rowNumber(row)}`,
        disabled: refused('row-del', row),
        place: '',
      },
      plugins,
      caretLine.from,
      -1,
    ),
  )

  // Column controls live strictly INSIDE a header cell (a widget at a mark's
  // edge renders outside it), so CSS can position them against the cell box.
  const inside = (c: number): number | null => {
    const cell = cells[c]
    return cell && cell.to - cell.from >= 2 ? header.from + cell.from + 1 : null
  }
  for (let k = 0; k <= cells.length; k++) {
    const own = inside(k)
    const prev = k > 0 ? inside(k - 1) : null
    const pos = own ?? prev ?? header.from + (k < cells.length ? cells[k]!.from : cells[k - 1]!.to)
    ranges.push(
      widget(
        {
          kind: 'col-add',
          index: k,
          label: k === 0 ? 'Insert column before column 1' : `Insert column after column ${k}`,
          disabled: false,
          place: own === null && prev !== null ? 'wn-table-ctl-end' : '',
        },
        plugins,
        pos,
        1,
      ),
    )
  }
  const headerCol = Math.min(col, cells.length - 1)
  ranges.push(
    widget(
      {
        kind: 'col-del',
        index: headerCol,
        label: `Delete column ${headerCol + 1}`,
        disabled: refused('col-del', headerCol),
        place: '',
      },
      plugins,
      inside(headerCol) ?? header.from + cells[headerCol]!.from,
      2,
    ),
  )

  return { deco: Decoration.set(ranges, true), key }
}

/** +/− row/column controls for the table under the caret. */
export function tableControls(plugins: ContentPlugin[]): Extension {
  // Block regions per document; selection-only updates reuse them. The
  // block pass is used directly (not `decorateDocument`) so this plugin never
  // evicts live preview's single-entry decoration memo.
  let blocksDoc: Text | null = null
  let blocks: BlockRegion[] = []
  const blocksFor = (doc: Text): BlockRegion[] => {
    if (doc !== blocksDoc) {
      blocks = buildDocument(doc.toString(), plugins).blocks
      blocksDoc = doc
    }
    return blocks
  }

  return ViewPlugin.fromClass(
    class {
      built: Built
      constructor(view: EditorView) {
        this.built = build(view, plugins, blocksFor, '') ?? NONE
      }
      update(u: ViewUpdate): void {
        if (!u.docChanged && !u.selectionSet) return
        // A document change can alter disabled states and positions.
        const next = build(u.view, plugins, blocksFor, u.docChanged ? '' : this.built.key)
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
