// ─── Table plugin — pipe tables with alignment ───────────────────────────────
// The token-mode BlockDef consumer. ONE parse (in match/parseLine, DOM-free)
// produces the cell map + alignments that BOTH renderers read — parity for
// tables is structural, not "two hand-written implementations that happen to
// match" (plan M2/B1).
//
// Rendering: each claimed row becomes a single 'table-row' token. The reader
// (`renderToHTML`) emits pipe punct spans + per-cell spans, split on '|' so
// the text is the exact source line; the editor (`decorate`) marks each cell
// and keeps pipes zero-width (hidden, faint on the caret's row). Both read
// the same `rowSegments`.
//
// Reader layout is FLEX, not display:table, deliberately
// (docs/architecture.md); the editor gives cells proportional widths.
//
// Detection safety (review B2/M9): the central isPlainLine gate keeps a
// region from STARTING on heading/hr/quote/list lines; the separator must
// contain a literal '|' with every cell matching ^:?-{1,}:?$ (bare '---' is
// an hr, never a separator); body rows stop at the first non-'|' line, a
// line-level construct, or EOF.

import type {
  ContentPlugin,
  Token,
  StaticRenderContext,
  DecorateContext,
  DecorationSpan,
  BlockDef,
  BlockHelpers,
  BlockRegion,
} from '../types'
import { escapeHTML } from '../escape'
import { nextCell, nextRowSameColumn, prevCell } from './table-ops'

type Align = 'left' | 'center' | 'right' | null

interface TableState {
  lines: string[]
  /** Absolute index of the separator line. */
  sepIndex: number
  /** Absolute index of the header line (= region start). */
  headIndex: number
  alignments: Align[]
  /** Editor column widths (`"<n>%"` per column, see columnWidths). */
  widths: string[]
}

interface RowMeta {
  alignments: Align[]
  /** Column count of the table (alignment lookup bound). */
  columns: number
  /** Editor column widths, shared by every row of the table. */
  widths: string[]
}

const SEP_CELL = /^:?-{1,}:?$/
const ALIGN_CLASS: Record<Exclude<Align, null>, string> = {
  left: 'wn-align-left',
  center: 'wn-align-center',
  right: 'wn-align-right',
}

/** Narrowest editor column, in percent of the row. */
const MIN_COLUMN_PERCENT = 8

/**
 * Editor-only proportional column widths: each column's share is its longest
 * trimmed cell source (header + body, never the separator). Columns whose
 * share would fall under MIN_COLUMN_PERCENT are pinned there and the rest
 * renormalised over what remains, so the row sums to 100% and no column is
 * narrower than the floor (unless there are too many columns to honour it,
 * then all are equal).
 */
function columnWidths(
  lines: string[],
  start: number,
  end: number,
  sepIndex: number,
  columns: number,
): string[] {
  const longest = new Array<number>(columns).fill(1)
  for (let i = start; i <= end; i++) {
    if (i === sepIndex) continue
    const { cells } = splitRow(lines[i])
    for (let c = 0; c < columns && c < cells.length; c++) {
      longest[c] = Math.max(longest[c]!, cells[c]!.trim().length)
    }
  }
  const pinned = new Set<number>()
  if (columns * MIN_COLUMN_PERCENT >= 100) longest.forEach((_, c) => pinned.add(c))
  for (let changed = true; changed; ) {
    changed = false
    const free = 100 - pinned.size * MIN_COLUMN_PERCENT
    const total = longest.reduce((sum, n, c) => (pinned.has(c) ? sum : sum + n), 0)
    longest.forEach((n, c) => {
      if (!pinned.has(c) && (n / total) * free < MIN_COLUMN_PERCENT) {
        pinned.add(c)
        changed = true
      }
    })
  }
  const free = 100 - pinned.size * MIN_COLUMN_PERCENT
  const total = longest.reduce((sum, n, c) => (pinned.has(c) ? sum : sum + n), 0)
  const share = (n: number, c: number): number =>
    pinned.size === columns
      ? 100 / columns
      : pinned.has(c)
        ? MIN_COLUMN_PERCENT
        : (n / total) * free
  return longest.map((n, c) => `${Number(share(n, c).toFixed(2))}%`)
}

