import { describe, it, expect } from 'vitest'
import { imagePlugin } from '../plugins/image'
import { scanInline } from '../tokenizer'
import { defaultPlugins } from '../plugins/defaults'
import type { DecorateContext, Token } from '../types'

const decorateCtx: DecorateContext = { decorateInline: () => [] }

function token(src: string): Token {
  const m = src.match(imagePlugin.tokens[0].pattern)!
  return { type: 'image', raw: m[0], groups: m.slice(1).map((g) => g ?? '') }
}

describe('imagePlugin tokenization', () => {
  it('captures alt and src', () => {
    const m = 'x ![Diagram](/assets/d.png) y'.match(imagePlugin.tokens[0].pattern)
    expect(m).not.toBeNull()
    expect(m![0]).toBe('![Diagram](/assets/d.png)')
    expect(m![1]).toBe('Diagram')
    expect(m![2]).toBe('/assets/d.png')
  })

  it('allows empty alt, requires src without whitespace', () => {
    expect('![](/a.png)'.match(imagePlugin.tokens[0].pattern)).not.toBeNull()
    expect('![a](has space.png)'.match(imagePlugin.tokens[0].pattern)).toBeNull()
  })

  it('binds before linkPlugin at scan position 0 (ordering holds)', () => {
    const defs = defaultPlugins.flatMap((p) => p.tokens)
    const tokens = scanInline('see ![a](/i.png) here', defs)
    expect(tokens.map((t) => t.type)).toEqual(['text', 'image', 'text'])
  })

  it('loses to linkPlugin for linked images (known degradation)', () => {
    const defs = defaultPlugins.flatMap((p) => p.tokens)
    const types = scanInline('[![a](/i.png)](/p)', defs).map((t) => t.type)
    expect(types).toContain('link')
    expect(types).not.toContain('image')
  })
})

describe('imagePlugin decorate (editor)', () => {
  it('hides the source and shows the picture as an image widget', () => {
    expect(imagePlugin.decorate!(token('![alt](/a.png)'), decorateCtx)).toEqual([
      { kind: 'hide', from: 0, to: 14 },
      { kind: 'widget', from: 14, to: 14, widget: { type: 'image', src: '/a.png', alt: 'alt' } },
    ])
  })

  it('unsafe src stays literal source (no spans)', () => {
    const raw = '![a](javascript:alert1)' // no ')' inside — token captures whole
    expect(imagePlugin.decorate!(token(raw), decorateCtx)).toEqual([])
  })
})

describe('imagePlugin static rendering', () => {
  const ctx = { renderInline: (t: string) => t }

  it('emits punct spans followed by a real <img>', () => {
    const html = imagePlugin.renderToHTML!(token('![alt](/a.png)'), ctx)
    expect(html).toContain('<img class="wn-image-img" src="/a.png" alt="alt"')
    expect(html).toContain('<span class="wn-punct">![</span>')
    expect(html).toContain('<span class="wn-image-src">/a.png</span>')
  })

  it('attribute-breakout payload cannot open a new attribute', () => {
    // The exact B4 vector: src = x"onerror="y  (matched by [^)\s]+)
    const html = imagePlugin.renderToHTML!(token('![a](x"onerror="y)'), ctx)
    expect(html).toContain('<img') // still on-origin → renders
    expect(html).not.toMatch(/<img[^>]*"\s+onerror=/)
    expect(html).toContain('src="x&quot;onerror=&quot;y"')
  })

  it('escapes alt text in text and attribute positions', () => {
    const html = imagePlugin.renderToHTML!(token('![<b>&](/a.png)'), ctx)
    expect(html).toContain('<span class="wn-image-alt">&lt;b&gt;&amp;</span>')
    expect(html).toContain('alt="&lt;b&gt;&amp;"')
  })

  it.each([
    '![a](data:texthtml,<svg>)',
    '![a](mailto:x@y.z)',
    '![a](\\evil.com\\x.png)',
    '![a](//evil.test/x.png)',
  ])('unsafe src %s stays escaped literal', (src) => {
    const html = imagePlugin.renderToHTML!(token(src), ctx)
    expect(html).not.toContain('<img')
    expect(html).toContain('![a](') // the token source stays visible, escaped
  })
})
