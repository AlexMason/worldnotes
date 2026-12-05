// @vitest-environment happy-dom

// Plugin `decorate()` + walker, and span-level parity with the reader: for a
// collapsed document, what the editor SHOWS (source minus hidden ranges, with
// replace widgets' text swapped in) must equal the reader's textContent minus
// the nodes reader CSS hides. Tree shape is not compared — CM6 has no tree.

import { describe, it, expect } from 'vitest'
import { decorateDocument } from '../decorate'
import type { PlacedSpan } from '../decorate'
import { buildDocument } from '../document'
import { renderDocModelToHTML } from '../static-renderer'
import { defaultPlugins } from '../plugins/defaults'
import type { LinkContext } from '../types'

function collapsedText(text: string, links: LinkContext = {}): string {
  const edits = decorateDocument(text, defaultPlugins, links)
    .spans.filter((s) => s.kind === 'hide' || s.kind === 'replace')
    .sort((a, b) => b.from - a.from)
  let out = text
  for (const s of edits) {
    const shown = s.kind === 'replace' && s.widget?.type === 'text' ? s.widget.text : ''
    out = out.slice(0, s.from) + shown + out.slice(s.to)
  }
  return out
}

function readerHost(text: string, links: LinkContext = {}): HTMLElement {
  const host = document.createElement('div')
  host.innerHTML = renderDocModelToHTML(buildDocument(text, defaultPlugins), defaultPlugins, links)
  return host
}

function readerText(text: string, links: LinkContext = {}): string {
  const host = readerHost(text, links)
  host
    .querySelectorAll('.wn-punct, .wn-image-alt, .wn-image-src, .wn-table-edge')
    .forEach((n) => n.remove())
  return Array.from(host.querySelectorAll('[data-line]'))
    .map((l) => l.textContent ?? '')
    .join('\n')
}

const linkMarks = (spans: PlacedSpan[]) =>
  spans.filter((s) => s.kind === 'mark' && /\bwn-(wiki-)?link\b/.test(s.cls ?? ''))

const CORPUS = [
  '# Heading one',
  '## Heading **two** with `code`',
  'Some **bold**, *italic*, ~~struck~~, <u>under</u> and `code`.',
  '> a quoted **line** with <u>u</u>',
  '- plain item',
  '  - indented item with [[Some/Page]]',
  '1. ordered item',
  'link [Example](https://example.com) and [us](mailto:a@b.c) and [home](about/me) and [top](#top)',
  'image ![Diagram](https://x.test/a.png) inline',
  'wiki [[projects/acme|Client Portal]] and [[plain-page]] and [[/rooted]]',
  'unsafe [nope](javascript:alert(1)) and ![a](data:text/html,x) and [[ ]]',
  '```js',
  'const **not-bold** = [[nope]]',
  '```',
  '| Name | **Role** | Notes |',
  '|:---|:---:|---:|',
  '| Ann | [[team/ann]] | |',
  '| Bob || x <u>y</u> |',
  'a | b',
  '---|---',
  'c | d',
].join('\n')

describe('decorate ↔ reader parity', () => {
  it.each<[string, LinkContext]>([
    ['root, unknown existence', {}],
    ['linkBase alpha, every page missing', { linkBase: 'alpha', pageExists: () => false }],
  ])('collapsed text equals reader text per line (%s)', (_name, links) => {
    expect(collapsedText(CORPUS, links).split('\n')).toEqual(readerText(CORPUS, links).split('\n'))
  })

  it('link marks carry the reader anchors’ classes and data-page, in order', () => {
    const links: LinkContext = {
      linkBase: 'alpha',
      pageExists: (slug) => slug !== 'alpha/plain-page',
    }
    const host = readerHost(CORPUS, links)
    const anchors = Array.from(host.querySelectorAll<HTMLAnchorElement>('a'))
    const marks = linkMarks(decorateDocument(CORPUS, defaultPlugins, links).spans)
    expect(marks.map((m) => m.cls)).toEqual(anchors.map((a) => a.className))
    expect(marks.map((m) => m.attrs?.['data-page'] ?? null)).toEqual(
      anchors.map((a) => a.getAttribute('data-page')),
    )
    expect(marks.map((m) => m.cls)).toContain('wn-wiki-link wn-link-missing')
  })
})