/** '|' positions for alignment/colons only — cells keep surrounding spaces. */
function parseAlign(cell: string): Align {
  const c = cell.trim()
  const l = c.startsWith(':')
  const r = c.endsWith(':')
  if (l && r) return 'center'
  if (r) return 'right'
  if (l) return 'left'
  return null
}

/** A pipe-table row split on '|' under the GFM outer-pipe rule. */
export interface RowSplit {
  /** Cell texts, outer segments excluded. */
  cells: string[]
  /** Line offset of each cell's first character. */
  offsets: number[]
  /** Leading outer segment (before the first pipe), null without one. */
  lead: string | null
  /** Trailing outer segment (after the last pipe), null without one. */
  trail: string | null
}

/**
 * THE row splitter: one optional leading + trailing whitespace-only segment
 * is an outer pipe edge, the rest are cells. Block detection, rendering,
 * table ops and the editor's table controls all read rows through it, so
 * they can never disagree on where a cell starts.
 */
export function splitRow(line: string): RowSplit {
  const cells = line.split('|')
  const lead = cells.length > 1 && cells[0]!.trim() === '' ? cells.shift()! : null
  const trail = cells.length > 1 && cells[cells.length - 1]!.trim() === '' ? cells.pop()! : null
  const offsets: number[] = []
  let at = lead === null ? 0 : lead.length + 1
  for (const cell of cells) {
    offsets.push(at)
    at += cell.length + 1
  }
  return { cells, offsets, lead, trail }
}

/** Editor column widths (`"<n>%"` per column) of a table block region. */
export function tableWidths(region: BlockRegion): string[] {
  return (region.state as TableState).widths
}

const tableDef: BlockDef = {
  type: 'table',
  lineTokenType: 'table-row',

  match(lines: string[], start: number, helpers: BlockHelpers) {
    const header = lines[start]
    const sep = lines[start + 1]
    if (sep === undefined || !header.includes('|') || !sep.includes('|')) return null

    const h = splitRow(header)
    const s = splitRow(sep)
    if (h.cells.length !== s.cells.length) return null

    const alignments: Align[] = []
    for (const cell of s.cells) {
      if (!SEP_CELL.test(cell.trim())) return null
      alignments.push(parseAlign(cell))
    }

    let end = start + 1
    while (
      end + 1 < lines.length &&
      lines[end + 1].includes('|') &&
      helpers.isPlainLine(lines[end + 1])
    ) {
      end++
    }
    const state: TableState = {
      lines,
      headIndex: start,
      sepIndex: start + 1,
      alignments,
      widths: columnWidths(lines, start, end, start + 1, alignments.length),
    }
    return { endLine: end, state }
  },

  lineMode(index: number, state?: unknown): 'verbatim' | 'token' {
    const s = state as TableState
    // The separator's dashes are pure grammar: verbatim, styled away by CSS.
    return index === s.sepIndex ? 'verbatim' : 'token'
  },

  parseLine(index: number, state?: unknown): Token[] {
    const s = state as TableState
    const line = s.lines[index]
    const meta: RowMeta = {
      alignments: s.alignments,
      columns: s.alignments.length,
      widths: s.widths,
    }
    return [{ type: 'table-row', raw: line, groups: [line], meta }]
  },

  wrapperClass: 'wn-table',

  lineClass(index: number, state?: unknown): string {
    const s = state as TableState
    if (index === s.sepIndex) return 'wn-table-sep'
    if (index === s.headIndex) return 'wn-table-row wn-table-head'
    return 'wn-table-row'
  },

  // Editor only: the separator collapses to zero height unless the caret is
  // on it, where its dashes read as dimmed text.
  inactiveLineClass(index: number, state?: unknown): string | undefined {
    const s = state as TableState
    return index === s.sepIndex ? 'wn-table-sep-collapsed' : undefined
  },

  // Editor only: just the caret's row shows its markup, so entering a table
  // never re-lays out the other rows (cells stay where the click landed).
  activation: 'line',
}

