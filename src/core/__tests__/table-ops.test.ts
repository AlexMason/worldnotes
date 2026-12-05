import { describe, it, expect, vi } from 'vitest'
import { buildDocument } from '../document'
import { defaultPlugins } from '../plugins/defaults'
import { splitRow, tablePlugin } from '../plugins/table'
import {
  deleteColumn,
  deleteRow,
  insertColumn,
  insertRow,
  insertTable,
  nextCell,
  nextRowSameColumn,
  prevCell,
} from '../plugins/table-ops'
import type { ContentPlugin, TextEdit, TextSelection } from '../types'

const ctx = { plugins: defaultPlugins }

type Op = (text: string, sel: TextSelection, c: typeof ctx) => TextEdit | null

/** A table region after a re-parse: line span and cell count per non-separator row. */
interface Shape {
  lines: [number, number]
  cells: number[]
}

/** Every table region `buildDocument` finds in `text`. */
function tables(text: string): Shape[] {
  const doc = buildDocument(text, defaultPlugins)
  return doc.blocks
    .filter((b) => b.type === 'table')
    .map((b) => {
      const cells: number[] = []
      for (let l = b.startLine; l <= b.endLine; l++) {
        const tok = doc.lines[l]![0]!
        if (tok.type !== 'table-row') continue // the separator is verbatim
        cells.push(splitRow(tok.raw).cells.length)
      }
      return { lines: [b.startLine, b.endLine], cells }
    })
}

/**
 * Run `op` on `doc` whose caret is marked by '^': the result with '^' at the
 * new caret, plus the tables of the re-parsed result.
 */
function run(op: Op, doc: string): { doc: string; tables: Shape[] } | null {
  const caret = doc.indexOf('^')
  const text = doc.replace('^', '')
  const edit = op(text, { anchor: caret, head: caret }, ctx)
  if (!edit) return null
  const next = text.slice(0, edit.from) + edit.insert + text.slice(edit.to)
  const at = edit.selection.head
  expect(edit.selection.anchor).toBe(at)
  return { doc: next.slice(0, at) + '^' + next.slice(at), tables: tables(next) }
}

const at =
  (op: (t: string, s: TextSelection, c: typeof ctx, i: number) => TextEdit | null, i: number): Op =>
  (t, s, c) =>
    op(t, s, c, i)

const table = (lines: [number, number], cells: number[]): Shape[] => [{ lines, cells }]

const T = '| a | b |\n| --- | :-: |\n| c | d |'
/** Pipeless table (no outer pipes on any row). */
const P = 'a | b\n--|--\n1 | 2'

describe('insertRow / deleteRow', () => {
  it('inserts a blank row with outer pipes', () => {
    expect(run(at(insertRow, 2), '| a^ | b |\n| --- | :-: |\n| c | d |')).toEqual({
      doc: '| a | b |\n| --- | :-: |\n| ^ |  |\n| c | d |',
      tables: table([0, 3], [2, 2, 2]),
    })
  })

  it('gives a blank row outer pipes in a pipeless table (between and appended)', () => {
    expect(run(at(insertRow, 2), 'a | b\n--- | ---\nc^ | d')).toEqual({
      doc: 'a | b\n--- | ---\n| ^ |  |\nc | d',
      tables: table([0, 3], [2, 2, 2]),
    })
    expect(run(at(insertRow, 3), 'a | b^\n--- | ---\nc | d')).toEqual({
      doc: 'a | b\n--- | ---\nc | d\n|  | ^ |',
      tables: table([0, 3], [2, 2, 2]),
    })
  })

  it('refuses positions above the first body row or past the end', () => {
    for (const k of [0, 1, 4]) expect(run(at(insertRow, k), '^' + T)).toBeNull()
  })

  it('deletes a body row (including the last one)', () => {
    expect(run(at(deleteRow, 2), T.replace('c', 'c^'))).toEqual({
      doc: '| ^a | b |\n| --- | :-: |',
      tables: table([0, 1], [2]),
    })
    expect(run(at(deleteRow, 2), '| a | b |\n| - | - |\n| c | d^ |\n| e | f |')).toEqual({
      doc: '| a | b |\n| - | - |\n| e | ^f |',
      tables: table([0, 2], [2, 2]),
    })
    expect(run(at(deleteRow, 2), 'a | b\n--- | ---\nc^ | d')).toEqual({
      doc: '^a | b\n--- | ---',
      tables: table([0, 1], [2]),
    })
  })

  it('refuses the header and separator rows', () => {
    expect(run(at(deleteRow, 0), '^' + T)).toBeNull()
    expect(run(at(deleteRow, 1), '^' + T)).toBeNull()
  })
})

