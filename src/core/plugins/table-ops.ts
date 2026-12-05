// ─── Table operations — pure TextCommands over pipe tables ───────────────────
// DOM- and CM6-free: every op reads the full source + selection, finds the
// table region through the SAME block pass the renderers use (so a pipe line
// inside a fence is never a table), rebuilds the affected rows and returns a
// minimal `TextEdit`. Rows keep their own outer-pipe style unless an edit
// would leave a blank cell on an unpiped edge (it would re-parse as an outer
// pipe), then the whole table gets outer pipes; the caret lands
// at the start of the target cell's content. Ops that do not apply, or that
// would break the table (header/separator row, last column), return null.

import type { TextCommand, TextEdit, TextSelection } from '../types'
import { blockAtLine, lineAt, lineStarts, minimalChange } from '../text-edit'
import { splitRow, tableWidths } from './table'
import type { RowSplit } from './table'

type Ctx = Parameters<TextCommand>[2]

/** A row being rebuilt: cell texts plus its outer segments (null without). */
type Row = Pick<RowSplit, 'lead' | 'cells' | 'trail'>

/** A table region as table ops and the editor's table controls see it. */
export interface Table {
  /** Absolute offset of the header line start. */
  from: number
  /** Absolute offset of the last row's end. */
  to: number
  /** Every row as split by `splitRow`, separator included. */
  rows: RowSplit[]
  /** Header cell count. */
  columns: number
  /** Editor column widths (`"<n>%"` per column), as the cells render them. */
  widths: string[]
  /** Row (0 header, 1 separator) and column under the caret. */
  row: number
  col: number
}

/** Index of the separator row within a table. */
const SEP = 1
/** Blank cell body: the caret sits after the first space. */
const BLANK = '  '

function rowText(r: Row): string {
  return (
    (r.lead === null ? '' : r.lead + '|') +
    r.cells.join('|') +
    (r.trail === null ? '' : '|' + r.trail)
  )
}

/** Offset of cell `col`'s content start within the row text. */
function cellOffset(r: Row, col: number): number {
  let off = r.lead === null ? 0 : r.lead.length + 1
  const c = Math.max(0, Math.min(col, r.cells.length - 1))
  for (let k = 0; k < c; k++) off += r.cells[k]!.length + 1
  const cell = r.cells[c] ?? ''
  const lead = cell.search(/\S/)
  return off + (lead === -1 ? Math.min(1, cell.length) : lead)
}

/**
 * The table under the selection head, or null outside a table region. The
 * caret's column follows the pipe rule shared with the controls: a pipe
 * belongs to the cell on its left.
 */
export function tableAt(text: string, sel: TextSelection, ctx: Ctx): Table | null {
  const starts = lineStarts(text)
  const line = lineAt(starts, sel.head)
  // Every table row holds a pipe: skip the block pass everywhere else.
  const end = line + 1 < starts.length ? starts[line + 1]! - 1 : text.length
  const pipe = text.indexOf('|', starts[line])
  if (pipe === -1 || pipe > end) return null
  const region = blockAtLine(text, line, ctx.plugins)
  if (!region || region.type !== 'table') return null
  const from = starts[region.startLine]!
  const to = region.endLine + 1 < starts.length ? starts[region.endLine + 1]! - 1 : text.length
  const rows = text.slice(from, to).split('\n').map(splitRow)
  const r = rows[line - region.startLine]!
  const p = sel.head - starts[line]!
  let col = 0
  while (col < r.cells.length - 1 && p > r.offsets[col]! + r.cells[col]!.length) col++
  return {
    from,
    to,
    rows,
    columns: rows[0]!.cells.length,
    widths: tableWidths(region),
    row: line - region.startLine,
    col,
  }
}

/**
 * Rows whose blank edge cell (or lone cell) would read as an outer pipe — or
 * lose its last pipe — once written out make EVERY row of the table switch
 * to outer pipes, so each row keeps its cell count when re-parsed.
 */
function keepShape(rows: Row[]): Row[] {
  const stable = (r: Row): boolean => {
    const line = rowText(r)
    return line.includes('|') && splitRow(line).cells.length === r.cells.length
  }
  if (rows.every(stable)) return rows
  return rows.map((r) => ({ lead: r.lead ?? '', cells: r.cells, trail: r.trail ?? '' }))
}

/** Replace the table with `rows`, caret at the content start of (row, col). */
function rewrite(text: string, t: Table, edited: Row[], row: number, col: number): TextEdit {
  const rows = keepShape(edited)
  const lines = rows.map(rowText)
  let caret = t.from
  for (let k = 0; k < row; k++) caret += lines[k]!.length + 1
  caret += cellOffset(rows[row]!, col)
  const change = minimalChange(text.slice(t.from, t.to), lines.join('\n'))
  return {
    from: t.from + change.from,
    to: t.from + change.to,
    insert: change.insert,
    selection: { anchor: caret, head: caret },
  }
}

/**
 * A blank row with `columns` cells. Always outer pipes: without them its
 * blank first/last cells would be read as outer segments.
 */
function blankRow(columns: number): Row {
  return { lead: '', cells: new Array<string>(columns).fill(BLANK), trail: '' }
}

function withRow(text: string, t: Table, at: number, col: number): TextEdit {
  const rows: Row[] = t.rows.slice()
  rows.splice(at, 0, blankRow(t.columns))
  return rewrite(text, t, rows, at, col)
}

/** Insert a blank body row before table row `at` (2 … row count). */
export function insertRow(text: string, sel: TextSelection, ctx: Ctx, at: number): TextEdit | null {
  const t = tableAt(text, sel, ctx)
  if (!t || at <= SEP || at > t.rows.length) return null
  return withRow(text, t, at, t.col)
}

