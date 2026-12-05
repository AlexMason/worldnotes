// @vitest-environment happy-dom

import { describe, it, expect, beforeEach } from 'vitest'
import { createEditorDOM, insertSiteBands } from '../editor-dom'

// ─── Helpers ───────────────────────────────────────────────────────────────────

function getInjectedStyle(): HTMLStyleElement | null {
  return document.querySelector('#worldnotes-styles')
}

function getStyleText(): string {
  const style = getInjectedStyle()
  return style?.textContent ?? ''
}

// ─── Design tokens (Task 1) ────────────────────────────────────────────────────

describe('DEFAULT_TOKENS (--wn-* CSS custom properties)', () => {
  let container: HTMLElement

  beforeEach(() => {
    // Clean up any previously-injected style from other tests
    const existing = document.getElementById('worldnotes-styles')
    if (existing) existing.remove()

    container = document.createElement('div')
    document.body.appendChild(container)
  })

  it('injects CSS that defines --wn-color-bg token scoped to .wn-root', () => {
    createEditorDOM(container)
    const text = getStyleText()

    expect(text).toContain('.wn-root')
    expect(text).toContain('--wn-color-bg')
  })

  it('injects CSS that defines color tokens (surface, fg, accent, border)', () => {
    createEditorDOM(container)
    const text = getStyleText()

    expect(text).toContain('--wn-color-surface')
    expect(text).toContain('--wn-color-fg')
    expect(text).toContain('--wn-color-accent')
    expect(text).toContain('--wn-color-border')
  })

  it('injects CSS that defines heading color tokens (h1, h2, h3)', () => {
    createEditorDOM(container)
    const text = getStyleText()

    expect(text).toContain('--wn-color-heading-h1')
    expect(text).toContain('--wn-color-heading-h2')
    expect(text).toContain('--wn-color-heading-h3')
  })

  it('injects CSS that defines typography tokens', () => {
    createEditorDOM(container)
    const text = getStyleText()

    expect(text).toContain('--wn-font-family')
    expect(text).toContain('--wn-font-mono')
    expect(text).toContain('--wn-font-size-body')
    expect(text).toContain('--wn-line-height')
  })

  it('injects CSS that defines spacing tokens', () => {
    createEditorDOM(container)
    const text = getStyleText()

    expect(text).toContain('--wn-padding-editor-y')
    expect(text).toContain('--wn-padding-editor-x')
    expect(text).toContain('--wn-block-padding-left')
    expect(text).toContain('--wn-gap-breadcrumb')
  })

  it('injects CSS that defines radius tokens', () => {
    createEditorDOM(container)
    const text = getStyleText()

    expect(text).toContain('--wn-radius-code')
  })

  it('injects CSS that defines misc tokens (caret, bold weight)', () => {
    createEditorDOM(container)
    const text = getStyleText()

    expect(text).toContain('--wn-caret-color')
    expect(text).toContain('--wn-font-weight-bold')
  })

  it('DEFAULT_TOKENS groups tokens by category with comment headers', () => {
    createEditorDOM(container)
    const text = getStyleText()

    // Category comment headers should exist in the token section
    expect(text).toMatch(/Colors/i)
    expect(text).toMatch(/Typography/i)
    expect(text).toMatch(/Spacing/i)
    expect(text).toMatch(/Radii/i)
  })
})

// ─── Token-driven stylesheet (Task 2) ──────────────────────────────────────────

