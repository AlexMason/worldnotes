import { describe, it, expect } from 'vitest'
import { defaultPlugins } from '../plugins/defaults'
import { tablePlugin } from '../plugins/table'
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
import type { TextEdit, TextSelection } from '../types'

const ctx = { plugins: defaultPlugins }

type Op = (text: string, sel: TextSelection, c: typeof ctx) => TextEdit | null

/** Run `op` on `doc` whose caret is marked by '^'; result with '^' at the new caret. */
function run(op: Op, doc: string): string | null {
  const caret = doc.indexOf('^')
  const text = doc.replace('^', '')
  const edit = op(text, { anchor: caret, head: caret }, ctx)
  if (!edit) return null
  const next = text.slice(0, edit.from) + edit.insert + text.slice(edit.to)
  const at = edit.selection.head
  expect(edit.selection.anchor).toBe(at)
  return next.slice(0, at) + '^' + next.slice(at)
}

const T = '| a | b |\n| --- | :-: |\n| c | d |'

describe('insertRow / deleteRow', () => {
  it('inserts a blank row with the neighbouring outer-pipe style', () => {
    expect(run((t, s, c) => insertRow(t, s, c, 2), '| a^ | b |\n| --- | :-: |\n| c | d |')).toBe(
      '| a | b |\n| --- | :-: |\n| ^ |  |\n| c | d |',
    )
  })

  it('appends at the end without outer pipes', () => {
    expect(run((t, s, c) => insertRow(t, s, c, 3), 'a | b^\n--- | ---\nc | d')).toBe(
      'a | b\n--- | ---\nc | d\n  | ^ ',
    )
  })

  it('refuses positions above the first body row or past the end', () => {
    for (const at of [0, 1, 4]) expect(run((t, s, c) => insertRow(t, s, c, at), '^' + T)).toBeNull()
  })

  it('deletes a body row (including the last one)', () => {
    expect(run((t, s, c) => deleteRow(t, s, c, 2), T.replace('c', 'c^'))).toBe(
      '| ^a | b |\n| --- | :-: |',
    )
    expect(
      run((t, s, c) => deleteRow(t, s, c, 2), '| a | b |\n| - | - |\n| c | d^ |\n| e | f |'),
    ).toBe('| a | b |\n| - | - |\n| e | ^f |')
  })

  it('refuses the header and separator rows', () => {
    expect(run((t, s, c) => deleteRow(t, s, c, 0), '^' + T)).toBeNull()
    expect(run((t, s, c) => deleteRow(t, s, c, 1), '^' + T)).toBeNull()
  })
})

describe('insertColumn / deleteColumn', () => {
  it('inserts a column, keeping existing alignments and adding ---', () => {
    expect(run((t, s, c) => insertColumn(t, s, c, 1), '^' + T)).toBe(
      '| a | ^ | b |\n| --- | --- | :-: |\n| c |  | d |',
    )
  })

  it('appends a column without outer pipes or spaced separator', () => {
    expect(run((t, s, c) => insertColumn(t, s, c, 2), 'a|b\n-|-\nc|d^')).toBe(
      'a|b|  \n-|-|---\nc|d| ^ ',
    )
  })

  it('handles ragged rows', () => {
    expect(run((t, s, c) => insertColumn(t, s, c, 2), '| a | b |\n| - | - |\n| c^ |')).toBe(
      '| a | b |  |\n| - | - | --- |\n| c | ^ |',
    )
  })

  it('deletes a column, keeping the other alignments', () => {
    expect(run((t, s, c) => deleteColumn(t, s, c, 0), '^' + T)).toBe('| ^b |\n| :-: |\n| d |')
  })

  it('keeps a pipe when the last-but-one column of a pipeless table goes', () => {
    expect(run((t, s, c) => deleteColumn(t, s, c, 1), 'a^ | b\n--- | ---\nc | d')).toBe(
      '|^a |\n|--- |\n|c |',
    )
  })

  it('refuses the last column and out-of-range columns', () => {
    expect(run((t, s, c) => deleteColumn(t, s, c, 0), '| a^ |\n| - |')).toBeNull()
    expect(run((t, s, c) => deleteColumn(t, s, c, 2), '^' + T)).toBeNull()
    expect(run((t, s, c) => insertColumn(t, s, c, 3), '^' + T)).toBeNull()
  })
})

describe('cell navigation', () => {
  it('nextCell moves right, then to the next row, skipping the separator', () => {
    expect(run(nextCell, '| a^ | b |\n| - | - |\n| c | d |')).toBe(
      '| a | ^b |\n| - | - |\n| c | d |',
    )
    expect(run(nextCell, '| a | b^ |\n| - | - |\n| c | d |')).toBe(
      '| a | b |\n| - | - |\n| ^c | d |',
    )
  })

  it('nextCell in the last cell appends a row', () => {
    expect(run(nextCell, T + '^')).toBe(T + '\n| ^ |  |')
  })

  it('prevCell moves left, back over the separator, and stays at the first cell', () => {
    expect(run(prevCell, '| a | b |\n| - | - |\n| ^c | d |')).toBe(
      '| a | ^b |\n| - | - |\n| c | d |',
    )
    expect(run(prevCell, '| a | b |\n| - | - |\n| c | d^ |')).toBe(
      '| a | b |\n| - | - |\n| ^c | d |',
    )
    expect(run(prevCell, '| a^ | b |\n| - | - |')).toBe('| ^a | b |\n| - | - |')
  })

  it('nextRowSameColumn moves down and appends at the end', () => {
    expect(run(nextRowSameColumn, '| a | b^ |\n| - | - |\n| c | d |')).toBe(
      '| a | b |\n| - | - |\n| c | ^d |',
    )
    expect(run(nextRowSameColumn, '| a | b |\n| - | - |\n| c | d^ |')).toBe(
      '| a | b |\n| - | - |\n| c | d |\n|  | ^ |',
    )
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
    expect(run(key('Tab'), '| a^ | b |\n| - | - |')).toBe('| a | ^b |\n| - | - |')
    expect(run(key('Shift-Tab'), '| a | b^ |\n| - | - |')).toBe('| ^a | b |\n| - | - |')
    expect(run(key('Enter'), '| a^ | b |\n| - | - |\n| c | d |')).toBe(
      '| a | b |\n| - | - |\n| ^c | d |',
    )
    expect(run(key('Enter'), 'not a table^')).toBeNull()
  })
})

describe('insertTable', () => {
  const table = '|  |  |  |\n| --- | --- | --- |\n|  |  |  |'

  it('replaces a blank line, caret in the first header cell', () => {
    expect(run(insertTable, 'x\n^\ny')).toBe('x\n| ^' + table.slice(2) + '\n\ny')
  })

  it('goes on its own line after a non-blank line', () => {
    expect(run(insertTable, 'te^xt')).toBe('text\n| ^' + table.slice(2))
  })

  it('is recognised as a table by the plugins', () => {
    const edit = insertTable('', { anchor: 0, head: 0 }, ctx)!
    expect(edit.insert).toBe(table)
    expect(run(nextCell, edit.insert.replace('|  |', '| ^ |'))).toContain('|  | ^ |')
  })

  it('does nothing inside a fence or a table', () => {
    expect(run(insertTable, '```\nco^de\n```')).toBeNull()
    expect(run(insertTable, T + '^')).toBeNull()
  })
})