describe('insertColumn / deleteColumn', () => {
  it('inserts a column, keeping existing alignments and adding ---', () => {
    expect(run(at(insertColumn, 1), '^' + T)).toEqual({
      doc: '| a | ^ | b |\n| --- | --- | :-: |\n| c |  | d |',
      tables: table([0, 2], [3, 3]),
    })
  })

  it('inserts a middle column in a pipeless table without adding pipes', () => {
    expect(run(at(insertColumn, 1), '^' + P)).toEqual({
      doc: 'a | ^ | b\n--|---|--\n1 |  | 2',
      tables: table([0, 2], [3, 3]),
    })
  })

  it('switches a pipeless table to outer pipes for a first or last column', () => {
    expect(run(at(insertColumn, 0), '^' + P)).toEqual({
      doc: '| ^ |a | b|\n|---|--|--|\n|  |1 | 2|',
      tables: table([0, 2], [3, 3]),
    })
    expect(run(at(insertColumn, 2), '^' + P)).toEqual({
      doc: '|a | b| ^ |\n|--|--|---|\n|1 | 2|  |',
      tables: table([0, 2], [3, 3]),
    })
    expect(run(at(insertColumn, 2), 'a|b\n-|-\nc|d^')).toEqual({
      doc: '|a|b|  |\n|-|-|---|\n|c|d| ^ |',
      tables: table([0, 2], [3, 3]),
    })
  })

  it('handles ragged rows', () => {
    expect(run(at(insertColumn, 2), '| a | b |\n| - | - |\n| c^ |')).toEqual({
      doc: '| a | b |  |\n| - | - | --- |\n| c | ^ |',
      tables: table([0, 2], [3, 2]),
    })
  })

  it('deletes a column, keeping the other alignments', () => {
    expect(run(at(deleteColumn, 0), '^' + T)).toEqual({
      doc: '| ^b |\n| :-: |\n| d |',
      tables: table([0, 2], [1, 1]),
    })
  })

  it('keeps a pipe when the last-but-one column of a pipeless table goes', () => {
    expect(run(at(deleteColumn, 1), 'a^ | b\n--- | ---\nc | d')).toEqual({
      doc: '|^a |\n|--- |\n|c |',
      tables: table([0, 2], [1, 1]),
    })
  })

  it('switches to outer pipes when a deletion leaves a blank edge cell', () => {
    expect(run(at(deleteColumn, 0), '^a | b | c\n--|--|--\n1 |  | 3')).toEqual({
      doc: '| ^b | c|\n|--|--|\n|  | 3|',
      tables: table([0, 2], [2, 2]),
    })
  })

  it('refuses the last column and out-of-range columns', () => {
    expect(run(at(deleteColumn, 0), '| a^ |\n| - |')).toBeNull()
    expect(run(at(deleteColumn, 2), '^' + T)).toBeNull()
    expect(run(at(insertColumn, 3), '^' + T)).toBeNull()
  })
})