describe('DEFAULT_CSS (var(--wn-*) references)', () => {
  let container: HTMLElement

  beforeEach(() => {
    const existing = document.getElementById('worldnotes-styles')
    if (existing) existing.remove()

    container = document.createElement('div')
    document.body.appendChild(container)
  })

  it('uses var(--wn-color-bg) for .wn-root background', () => {
    createEditorDOM(container)
    const text = getStyleText()

    // var() usage (not just token definition)
    expect(text).toContain('var(--wn-color-bg')
  })

  it('uses var() references for typography values on .wn-editor', () => {
    createEditorDOM(container)
    const text = getStyleText()

    expect(text).toContain('var(--wn-font-mono')
    expect(text).toContain('var(--wn-font-size-body')
    expect(text).toContain('var(--wn-line-height')
  })

  it('uses var() references for heading font sizes', () => {
    createEditorDOM(container)
    const text = getStyleText()

    expect(text).toContain('var(--wn-font-size-h1')
    expect(text).toContain('var(--wn-font-size-h2')
    expect(text).toContain('var(--wn-font-size-h3')
  })

  it('uses var() references for spacing on .wn-editor-wrap', () => {
    createEditorDOM(container)
    const text = getStyleText()

    expect(text).toContain('var(--wn-padding-editor-y')
    expect(text).toContain('var(--wn-padding-editor-x')
  })

  it('uses var() references for color properties on headings', () => {
    createEditorDOM(container)
    const text = getStyleText()

    expect(text).toContain('var(--wn-color-heading-h1')
    expect(text).toContain('var(--wn-color-heading-h2')
    expect(text).toContain('var(--wn-color-heading-h3')
  })

  it('uses var() references for wiki link colors', () => {
    createEditorDOM(container)
    const text = getStyleText()

    expect(text).toContain('var(--wn-color-wiki-link')
  })

  it('uses var(--wn-caret-color) on .wn-editor', () => {
    createEditorDOM(container)
    const text = getStyleText()

    expect(text).toContain('var(--wn-caret-color')
  })

  it('uses var(--wn-transition-color) for transitions', () => {
    createEditorDOM(container)
    const text = getStyleText()

    expect(text).toContain('var(--wn-transition-color')
  })

  it('preserves all wn-* class selectors unchanged', () => {
    createEditorDOM(container)
    const text = getStyleText()

    // All existing class selectors must remain
    expect(text).toContain('.wn-root')
    expect(text).toContain('.wn-header')
    expect(text).toContain('.wn-actions')
    expect(text).toContain('.wn-breadcrumb')
    expect(text).toContain('.wn-crumb')
    expect(text).toContain('.wn-crumb--active')
    expect(text).toContain('.wn-crumb-sep')
    expect(text).toContain('.wn-editor-wrap')
    expect(text).toContain('.wn-editor')
    expect(text).toContain('.wn-placeholder')
    expect(text).toContain('.wn-punct')
    expect(text).toContain('.wn-h1')
    expect(text).toContain('.wn-h2')
    expect(text).toContain('.wn-h3')
    expect(text).toContain('.wn-bold')
    expect(text).toContain('.wn-italic')
    expect(text).toContain('.wn-inline-code')
    expect(text).toContain('.wn-code-text')
    expect(text).toContain('.wn-blockquote')
    expect(text).toContain('.wn-hr')
    expect(text).toContain('.wn-wiki-link')
    expect(text).toContain('.wn-strikethrough')
    expect(text).toContain('.wn-underline')
    expect(text).toContain('.wn-link')
    expect(text).toContain('.wn-header')
    expect(text).toContain('.wn-body')
    expect(text).toContain('.wn-footer')
    expect(text).toContain('.wn-left-sidepanel')
    expect(text).toContain('.wn-right-sidepanel')
    expect(text).toContain('.wn-overlay')
    expect(text).toContain('.wn-toolbar')
  })

  it('ships no rules for the retired contenteditable DOM', () => {
    createEditorDOM(container)
    const text = getStyleText()

    expect(text).not.toContain('.wn-remote-cursor')
    expect(text).not.toContain('[data-expanded]')
  })
})

// ─── Theme option (Plan 04-02) ────────────────────────────────────────────────