describe('decorateDocument walker', () => {
  it('heading: line class, hidden marker, inline spans at absolute offsets', () => {
    const { spans } = decorateDocument('# A **b**', defaultPlugins)
    expect(spans).toContainEqual(expect.objectContaining({ kind: 'line', cls: 'wn-h1', from: 0 }))
    expect(spans).toContainEqual(expect.objectContaining({ kind: 'hide', from: 0, to: 2 }))
    expect(spans).toContainEqual(expect.objectContaining({ kind: 'hide', from: 4, to: 6 }))
    expect(spans).toContainEqual(expect.objectContaining({ kind: 'hide', from: 7, to: 9 }))
  })

  it('offsets and line indices are absolute across lines', () => {
    const { spans, lineStarts } = decorateDocument('x\n**b**', defaultPlugins)
    expect(lineStarts).toEqual([0, 2])
    expect(spans).toContainEqual(expect.objectContaining({ kind: 'hide', from: 2, to: 4, line: 1 }))
  })

  it('verbatim fence lines get region classes but no inline spans', () => {
    const { spans } = decorateDocument('```\n**x**\n```', defaultPlugins)
    expect(spans.every((s) => s.kind === 'line')).toBe(true)
    expect(spans.find((s) => s.line === 1)?.cls).toContain('wn-code-line')
    expect(spans.find((s) => s.line === 0)?.cls).toContain('wn-region-first')
    expect(spans.find((s) => s.line === 2)?.cls).toContain('wn-region-last')
  })

  it('memoises on document + plugins + link context', () => {
    const a = decorateDocument('**x**', defaultPlugins)
    expect(decorateDocument('**x**', defaultPlugins)).toBe(a)
    expect(decorateDocument('**x**', defaultPlugins, { linkBase: 'alpha' })).not.toBe(a)
    expect(decorateDocument('**y**', defaultPlugins)).not.toBe(a)
  })
})

describe('plugin decorate', () => {
  it('underline hides both tags and marks the body', () => {
    const { spans } = decorateDocument('<u>hi</u>', defaultPlugins)
    expect(spans).toEqual([
      expect.objectContaining({ kind: 'hide', from: 0, to: 3 }),
      expect.objectContaining({ kind: 'mark', from: 3, to: 5, cls: 'wn-underline' }),
      expect.objectContaining({ kind: 'hide', from: 5, to: 9 }),
    ])
  })

  it('bullet marker becomes a • text widget; ordered marker stays as typed', () => {
    const bullet = decorateDocument('- a', defaultPlugins).spans[0]
    expect(bullet).toMatchObject({
      kind: 'replace',
      from: 0,
      to: 2,
      widget: { type: 'text', text: '• ', cls: 'wn-list-item-marker' },
    })
    expect(decorateDocument('1. a', defaultPlugins).spans[0]).toMatchObject({
      kind: 'mark',
      from: 0,
      to: 3,
      cls: 'wn-list-item-marker',
    })
  })

  it('wiki link resolves against linkBase and marks missing targets', () => {
    const text = '[[beta|B]]'
    const [mark] = linkMarks(
      decorateDocument(text, defaultPlugins, { linkBase: 'alpha', pageExists: () => false }).spans,
    )
    expect(text.slice(mark!.from, mark!.to)).toBe('B')
    expect(mark!.attrs).toEqual({ 'data-page': '/alpha/beta' })
    expect(mark!.cls).toBe('wn-wiki-link wn-link-missing')
  })

  it('internal markdown links get the missing class; external ones data-href', () => {
    const spans = linkMarks(
      decorateDocument('[a](/gone) [b](https://x.test)', defaultPlugins, {
        pageExists: () => false,
      }).spans,
    )
    expect(spans[0]).toMatchObject({
      cls: 'wn-wiki-link wn-link-missing',
      attrs: { 'data-page': '/gone' },
    })
    expect(spans[1]).toMatchObject({
      cls: 'wn-link',
      attrs: { 'data-href': 'https://x.test', target: '_blank' },
    })
  })

  it('unsafe links and images stay literal source (no spans)', () => {
    expect(decorateDocument('[x](javascript:alert(1))', defaultPlugins).spans).toEqual([])
    expect(decorateDocument('![a](javascript:x)', defaultPlugins).spans).toEqual([])
    expect(decorateDocument('[[ ]]', defaultPlugins).spans).toEqual([])
  })

  it('safe image hides its source and adds an image widget at the end', () => {
    const text = '![a](https://x.test/a.png)'
    expect(decorateDocument(text, defaultPlugins).spans).toEqual([
      expect.objectContaining({ kind: 'hide', from: 0, to: text.length }),
      expect.objectContaining({
        kind: 'widget',
        from: text.length,
        widget: { type: 'image', src: 'https://x.test/a.png', alt: 'a' },
      }),
    ])
  })

  it('hr styling is collapsed-only', () => {
    const { spans } = decorateDocument('---', defaultPlugins)
    expect(spans).toEqual([expect.objectContaining({ kind: 'line', inactiveCls: 'wn-hr' })])
    expect(spans[0]!.cls).toBeUndefined()
  })
})

