import { describe, it, expect } from 'vitest'
import { editFromText, minimalChange } from '../text-edit'

const apply = (old: string, c: { from: number; to: number; insert: string }): string =>
  old.slice(0, c.from) + c.insert + old.slice(c.to)

describe('minimalChange', () => {
  it('replaces only the differing middle', () => {
    expect(minimalChange('hello world', 'hello brave world')).toEqual({
      from: 6,
      to: 6,
      insert: 'brave ',
    })
  })

  it('handles deletion, identical and empty inputs', () => {
    expect(minimalChange('abcdef', 'abef')).toEqual({ from: 2, to: 4, insert: '' })
    expect(minimalChange('same', 'same')).toEqual({ from: 4, to: 4, insert: '' })
    expect(minimalChange('', 'new')).toEqual({ from: 0, to: 0, insert: 'new' })
    expect(minimalChange('old', '')).toEqual({ from: 0, to: 3, insert: '' })
  })

  it('does not let prefix and suffix overlap on repeated text', () => {
    const c = minimalChange('aaa', 'aaaa')
    expect(c.to).toBeGreaterThanOrEqual(c.from)
    expect(apply('aaa', c)).toBe('aaaa')
  })

  it('never splits a surrogate pair at either boundary', () => {
    // 😀 = \uD83D\uDE00, 😁 = \uD83D\uDE01 share the high surrogate
    const prefix = minimalChange('x😀y', 'x😁y')
    expect(prefix).toEqual({ from: 1, to: 3, insert: '😁' })
    // Pairs sharing only the low surrogate: the suffix must stop before it
    const suffix = minimalChange('a\uD83C\uDE02b', 'a\uD83D\uDE02b')
    expect(suffix).toEqual({ from: 1, to: 3, insert: '\uD83D\uDE02' })
  })

  it('round-trips arbitrary edits', () => {
    const cases: [string, string][] = [
      ['- milk\n- eggs', '  - milk\n- eggs'],
      ['| a |\n| - |', '| a |  |\n| - | --- |'],
      ['abc', 'xyz'],
    ]
    for (const [a, b] of cases) expect(apply(a, minimalChange(a, b))).toBe(b)
  })
})

describe('editFromText', () => {
  it('carries the selection with the minimal change', () => {
    expect(editFromText('ab', 'a*b', { anchor: 2, head: 3 })).toEqual({
      from: 1,
      to: 1,
      insert: '*',
      selection: { anchor: 2, head: 3 },
    })
  })
})