describe('createEditorDOM theme option', () => {
  let container: HTMLElement

  beforeEach(() => {
    const existing = document.getElementById('worldnotes-styles')
    if (existing) existing.remove()

    container = document.createElement('div')
    document.body.appendChild(container)
  })

  it('uses DEFAULT_CSS when theme is not provided (backward compatible)', () => {
    createEditorDOM(container)
    const text = getStyleText()

    expect(text).toContain('.wn-root')
    expect(text).toContain('var(--wn-color-bg')
  })

  it('uses provided theme CSS instead of DEFAULT_CSS when theme is passed', () => {
    const customTheme = '.my-custom-class { color: red; background: blue; }'
    createEditorDOM(container, customTheme)
    const text = getStyleText()

    expect(text).toBe(customTheme)
    expect(text).not.toContain('.wn-root')
    expect(text).not.toContain('var(--wn-color-bg')
  })

  it('replaces existing style content when theme is provided and style already injected', () => {
    // First call without theme — injects DEFAULT_CSS
    createEditorDOM(container)
    const firstText = getStyleText()
    expect(firstText).toContain('.wn-root')

    // Second call with theme — should replace existing style
    const customTheme = '.overridden { color: green; }'
    createEditorDOM(container, customTheme)
    const secondText = getStyleText()

    expect(secondText).toBe(customTheme)
    expect(secondText).not.toContain('.wn-root')
  })

  it('does NOT replace style content when no theme is provided and style already exists', () => {
    createEditorDOM(container)
    const firstText = getStyleText()

    // Second call without theme — should leave DEFAULT_CSS intact
    createEditorDOM(container)
    const secondText = getStyleText()

    expect(secondText).toBe(firstText)
    expect(secondText).toContain('.wn-root')
  })
})

// ─── Theme append layer ────────────────────────────────────────────────────────

describe('createEditorDOM themeAppend option', () => {
  let container: HTMLElement

  beforeEach(() => {
    document.getElementById('worldnotes-styles')?.remove()
    document.getElementById('worldnotes-theme')?.remove()
    container = document.createElement('div')
    document.body.appendChild(container)
  })

  const themeEl = () => document.getElementById('worldnotes-theme')

  it('keeps the default stylesheet and appends the theme right after it', () => {
    createEditorDOM(container, undefined, '.wn-root { --wn-color-bg: #000; }')
    expect(getStyleText()).toContain('var(--wn-color-bg')
    expect(themeEl()?.textContent).toBe('.wn-root { --wn-color-bg: #000; }')
    // Cascade order: base sheet first, theme immediately after.
    expect(getInjectedStyle()?.nextElementSibling).toBe(themeEl())
  })

  it('carries the CM6 layout in the base sheet, so the theme sheet comes after it', () => {
    createEditorDOM(container, undefined, 'a{}')
    expect(getStyleText()).toContain('.wn-cm-host .cm-line')
    expect(getInjectedStyle()?.nextElementSibling).toBe(themeEl())
  })

  it('stays directly after the base sheet even when other head nodes follow it', () => {
    createEditorDOM(container)
    document.head.appendChild(document.createElement('style'))
    createEditorDOM(container, undefined, 'a{}')
    expect(getInjectedStyle()?.nextElementSibling).toBe(themeEl())
  })

  it('treats the CSS as text, never markup', () => {
    createEditorDOM(container, undefined, '</style><script>window.__pwned = 1</script>')
    expect(themeEl()?.textContent).toBe('</style><script>window.__pwned = 1</script>')
    expect(document.querySelector('script')).toBeNull()
  })

  it('updates in place, leaves an existing theme alone for undefined, removes it for empty', () => {
    createEditorDOM(container, undefined, 'a{}')
    createEditorDOM(container, undefined, 'b{}')
    expect(document.querySelectorAll('#worldnotes-theme')).toHaveLength(1)
    expect(themeEl()?.textContent).toBe('b{}')

    createEditorDOM(container)
    expect(themeEl()?.textContent).toBe('b{}')

    createEditorDOM(container, undefined, '')
    expect(themeEl()).toBeNull()
  })

  it('layers over a replaced base theme too', () => {
    createEditorDOM(container, '.custom{}', 'a{}')
    expect(getStyleText()).toBe('.custom{}')
    expect(themeEl()?.textContent).toBe('a{}')
  })
})

// ─── Toolbar slot (Plan 05-01 Task 1) ──────────────────────────────────────────

