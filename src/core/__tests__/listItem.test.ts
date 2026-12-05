// @vitest-environment happy-dom

import { describe, it, expect } from 'vitest'
import { listItemPlugin } from '../plugins/listItem'
import { defaultPlugins } from '../plugins/defaults'
import { createPageBuffers } from '../page-buffers'
import type { Token, EditorContext } from '../types'

function createToken(type: string, raw: string, groups: string[]): Token {
  return { type, raw, groups }
}

function createContext(overrides: Partial<EditorContext> = {}): EditorContext {
  const buffers = createPageBuffers()
  return {
    navigate: () => {
      // noop
    },
    getTrail: () => ['home'],
    getCurrentPage: () => 'home',
    getWorld: () => buffers.getWorld(),
    getPageText: (page: string) => buffers.getPageText(page),
    setPageText: (page: string, content: string) => buffers.setPageText(page, content),
    ...overrides,
  }
}

function renderPlugin(
  plugin: { render: (token: Token, context: EditorContext) => HTMLElement | Text },
  token: Token,
  context: EditorContext,
): HTMLElement {
  return plugin.render(token, context) as HTMLElement
}

// ─── Tokenization ──────────────────────────────────────────────────────────────

describe('listItemPlugin tokenization', () => {
  const pattern = listItemPlugin.tokens[0].pattern

  it('matches dash list item', () => {
    const m = '- milk'.match(pattern)
    expect(m).not.toBeNull()
    expect(m![1]).toBe('')
    expect(m![2]).toBe('-')
    expect(m![3]).toBe('milk')
  })

  it('matches asterisk list item', () => {
    const m = '* eggs'.match(pattern)
    expect(m).not.toBeNull()
    expect(m![2]).toBe('*')
    expect(m![3]).toBe('eggs')
  })

  it('matches plus list item', () => {
    const m = '+ butter'.match(pattern)
    expect(m).not.toBeNull()
    expect(m![2]).toBe('+')
  })

  it('matches indented list item', () => {
    const m = '  - nested'.match(pattern)
    expect(m).not.toBeNull()
    expect(m![1]).toBe('  ')
    expect(m![2]).toBe('-')
    expect(m![3]).toBe('nested')
  })

  it('matches deeply indented list item', () => {
    const m = '    * deep'.match(pattern)
    expect(m).not.toBeNull()
    expect(m![1]).toBe('    ')
  })

  it('does not match plain text', () => {
    expect('hello'.match(pattern)).toBeNull()
  })

  it('does not match heading', () => {
    expect('# heading'.match(pattern)).toBeNull()
  })

  it('matches marker without space as null', () => {
    expect('-no-space'.match(pattern)).toBeNull()
  })

  it('matches ordered markers as typed (D1)', () => {
    const expectGroups = (raw: string, marker: string, content: string) => {
      const m = raw.match(pattern)
      expect(m, raw).not.toBeNull()
      expect(m![2], raw).toBe(marker)
      expect(m![3], raw).toBe(content)
    }
    expectGroups('1. one', '1.', 'one')
    expectGroups('42. the answer', '42.', 'the answer')
    expectGroups('a. alpha', 'a.', 'alpha')
    expectGroups('Z. zed', 'Z.', 'zed')
    expectGroups('I. one', 'I.', 'one')
    expectGroups('iv. four', 'iv.', 'four')
  })

  it('does not match markers without following space', () => {
    expect('e.g. example'.match(pattern)).toBeNull()
    expect('1.oops'.match(pattern)).toBeNull()
  })

  it('matches empty content after marker', () => {
    const m = '- '.match(pattern)
    expect(m).not.toBeNull()
    expect(m![3]).toBe('')
  })
})

// ─── Rendering ─────────────────────────────────────────────────────────────────