describe('cell navigation', () => {
  it('nextCell moves right, then to the next row, skipping the separator', () => {
    expect(run(nextCell, '| a^ | b |\n| - | - |\n| c | d |')).toEqual({
      doc: '| a | ^b |\n| - | - |\n| c | d |',
      tables: table([0, 2], [2, 2]),
    })
    expect(run(nextCell, '| a | b^ |\n| - | - |\n| c | d |')).toEqual({
      doc: '| a | b |\n| - | - |\n| ^c | d |',
      tables: table([0, 2], [2, 2]),
    })
  })

  it('nextCell in the last cell appends a row, with or without outer pipes', () => {
    expect(run(nextCell, T + '^')).toEqual({
      doc: T + '\n| ^ |  |',
      tables: table([0, 3], [2, 2, 2]),
    })
    expect(run(nextCell, P + '^')).toEqual({
      doc: P + '\n| ^ |  |',
      tables: table([0, 3], [2, 2, 2]),
    })
    expect(run(nextCell, '| a | b\n| - | -\n| c | d^')).toEqual({
      doc: '| a | b\n| - | -\n| c | d\n| ^ |  |',
      tables: table([0, 3], [2, 2, 2]),
    })
  })

  it('prevCell moves left, back over the separator, and stays at the first cell', () => {
    expect(run(prevCell, '| a | b |\n| - | - |\n| ^c | d |')).toEqual({
      doc: '| a | ^b |\n| - | - |\n| c | d |',
      tables: table([0, 2], [2, 2]),
    })
    expect(run(prevCell, '| a | b |\n| - | - |\n| c | d^ |')).toEqual({
      doc: '| a | b |\n| - | - |\n| ^c | d |',
      tables: table([0, 2], [2, 2]),
    })
    expect(run(prevCell, '| a^ | b |\n| - | - |')).toEqual({
      doc: '| ^a | b |\n| - | - |',
      tables: table([0, 1], [2]),
    })
  })

  it('nextRowSameColumn moves down and appends at the end, with or without outer pipes', () => {
    expect(run(nextRowSameColumn, '| a | b^ |\n| - | - |\n| c | d |')).toEqual({
      doc: '| a | b |\n| - | - |\n| c | ^d |',
      tables: table([0, 2], [2, 2]),
    })
    expect(run(nextRowSameColumn, '| a | b |\n| - | - |\n| c | d^ |')).toEqual({
      doc: '| a | b |\n| - | - |\n| c | d |\n|  | ^ |',
      tables: table([0, 3], [2, 2, 2]),
    })
    expect(run(nextRowSameColumn, P + '^')).toEqual({
      doc: P + '\n|  | ^ |',
      tables: table([0, 3], [2, 2, 2]),
    })
  })

  it('nextRowSameColumn on a blank last row ends the table with an empty line', () => {
    expect(run(nextRowSameColumn, '| a | b |\n| - | - |\n| c | d |\n|  | ^ |')).toEqual({
      doc: '| a | b |\n| - | - |\n| c | d |\n^',
      tables: table([0, 2], [2, 2]),
    })
    expect(run(nextRowSameColumn, '| a | b |\n| - | - |\n| ^  |   |\n\nmore text')).toEqual({
      doc: '| a | b |\n| - | - |\n^\n\nmore text',
      tables: table([0, 1], [2]),
    })
    expect(run(nextRowSameColumn, P + '\n|  | ^ |')).toEqual({
      doc: P + '\n^',
      tables: table([0, 2], [2, 2]),
    })
    // A blank middle row still moves down; the header never leaves the table.
    expect(run(nextRowSameColumn, '| a | b |\n| - | - |\n| ^ |  |\n| c | d |')).toEqual({
      doc: '| a | b |\n| - | - |\n|  |  |\n| ^c | d |',
      tables: table([0, 3], [2, 2, 2]),
    })
    expect(run(nextRowSameColumn, '|  ^ |  |\n| - | - |')).toEqual({
      doc: '|   |  |\n| - | - |\n| ^ |  |',
      tables: table([0, 2], [2, 2]),
    })
  })

  it('all commands return null outside a table and inside a fence', () => {
    const fenced = '```\n| a^ | b |\n| - | - |\n```'
    for (const op of [nextCell, prevCell, nextRowSameColumn]) {
      expect(run(op, 'plain^ text')).toBeNull()
      expect(run(op, fenced)).toBeNull()
    }
  })
})