describe('table decorate', () => {
  const TABLE = '| Name | Description |\n|:-:|--:|\n| a || '

  it('cells are marks with alignment classes and proportional widths', () => {
    const { spans } = decorateDocument('| aaaaaaaa | bb |\n|:-:|--:|', defaultPlugins)
    const cells = spans.filter((s) => s.kind === 'mark' && s.cls?.startsWith('wn-table-cell'))
    expect(cells.map((c) => c.cls)).toEqual([
      'wn-table-cell wn-align-center',
      'wn-table-cell wn-align-right',
    ])
    expect(cells.map((c) => c.attrs?.style)).toEqual(['width:80%', 'width:20%'])
  })

  it('narrow columns are floored at 8% and widths renormalise to 100%', () => {
    const { spans } = decorateDocument(`| ${'x'.repeat(98)} | y |\n|---|---|`, defaultPlugins)
    const widths = spans
      .filter((s) => s.kind === 'mark' && s.attrs?.style)
      .map((s) => parseFloat(s.attrs!.style!.slice('width:'.length)))
    expect(widths[1]).toBe(8)
    expect(widths[0]).toBe(92)
  })

  it('pipes and outer edges hide (zero-width wn-table-pipe while active); an empty cell gets a same-width spacer widget', () => {
    const { spans } = decorateDocument(TABLE, defaultPlugins)
    const row2 = spans.filter((s) => s.line === 2)
    const rowStart = TABLE.lastIndexOf('\n') + 1
    const pipes = [...'| a || '].flatMap((c, i) => (c === '|' ? [rowStart + i] : []))
    for (const p of pipes) {
      expect(row2).toContainEqual({
        kind: 'hide',
        from: p,
        to: p + 1,
        line: 2,
        activeCls: 'wn-table-pipe',
      })
    }
    // The trailing outer edge (one space) is a pipe span too.
    expect(row2).toContainEqual(
      expect.objectContaining({ kind: 'hide', from: TABLE.length - 1, activeCls: 'wn-table-pipe' }),
    )
    const spacer = row2.find((s) => s.kind === 'widget')
    const header = spans.filter((s) => s.line === 0 && s.kind === 'mark')
    expect(spacer).toMatchObject({ from: pipes[2], widget: { type: 'cell-spacer' } })
    const width = spacer?.widget?.type === 'cell-spacer' ? spacer.widget.width : null
    expect(`width:${width}`).toBe(header[1]!.attrs!.style)
  })

  it('header line class and a collapsed-only separator class', () => {
    const { spans } = decorateDocument(TABLE, defaultPlugins)
    const line = (i: number) => spans.find((s) => s.kind === 'line' && s.line === i)
    expect(line(0)?.cls).toContain('wn-table-head')
    expect(line(1)).toMatchObject({ inactiveCls: 'wn-table-sep-collapsed' })
    expect(line(1)?.cls).toContain('wn-table-sep')
  })

  it('cell content gets inline spans', () => {
    const text = '| **b** |\n|---|'
    expect(decorateDocument(text, defaultPlugins).spans).toContainEqual(
      expect.objectContaining({ kind: 'mark', from: 4, to: 5, cls: 'wn-bold' }),
    )
  })
})