describe('listItemPlugin rendering', () => {
  it('renders a basic list item', () => {
    const token = createToken('list-item', '- milk', ['', '-', 'milk'])
    const el = renderPlugin(listItemPlugin, token, createContext())

    expect(el.className).toBe('wn-list-item')
    expect(el.dataset.raw).toBe('- milk')

    // Should have 2 children: marker span, content span (no indent)
    expect(el.children).toHaveLength(2)

    expect(el.children[0].className).toBe('wn-list-item-marker')
    expect(el.children[0].textContent).toBe('• ')

    expect(el.children[1].className).toBe('wn-list-item-content')
    expect(el.children[1].textContent).toBe('milk')
  })

  it('renders an indented list item with indent span', () => {
    const token = createToken('list-item', '  - nested', ['  ', '-', 'nested'])
    const el = renderPlugin(listItemPlugin, token, createContext())

    expect(el.className).toBe('wn-list-item')
    expect(el.dataset.raw).toBe('  - nested')

    // Should have 3 children: indent span, marker span, content span
    expect(el.children).toHaveLength(3)

    expect(el.children[0].className).toBe('wn-list-item-indent')
    expect(el.children[0].textContent).toBe('  ')

    expect(el.children[1].className).toBe('wn-list-item-marker')
    expect(el.children[1].textContent).toBe('• ')

    expect(el.children[2].className).toBe('wn-list-item-content')
    expect(el.children[2].textContent).toBe('nested')
  })

  it('renders asterisk list item', () => {
    const token = createToken('list-item', '* item', ['', '*', 'item'])
    const el = renderPlugin(listItemPlugin, token, createContext())

    expect(el.classList.contains('wn-list-item')).toBe(true)
    expect(el.children[0].textContent).toBe('• ')
  })

  it('renders plus list item', () => {
    const token = createToken('list-item', '+ item', ['', '+', 'item'])
    const el = renderPlugin(listItemPlugin, token, createContext())

    expect(el.children[0].textContent).toBe('• ')
  })

  it('renders ordered list items with the marker as typed (D1)', () => {
    const cases: [string, string][] = [
      ['1. one', '1.'],
      ['12. twelve', '12.'],
      ['a. alpha', 'a.'],
      ['A. cap', 'A.'],
      ['I. roman', 'I.'],
      ['ii. lower roman', 'ii.'],
    ]
    for (const [raw, marker] of cases) {
      const m = raw.match(listItemPlugin.tokens[0].pattern)!
      const token = createToken('list-item', raw, [m[1] ?? '', m[2] ?? '', m[3] ?? ''])
      const el = renderPlugin(listItemPlugin, token, createContext())
      expect(el.dataset.raw, raw).toBe(raw)
      expect(el.children[0].textContent, raw).toBe(marker + ' ')
    }
  })

  it('static path mirrors the DOM marker display', () => {
    const bullet = listItemPlugin.renderToHTML!(
      createToken('list-item', '- milk', ['', '-', 'milk']),
      { renderInline: (t: string) => t },
    )
    expect(bullet).toContain('class="wn-list-item-marker" aria-hidden="true">• </span>')
    expect(bullet).toContain('data-raw="- milk"')

    const ordered = listItemPlugin.renderToHTML!(
      createToken('list-item', '3. three', ['', '3.', 'three']),
      { renderInline: (t: string) => t },
    )
    expect(ordered).toContain('>3. </span>')
    expect(ordered).toContain('data-raw="3. three"')
  })

  it('renders empty content', () => {
    const token = createToken('list-item', '- ', ['', '-', ''])
    const el = renderPlugin(listItemPlugin, token, createContext())

    expect(el.children[1].className).toBe('wn-list-item-content')
    expect(el.children[1].textContent).toBe('')
  })

  it('renders inline markdown within content when renderInline is provided', () => {
    const token = createToken('list-item', '- **bold** text', ['', '-', '**bold** text'])
    const inlineFragment = document.createDocumentFragment()
    const boldEl = document.createElement('span')
    boldEl.className = 'wn-bold'
    boldEl.textContent = 'bold'
    inlineFragment.appendChild(boldEl)

    const context = createContext({
      renderInline: (_text: string) => inlineFragment,
    })

    const el = renderPlugin(listItemPlugin, token, context)

    expect(el.children[1].className).toBe('wn-list-item-content')
    expect(el.children[1].childNodes).toHaveLength(1)
    expect(el.children[1].childNodes[0]).toBe(boldEl)
  })
})

// ─── Static HTML ───────────────────────────────────────────────────────────────

