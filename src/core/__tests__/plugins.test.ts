import { describe, it, expect } from 'vitest'
import { headingsPlugin } from '../plugins/headings'
import {
  boldPlugin,
  italicPlugin,
  inlineCodePlugin,
  blockquotePlugin,
  hrPlugin,
} from '../plugins/inline'
import { wikiLinkPlugin } from '../plugins/wikiLink'
import { strikethroughPlugin } from '../plugins/strikethrough'
import { linkPlugin } from '../plugins/link'
import type { DecorateContext, DecorationSpan, LinkContext, Token } from '../types'

// ─── Test Helpers ─────────────────────────────────────────────────────────────

function createToken(type: string, raw: string, groups: string[]): Token {
  return { type, raw, groups }
}

const staticCtx = { renderInline: (t: string) => t }

/** A decorate context whose inline pass records (text, at) and returns a marker span. */
function decorateCtx(links: LinkContext = {}): DecorateContext & { inline: [string, number][] } {
  const inline: [string, number][] = []
  return {
    ...links,
    inline,
    decorateInline(text: string, at: number): DecorationSpan[] {
      inline.push([text, at])
      return []
    },
  }
}

// ─── Headings Plugin ──────────────────────────────────────────────────────────

describe('headingsPlugin', () => {
  for (const [type, raw, content] of [
    ['h1', '# Title', 'Title'],
    ['h2', '## Section', 'Section'],
    ['h3', '### Sub', 'Sub'],
  ] as const) {
    it(`decorates ${type}: line class, marker hidden, content inline`, () => {
      const ctx = decorateCtx()
      const prefix = raw.length - content.length
      expect(headingsPlugin.decorate!(createToken(type, raw, [content]), ctx)).toEqual([
        { kind: 'line', from: 0, to: 0, cls: `wn-${type}` },
        { kind: 'hide', from: 0, to: prefix },
      ])
      expect(ctx.inline).toEqual([[content, prefix]])
    })

    it(`renders ${type} HTML with punct and level class`, () => {
      const html = headingsPlugin.renderToHTML!(createToken(type, raw, [content]), staticCtx)
      expect(html).toBe(
        `<span class="wn-${type}"><span class="wn-punct">${raw.slice(0, raw.length - content.length)}</span><span class="wn-${type}-text">${content}</span></span>`,
      )
    })
  }

  it('falls through to default case for unknown token type in renderToHTML', () => {
    const token = createToken('unknown', 'some text', ['some text'])
    const html = headingsPlugin.renderToHTML!(token, staticCtx)
    expect(html).toContain('class="wn-h1"')
    expect(html).toContain('some text')
  })
})

// ─── Inline Plugins ───────────────────────────────────────────────────────────

describe('inline plugins', () => {
  it('bold/italic/strikethrough/inline-code hide their markers and mark the body', () => {
    const cases = [
      [boldPlugin, createToken('bold', '**bold**', ['bold']), 2, 'wn-bold'],
      [italicPlugin, createToken('italic', '*it*', ['it']), 1, 'wn-italic'],
      [
        strikethroughPlugin,
        createToken('strikethrough', '~~del~~', ['del']),
        2,
        'wn-strikethrough',
      ],
      [
        inlineCodePlugin,
        createToken('inline-code', '`x`', ['x']),
        1,
        'wn-inline-code wn-code-text',
      ],
    ] as const
    for (const [plugin, token, marker, cls] of cases) {
      const end = token.raw.length
      expect(plugin.decorate!(token, decorateCtx()), token.raw).toEqual([
        { kind: 'hide', from: 0, to: marker },
        { kind: 'mark', from: marker, to: end - marker, cls },
        { kind: 'hide', from: end - marker, to: end },
      ])
    }
  })

  it('reader HTML keeps the markers as punct spans', () => {
    expect(boldPlugin.renderToHTML!(createToken('bold', '**b**', ['b']), staticCtx)).toBe(
      '<span class="wn-bold"><span class="wn-punct">**</span>b<span class="wn-punct">**</span></span>',
    )
    expect(
      inlineCodePlugin.renderToHTML!(createToken('inline-code', '`<x>`', ['<x>']), staticCtx),
    ).toBe(
      '<span class="wn-inline-code"><span class="wn-punct">`</span><span class="wn-code-text">&lt;x&gt;</span><span class="wn-punct">`</span></span>',
    )
    expect(
      strikethroughPlugin.renderToHTML!(createToken('strikethrough', '~~d~~', ['d']), staticCtx),
    ).toContain('data-raw="~~d~~"')
  })

  it('falls back to empty content in renderToHTML when groups are empty', () => {
    for (const [plugin, type, raw] of [
      [boldPlugin, 'bold', '****'],
      [italicPlugin, 'italic', '**'],
      [inlineCodePlugin, 'inline-code', '``'],
      [strikethroughPlugin, 'strikethrough', '~~~~'],
    ] as const) {
      const html = plugin.renderToHTML!(createToken(type, raw, []), staticCtx)
      expect(html).toContain(`class="wn-${type}"`)
      expect(html).not.toContain('undefined')
    }
  })

  describe('blockquotePlugin', () => {
    it('decorates: line class, "> " hidden, content inline after it', () => {
      const ctx = decorateCtx()
      const token = createToken('blockquote', '> A wise quote', ['> ', 'A wise quote'])
      expect(blockquotePlugin.decorate!(token, ctx)).toEqual([
        { kind: 'line', from: 0, to: 0, cls: 'wn-blockquote' },
        { kind: 'hide', from: 0, to: 2 },
      ])
      expect(ctx.inline).toEqual([['A wise quote', 2]])
    })

    it('renders HTML through renderInline; empty content falls back to ""', () => {
      const token = createToken('blockquote', '> ', ['> '])
      const html = blockquotePlugin.renderToHTML!(token, staticCtx)
      expect(html).toBe(
        '<span class="wn-blockquote"><span class="wn-punct">&gt; </span><span class="wn-blockquote-text"></span></span>',
      )
    })
  })

  describe('hrPlugin', () => {
    it('is collapsed-only in the editor and a fixed span in the reader', () => {
      const token = createToken('hr', '---', [])
      expect(hrPlugin.decorate!(token, decorateCtx())).toEqual([
        { kind: 'line', from: 0, to: 0, inactiveCls: 'wn-hr' },
      ])
      expect(hrPlugin.renderToHTML!(token, staticCtx)).toBe('<span class="wn-hr">---</span>')
    })
  })
})