interface RowSegment {
  text: string
  /** Offset of the segment within the row (pipes sit at `from - 1`). */
  from: number
  /** Outer segment of a leading/trailing pipe (wn-table-edge). */
  outer: boolean
  col: number
  /** Cell class list (`wn-table-cell` + alignment). */
  cls: string
}

/**
 * The row's segments — outer edges and cells in source order, so joining
 * their texts with '|' is the source line BY CONSTRUCTION, ragged rows
 * included. One cell/edge/alignment decision site for the reader
 * (`renderToHTML`: edges as invisible wn-table-edge spans, pipes as
 * wn-punct) and the editor (`decorate`).
 */
function rowSegments(raw: string, meta: RowMeta): RowSegment[] {
  const { cells, offsets, lead, trail } = splitRow(raw)
  const out: RowSegment[] = []
  if (lead !== null) out.push({ text: lead, from: 0, outer: true, col: -1, cls: '' })
  cells.forEach((text, col) => {
    const align = col < meta.columns ? (meta.alignments[col] ?? null) : null
    out.push({ text, from: offsets[col]!, outer: false, col, cls: alignClasses(align) })
  })
  if (trail !== null) {
    out.push({ text: trail, from: raw.length - trail.length, outer: true, col: -1, cls: '' })
  }
  return out
}

function alignClasses(align: Align): string {
  return align ? `wn-table-cell ${ALIGN_CLASS[align]}` : 'wn-table-cell'
}

export const tablePlugin: ContentPlugin = {
  name: 'table',
  version: '1.0.0',
  kind: 'content',
  tokens: [],
  blocks: [tableDef],

  // Cell navigation; every command returns null outside a table region.
  keymap: [
    { key: 'Tab', run: nextCell },
    { key: 'Shift-Tab', run: prevCell },
    { key: 'Enter', run: nextRowSameColumn },
  ],

  renderToHTML(token: Token, context: StaticRenderContext): string {
    const parts = rowSegments(token.raw, token.meta as RowMeta).map((s) =>
      s.outer
        ? `<span class="wn-table-edge">${escapeHTML(s.text)}</span>`
        : `<span class="${s.cls}">${context.renderInline(s.text)}</span>`,
    )
    return `<span class="wn-table-cells">${parts.join('<span class="wn-punct">|</span>')}</span>`
  },

  /**
   * Editor row: pipes and outer edges are hidden, and on the caret's row
   * shown as zero-width `wn-table-pipe` marks (faint, no layout change); each
   * cell an inline-block mark with its column width and alignment plus
   * inline spans for its content; a zero-length cell gets a same-width
   * spacer widget so columns stay aligned.
   */
  decorate(token: Token, context: DecorateContext): DecorationSpan[] {
    const meta = token.meta as RowMeta
    const out: DecorationSpan[] = []
    const pipe = (from: number, to: number): void => {
      out.push({ kind: 'hide', from, to, activeCls: 'wn-table-pipe' })
    }
    for (const s of rowSegments(token.raw, meta)) {
      const end = s.from + s.text.length
      if (s.from > 0) pipe(s.from - 1, s.from)
      if (s.outer) {
        if (end > s.from) pipe(s.from, end)
        continue
      }
      const width = meta.widths[s.col] ?? ''
      if (end === s.from) {
        out.push({
          kind: 'widget',
          from: s.from,
          to: s.from,
          widget: { type: 'cell-spacer', width },
        })
        continue
      }
      out.push({
        kind: 'mark',
        from: s.from,
        to: end,
        cls: s.cls,
        ...(width && { attrs: { style: `width:${width}` } }),
      })
      out.push(...context.decorateInline(s.text, s.from))
    }
    return out
  },
}