describe('listItemPlugin renderToHTML', () => {
  it('renders basic list item as HTML string', () => {
    const token = createToken('list-item', '- milk', ['', '-', 'milk'])
    const html = listItemPlugin.renderToHTML!(token, {
      renderInline: (t: string) => t,
    })

    expect(html).toContain('class="wn-list-item"')
    expect(html).toContain('data-raw="- milk"')
    expect(html).toContain('class="wn-list-item-marker"')
    expect(html).toContain('- ')
    expect(html).toContain('class="wn-list-item-content"')
    expect(html).toContain('milk')
  })

  it('renders indented list item with indent span', () => {
    const token = createToken('list-item', '  * nested', ['  ', '*', 'nested'])
    const html = listItemPlugin.renderToHTML!(token, {
      renderInline: (t: string) => t,
    })

    expect(html).toContain('class="wn-list-item-indent"')
    expect(html).not.toContain('undefined')
  })

  it('falls back to empty string for empty groups', () => {
    const token = createToken('list-item', '- ', [])
    const html = listItemPlugin.renderToHTML!(token, {
      renderInline: (t: string) => t,
    })
    expect(html).not.toContain('undefined')
  })
})

// ─── Key commands ──────────────────────────────────────────────────────────────

describe('listItemPlugin keymap', () => {
  const plugins = defaultPlugins
  /** Run the binding for `key` with the caret at `caret`; text + caret after. */
  function press(key: string, text: string, caret: number) {
    const binding = listItemPlugin.keymap!.find((b) => b.key === key)!
    const edit = binding.run(text, { anchor: caret, head: caret }, { plugins })
    if (!edit) return null
    return {
      text: text.slice(0, edit.from) + edit.insert + text.slice(edit.to),
      caret: edit.selection.head,
    }
  }

  it('Tab on a non-list line does not apply', () => {
    expect(press('Tab', 'hello world', 0)).toBeNull()
  })

  it('indents a list item on Tab, caret moves with the text', () => {
    expect(press('Tab', '- milk\n- eggs', 4)).toEqual({ text: '  - milk\n- eggs', caret: 6 })
  })

  it('indents only the caret line', () => {
    expect(press('Tab', '- milk\n- eggs', 9)).toEqual({ text: '- milk\n  - eggs', caret: 11 })
  })

  it('dedents a list item on Shift+Tab', () => {
    expect(press('Shift-Tab', '  - milk\n- eggs', 6)).toEqual({ text: '- milk\n- eggs', caret: 4 })
  })

  it('Shift+Tab caret never leaves its line', () => {
    expect(press('Shift-Tab', 'x\n  - milk', 3)).toEqual({ text: 'x\n- milk', caret: 2 })
  })

  it('consumes Shift+Tab at level 0 without changing the text', () => {
    expect(press('Shift-Tab', '- milk', 2)).toEqual({ text: '- milk', caret: 2 })
  })

  it('auto-continues a list item on Enter (splits at the caret)', () => {
    expect(press('Enter', '- milk\nplain', 2)).toEqual({ text: '- \n- milk\nplain', caret: 9 })
  })

  it('removes an empty list item on Enter (exits the list)', () => {
    expect(press('Enter', 'x\n- \nplain', 4)).toEqual({ text: 'x\n\nplain', caret: 2 })
  })

  it('Enter on a non-list line does not apply', () => {
    expect(press('Enter', 'hello world', 0)).toBeNull()
  })

  it('Enter on an ordered item increments the marker for the new line', () => {
    expect(press('Enter', '1. milk\nplain', 5)?.text).toBe('1. mi\n2. lk\nplain')
  })

  it('Enter at end of an alpha item starts the next letter', () => {
    expect(press('Enter', 'b. item', 7)).toEqual({ text: 'b. item\nc. ', caret: 11 })
  })

  it('roman continuation: i. → ii.', () => {
    expect(press('Enter', 'i. one', 6)?.text).toBe('i. one\nii. ')
  })

  it('empty ordered item exits the list on Enter', () => {
    expect(press('Enter', 'a. \nplain', 3)?.text).toBe('\nplain')
  })

  it('keeps indentation when continuing a nested item', () => {
    expect(press('Enter', '  - a', 5)?.text).toBe('  - a\n  - ')
  })

  it('does not apply inside a fenced code block', () => {
    const text = '```\n- milk\n```'
    for (const key of ['Enter', 'Tab', 'Shift-Tab']) expect(press(key, text, 6)).toBeNull()
  })
})