describe('wn-toolbar slot', () => {
  let container: HTMLElement

  beforeEach(() => {
    const existing = document.getElementById('worldnotes-styles')
    if (existing) existing.remove()

    container = document.createElement('div')
    document.body.appendChild(container)
  })

  it('createEditorDOM returns toolbar field — a div with class "wn-toolbar"', () => {
    const dom = createEditorDOM(container)

    expect(dom.toolbar).toBeDefined()
    expect(dom.toolbar).toBeInstanceOf(HTMLDivElement)
    expect(dom.toolbar.className).toBe('wn-toolbar')
  })

  it('toolbar div is positioned between header and body in DOM order', () => {
    const dom = createEditorDOM(container)

    const children = Array.from(container.children)
    expect(children).toHaveLength(4) // header, toolbar, body, footer

    const toolbarIndex = children.indexOf(dom.toolbar)
    const bodyIndex = children.indexOf(dom.body)

    expect(toolbarIndex).toBe(1)
    expect(bodyIndex).toBe(2)
  })

  it('toolbar div has zero height when empty', () => {
    const dom = createEditorDOM(container)

    // An empty flex container with no content should have offsetHeight === 0
    expect(dom.toolbar.children.length).toBe(0)
    expect(dom.toolbar.offsetHeight).toBe(0)
  })

  it('.wn-toolbar CSS rule is present in injected stylesheet', () => {
    createEditorDOM(container)
    const text = getStyleText()

    expect(text).toContain('.wn-toolbar')
  })
})

// ─── New UI slots (header, body, sidepanels, footer) ───────────────────────────

describe('new UI slots (header, body, sidepanels, footer)', () => {
  let container: HTMLElement

  beforeEach(() => {
    const existing = document.getElementById('worldnotes-styles')
    if (existing) existing.remove()

    container = document.createElement('div')
    document.body.appendChild(container)
  })

  it('createEditorDOM returns header, body, footer, leftSidepanel, rightSidepanel', () => {
    const dom = createEditorDOM(container)

    expect(dom.header).toBeDefined()
    expect(dom.header).toBeInstanceOf(HTMLDivElement)
    expect(dom.header.className).toBe('wn-header')

    expect(dom.body).toBeDefined()
    expect(dom.body).toBeInstanceOf(HTMLDivElement)
    expect(dom.body.className).toBe('wn-body')

    expect(dom.footer).toBeDefined()
    expect(dom.footer).toBeInstanceOf(HTMLDivElement)
    expect(dom.footer.className).toBe('wn-footer')

    expect(dom.leftSidepanel).toBeDefined()
    expect(dom.leftSidepanel).toBeInstanceOf(HTMLDivElement)
    expect(dom.leftSidepanel.className).toBe('wn-left-sidepanel')

    expect(dom.rightSidepanel).toBeDefined()
    expect(dom.rightSidepanel).toBeInstanceOf(HTMLDivElement)
    expect(dom.rightSidepanel.className).toBe('wn-right-sidepanel')
  })

  it('.wn-root children are ordered: header, toolbar, body, footer', () => {
    const dom = createEditorDOM(container)

    const children = Array.from(container.children)
    expect(children).toHaveLength(4)

    expect(children[0]).toBe(dom.header)
    expect(children[1]).toBe(dom.toolbar)
    expect(children[2]).toBe(dom.body)
    expect(children[3]).toBe(dom.footer)
  })

  it('.wn-header contains breadcrumb and site nav; nav holds menu + actions', () => {
    const dom = createEditorDOM(container)

    const headerChildren = Array.from(dom.header.children)
    expect(headerChildren).toHaveLength(2)
    expect(headerChildren[0]).toBe(dom.breadcrumb)
    expect(headerChildren[1]).toBe(dom.nav)

    const navChildren = Array.from(dom.nav.children)
    expect(navChildren).toHaveLength(2)
    expect(navChildren[0]).toBe(dom.menu) // <details> wrapping ONLY its summary
    expect(navChildren[1]).toBe(dom.actions)
    expect(dom.menu.tagName).toBe('DETAILS')
    expect(dom.menu.children).toHaveLength(1)
    expect(dom.menu.children[0]!.tagName).toBe('SUMMARY')
    expect(dom.nav.getAttribute('aria-label')).toBe('Site')
  })

  it('.wn-body contains left-sidepanel, editor-wrap, right-sidepanel in order', () => {
    const dom = createEditorDOM(container)

    const bodyChildren = Array.from(dom.body.children)
    expect(bodyChildren).toHaveLength(3)

    expect(bodyChildren[0]).toBe(dom.leftSidepanel)
    expect(bodyChildren[1]).toBe(dom.editorWrap)
    expect(bodyChildren[2]).toBe(dom.rightSidepanel)
  })

  it('the content column holds the CM6 host and the overlay slot, no contenteditable', () => {
    const dom = createEditorDOM(container)

    const col = dom.editorWrap.querySelector('.wn-editor-col')!
    expect(Array.from(col.children)).toEqual([dom.cmHost, dom.overlay])
    expect(dom.cmHost.className).toBe('wn-cm-host')
    expect(container.querySelector('[contenteditable]')).toBeNull()
  })

  it('sidepanels are display:none when empty', () => {
    const dom = createEditorDOM(container)

    expect(dom.leftSidepanel.children.length).toBe(0)
    expect(dom.rightSidepanel.children.length).toBe(0)

    const leftDisplay = window.getComputedStyle(dom.leftSidepanel).display
    const rightDisplay = window.getComputedStyle(dom.rightSidepanel).display
    expect(leftDisplay).toBe('none')
    expect(rightDisplay).toBe('none')
  })

  it('sidepanel becomes visible when a child is appended', () => {
    const dom = createEditorDOM(container)

    const child = document.createElement('span')
    child.textContent = 'panel content'
    dom.leftSidepanel.appendChild(child)

    const display = window.getComputedStyle(dom.leftSidepanel).display
    expect(display).toBe('block')
  })

  it('CSS rules for new slots are present in injected stylesheet', () => {
    createEditorDOM(container)
    const text = getStyleText()

    expect(text).toContain('.wn-header')
    expect(text).toContain('.wn-body')
    expect(text).toContain('.wn-footer')
    expect(text).toContain('.wn-left-sidepanel')
    expect(text).toContain('.wn-right-sidepanel')
    expect(text).toContain('.wn-left-sidepanel:not(:empty)')
    expect(text).toContain('.wn-right-sidepanel:not(:empty)')
  })
})