describe('table keymap', () => {
  const key = (k: string): Op => tablePlugin.keymap!.find((b) => b.key === k)!.run
  it('binds Tab, Shift-Tab and Enter to cell navigation', () => {
    expect(run(key('Tab'), '| a^ | b |\n| - | - |')).toEqual({
      doc: '| a | ^b |\n| - | - |',
      tables: table([0, 1], [2]),
    })
    expect(run(key('Shift-Tab'), '| a | b^ |\n| - | - |')).toEqual({
      doc: '| ^a | b |\n| - | - |',
      tables: table([0, 1], [2]),
    })
    expect(run(key('Enter'), '| a^ | b |\n| - | - |\n| c | d |')).toEqual({
      doc: '| a | b |\n| - | - |\n| ^c | d |',
      tables: table([0, 2], [2, 2]),
    })
    expect(run(key('Enter'), 'not a table^')).toBeNull()
  })

  it('never runs the block parser on a line without a pipe', () => {
    const match = vi.fn(() => null)
    const spy: ContentPlugin = {
      name: 'spy',
      version: '1.0.0',
      kind: 'content',
      tokens: [],
      blocks: [{ type: 'spy', match, lineMode: () => 'verbatim', wrapperClass: '' }],
    }
    const plugins = [...defaultPlugins, spy]
    const text = 'plain text\n| a | b |\n| - | - |'
    for (const b of tablePlugin.keymap!) {
      expect(b.run(text, { anchor: 3, head: 3 }, { plugins })).toBeNull()
    }
    expect(match).not.toHaveBeenCalled()
    // The spy is wired: on a table line the block pass runs.
    expect(nextCell(text, { anchor: 13, head: 13 }, { plugins })).not.toBeNull()
    expect(match).toHaveBeenCalled()
  })
})

describe('insertTable', () => {
  const blank = '|  |  |  |\n| --- | --- | --- |\n|  |  |  |'

  it('replaces a blank line, caret in the first header cell', () => {
    expect(run(insertTable, '\n^\ny')).toEqual({
      doc: '\n| ^' + blank.slice(2) + '\n\ny',
      tables: table([1, 3], [3, 3]),
    })
  })

  it('keeps a blank line above when the line above is not blank', () => {
    expect(run(insertTable, 'x\n^\ny')).toEqual({
      doc: 'x\n\n| ^' + blank.slice(2) + '\n\ny',
      tables: table([2, 4], [3, 3]),
    })
  })

  it('stays a separate table on the blank line below a table', () => {
    expect(run(insertTable, '| a | b |\n| - | - |\n| 1 | 2 |\n^')).toEqual({
      doc: '| a | b |\n| - | - |\n| 1 | 2 |\n\n| ^' + blank.slice(2),
      tables: [...table([0, 2], [2, 2]), ...table([4, 6], [3, 3])],
    })
  })

  it('goes on its own line after a non-blank line', () => {
    expect(run(insertTable, 'te^xt')).toEqual({
      doc: 'text\n| ^' + blank.slice(2),
      tables: table([1, 3], [3, 3]),
    })
  })

  it('is recognised as a table by the plugins', () => {
    const edit = insertTable('', { anchor: 0, head: 0 }, ctx)!
    expect(edit.insert).toBe(blank)
    expect(tables(edit.insert)).toEqual(table([0, 2], [3, 3]))
  })

  it('does nothing inside a fence or a table', () => {
    expect(run(insertTable, '```\nco^de\n```')).toBeNull()
    expect(run(insertTable, T + '^')).toBeNull()
  })
})