// ─── Wiki Link Plugin ─────────────────────────────────────────────────────────

describe('wikiLinkPlugin', () => {
  it('marks the display text with the root-absolute data-page, brackets hidden', () => {
    const token = createToken('wiki-link', '[[projects/acme]]', ['projects/acme'])
    expect(wikiLinkPlugin.decorate!(token, decorateCtx())).toEqual([
      { kind: 'hide', from: 0, to: 11 },
      {
        kind: 'mark',
        from: 11,
        to: 15,
        cls: 'wn-wiki-link',
        attrs: { 'data-page': 'projects/acme' },
      },
      { kind: 'hide', from: 15, to: 17 },
    ])
  })

  it('shows an explicit |label and hides the target', () => {
    const raw = '[[projects/acme|Client Portal]]'
    const token = createToken('wiki-link', raw, ['projects/acme|Client Portal'])
    const spans = wikiLinkPlugin.decorate!(token, decorateCtx())
    expect(spans[1]).toMatchObject({ kind: 'mark', from: 16, to: 29 })
    expect(raw.slice(16, 29)).toBe('Client Portal')
  })

  it('resolves relative targets under linkBase and flags missing pages', () => {
    const token = createToken('wiki-link', '[[beta]]', ['beta'])
    const spans = wikiLinkPlugin.decorate!(
      token,
      decorateCtx({ linkBase: 'alpha', pageExists: () => false }),
    )
    expect(spans[1]).toMatchObject({
      cls: 'wn-wiki-link wn-link-missing',
      attrs: { 'data-page': '/alpha/beta' },
    })
  })

  it('renders empty/unfoldable target as literal source on both surfaces', () => {
    const token = createToken('wiki-link', '[[]]', [])
    expect(wikiLinkPlugin.renderToHTML!(token, staticCtx)).toBe('[[]]')
    expect(wikiLinkPlugin.decorate!(token, decorateCtx())).toEqual([])
  })
})

// ─── Link Plugin ──────────────────────────────────────────────────────────────

describe('linkPlugin', () => {
  it('external http link: label marked with data-href + target, syntax hidden', () => {
    const raw = '[Example](https://example.com)'
    const token = createToken('link', raw, ['Example', 'https://example.com'])
    expect(linkPlugin.decorate!(token, decorateCtx())).toEqual([
      { kind: 'hide', from: 0, to: 1 },
      {
        kind: 'mark',
        from: 1,
        to: 8,
        cls: 'wn-link',
        attrs: { 'data-href': 'https://example.com', target: '_blank' },
      },
      { kind: 'hide', from: 8, to: raw.length },
    ])
    expect(linkPlugin.renderToHTML!(token, staticCtx)).toContain(
      'target="_blank" rel="noopener noreferrer nofollow"',
    )
  })

  it('internal link: wiki-link class and the raw target as data-page', () => {
    const token = createToken('link', '[Projects](projects/acme)', ['Projects', 'projects/acme'])
    expect(linkPlugin.decorate!(token, decorateCtx())[1]).toMatchObject({
      cls: 'wn-wiki-link',
      attrs: { 'data-page': 'projects/acme' },
    })
    expect(linkPlugin.renderToHTML!(token, staticCtx)).toContain('href="/projects/acme"')
  })

  it('protocol-relative URLs stay literal source (origin-escape policy)', () => {
    const raw = '[CDN](//cdn.example.com/lib.js)'
    const token = createToken('link', raw, ['CDN', '//cdn.example.com/lib.js'])
    expect(linkPlugin.decorate!(token, decorateCtx())).toEqual([])
    expect(linkPlugin.renderToHTML!(token, staticCtx)).toBe(raw)
  })

  it('falls back to empty string when groups is empty (renderToHTML)', () => {
    const token = createToken('link', '[]()', [])
    expect(linkPlugin.renderToHTML!(token, staticCtx)).not.toContain('undefined')
  })
})