// ─── Responsive (M1) ─────────────────────────────────────────────────────────

describe('editor responsive CSS', () => {
  function injectedCss(): string {
    const style = document.getElementById('worldnotes-styles')
    return style ? (style.textContent ?? '') : ''
  }

  it('includes the mobile chrome media query', () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    createEditorDOM(container, undefined)
    const css = injectedCss()
    expect(css).toContain('@media (max-width: 640px)')
    expect(css).toContain('.wn-editor-wrap { padding: 1.2rem .9rem 4rem; }')
    expect(css).toContain('.wn-toast-container { max-width: calc(100vw - 16px); }')
  })
})

// ─── Site branding bands ─────────────────────────────────────────────────────

describe('insertSiteBands', () => {
  function mountWrap() {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const dom = createEditorDOM(container, undefined)
    return dom
  }

  it('inserts raw header/footer around the content column, in order', () => {
    const dom = mountWrap()
    insertSiteBands(dom.editorWrap, '<p>Head <em>note</em></p>', '<hr><p>foot</p>')

    const header = dom.editorWrap.querySelector('.wn-site-header')
    const footer = dom.editorWrap.querySelector('.wn-site-footer')
    expect(header).not.toBeNull()
    expect(footer).not.toBeNull()
    // raw, admin-trusted HTML (not escaped text)
    expect(header?.innerHTML).toBe('<p>Head <em>note</em></p>')
    expect(footer?.innerHTML).toBe('<hr><p>foot</p>')
    // bands are siblings of the content column: header above, footer below
    const children = Array.from(dom.editorWrap.children)
    expect(children.indexOf(header!)).toBeLessThan(
      children.indexOf(dom.cmHost.closest('.wn-editor-col')!),
    )
    expect(children.indexOf(footer!)).toBeGreaterThan(
      children.indexOf(dom.cmHost.closest('.wn-editor-col')!),
    )
  })

  it('inserts nothing when a band is empty', () => {
    const dom = mountWrap()
    insertSiteBands(dom.editorWrap, '', '')
    expect(dom.editorWrap.querySelector('.wn-site-header')).toBeNull()
    expect(dom.editorWrap.querySelector('.wn-site-footer')).toBeNull()
  })

  it('band CSS ships in the default editor stylesheet', () => {
    mountWrap()
    expect(getStyleText()).toContain('.wn-site-header')
    expect(getStyleText()).toContain('.wn-site-footer')
  })
})