/** Delete body row `row`; the header and separator rows are refused. */
export function deleteRow(
  text: string,
  sel: TextSelection,
  ctx: Ctx,
  row: number,
): TextEdit | null {
  const t = tableAt(text, sel, ctx)
  if (!t || row <= SEP || row >= t.rows.length) return null
  const rows = t.rows.filter((_, k) => k !== row)
  const target = row < rows.length ? row : row - 1 === SEP ? 0 : row - 1
  return rewrite(text, t, rows, target, t.col)
}

/** Insert a blank column before column `at` (0 … column count). */
export function insertColumn(
  text: string,
  sel: TextSelection,
  ctx: Ctx,
  at: number,
): TextEdit | null {
  const t = tableAt(text, sel, ctx)
  if (!t || at < 0 || at > t.columns) return null
  const sepCells = t.rows[SEP]!.cells
  const dashes = sepCells[0]!.startsWith(' ') ? ' --- ' : '---'
  const rows = t.rows.map((r, k) => {
    const cells = r.cells.slice()
    cells.splice(Math.min(at, cells.length), 0, k === SEP ? dashes : BLANK)
    return { lead: r.lead, cells, trail: r.trail }
  })
  return rewrite(text, t, rows, t.row === SEP ? 0 : t.row, at)
}

/** Delete column `col`; deleting the last remaining column is refused. */
export function deleteColumn(
  text: string,
  sel: TextSelection,
  ctx: Ctx,
  col: number,
): TextEdit | null {
  const t = tableAt(text, sel, ctx)
  if (!t || t.columns <= 1 || col < 0 || col >= t.columns) return null
  const rows = t.rows.map((r) => {
    if (col >= r.cells.length) return r
    const cells = r.cells.filter((_, k) => k !== col)
    return { lead: r.lead, cells: cells.length === 0 ? [''] : cells, trail: r.trail }
  })
  return rewrite(text, t, rows, t.row === SEP ? 0 : t.row, Math.min(col, t.columns - 2))
}

/** Next cell (row-major, skipping the separator); the last cell appends a row. */
export function nextCell(text: string, sel: TextSelection, ctx: Ctx): TextEdit | null {
  const t = tableAt(text, sel, ctx)
  if (!t) return null
  if (t.row !== SEP && t.col + 1 < t.rows[t.row]!.cells.length) {
    return rewrite(text, t, t.rows, t.row, t.col + 1)
  }
  const next = t.row === 0 ? SEP + 1 : t.row + 1
  return next < t.rows.length ? rewrite(text, t, t.rows, next, 0) : withRow(text, t, next, 0)
}

/** Previous cell (row-major, skipping the separator); stays put at the first. */
export function prevCell(text: string, sel: TextSelection, ctx: Ctx): TextEdit | null {
  const t = tableAt(text, sel, ctx)
  if (!t) return null
  if (t.row === SEP) return rewrite(text, t, t.rows, 0, t.rows[0]!.cells.length - 1)
  if (t.col > 0) return rewrite(text, t, t.rows, t.row, t.col - 1)
  if (t.row === 0) return rewrite(text, t, t.rows, 0, 0)
  const prev = t.row === SEP + 1 ? 0 : t.row - 1
  return rewrite(text, t, t.rows, prev, t.rows[prev]!.cells.length - 1)
}

/**
 * Same column in the next row; the last row appends a row — unless it is a
 * blank body row, which becomes an empty line that ends the table.
 */
export function nextRowSameColumn(text: string, sel: TextSelection, ctx: Ctx): TextEdit | null {
  const t = tableAt(text, sel, ctx)
  if (!t) return null
  const next = t.row === 0 ? SEP + 1 : t.row + 1
  if (next < t.rows.length) return rewrite(text, t, t.rows, next, t.col)
  if (t.row > SEP && t.rows[t.row]!.cells.every((c) => c.trim() === '')) {
    const from = text.lastIndexOf('\n', t.to - 1) + 1
    return { from, to: t.to, insert: '', selection: { anchor: from, head: from } }
  }
  return withRow(text, t, next, t.col)
}

/**
 * Insert a 3-column table (header + one body row) on its own lines after the
 * caret's line (replacing it when blank, but keeping it as a separator when
 * the line above is not blank), caret in the first header cell.
 * Null inside block regions (fences, tables).
 */
export function insertTable(text: string, sel: TextSelection, ctx: Ctx): TextEdit | null {
  const starts = lineStarts(text)
  const line = lineAt(starts, Math.min(sel.anchor, sel.head))
  if (blockAtLine(text, line, ctx.plugins)) return null
  const lineStart = starts[line]!
  const lineEnd = line + 1 < starts.length ? starts[line + 1]! - 1 : text.length
  const table = `|${BLANK}|${BLANK}|${BLANK}|\n| --- | --- | --- |\n|${BLANK}|${BLANK}|${BLANK}|`
  const blank = text.slice(lineStart, lineEnd).trim() === ''
  // Directly below a non-blank line (e.g. a table's last row) the header
  // would join what is above: keep a blank line between.
  const above = line > 0 ? text.slice(starts[line - 1]!, lineStart - 1) : ''
  const from = blank ? lineStart : lineEnd
  const before = blank && above.trim() === '' ? '' : '\n'
  // A following non-blank line would otherwise be read as a table row.
  const nextLine = line + 1 < starts.length ? text.slice(lineEnd + 1).split('\n', 1)[0]! : ''
  const after = nextLine.trim() === '' ? '' : '\n'
  const caret = from + before.length + 2
  return {
    from,
    to: lineEnd,
    insert: before + table + after,
    selection: { anchor: caret, head: caret },
  }
}
