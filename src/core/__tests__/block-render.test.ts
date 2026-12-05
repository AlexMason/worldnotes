// ─── Block rendering machinery ───────────────────────────────────────────────
// Generic wrapper grouping in the reader and the list key-command block bail
// (B5) — driven by a SYNTHETIC in-test BlockDef. The real fence/table plugins
// have their own suites.

import { describe, it, expect } from 'vitest'
import { buildDocument } from '../document'
import { renderDocModelToHTML } from '../static-renderer'
import { defaultPlugins } from '../plugins/defaults'
import { listItemPlugin } from '../plugins/listItem'
import type { BlockDef, ContentPlugin } from '../types'

// Synthetic block: starts on a plain '>>' line, ends on '<<' (or EOF).
const verbatimDef: BlockDef = {
  type: 'test-verbatim',
  match: (lines, start, helpers) => {
    if (!helpers.isPlainLine(lines[start]) || !lines[start].startsWith('>>')) return null
    for (let i = start + 1; i < lines.length; i++) {
      if (lines[i].startsWith('<<')) return { endLine: i }
    }
    return { endLine: lines.length - 1 }
  },
  lineMode: () => 'verbatim',
  wrapperClass: 'wn-test-verbatim',
  lineClass: () => 'wn-test-inner',
}

function syntheticPlugin(): ContentPlugin {
  return {
    name: 'test-verbatim-block',
    version: '1.0.0',
    kind: 'content',
    tokens: [],
    blocks: [verbatimDef],
  }
}

const plugins = [...defaultPlugins, syntheticPlugin()]
const DOC = 'top\n>> one\ntwo **bold**\n<<\nend'

describe('static block grouping', () => {
  it('wraps region lines; joins with NO whitespace text nodes', () => {
    const html = renderDocModelToHTML(buildDocument(DOC, plugins), plugins)
    expect(html).toContain('<div class="wn-test-verbatim" data-block="test-verbatim">')
    expect(html).toContain('<div data-line="1" data-block="test-verbatim" class="wn-test-inner">')
    expect(html).toContain('data-block="test-verbatim" class="wn-test-inner">two **bold**</div>')
    expect(html).not.toMatch(/<\/div>\s+<div/) // zero whitespace between divs
    // verbatim suppression: ** did NOT become bold inside the region
    expect(html).not.toContain('wn-bold')
  })

  it('non-region lines are never wrapped', () => {
    const html = renderDocModelToHTML(buildDocument(DOC, plugins), plugins)
    expect(html).toContain('<div data-line="0">top</div>')
    expect(html).toContain('<div data-line="4">end</div>')
  })
})

describe('list key command block bail (B5)', () => {
  const enter = listItemPlugin.keymap!.find((b) => b.key === 'Enter')!.run
  const plugins = [syntheticPlugin(), listItemPlugin]

  it('Enter on a list-looking line INSIDE a block region is ignored', () => {
    // '- milk' inside a verbatim region must not be spliced
    const text = '>>\n- milk'
    expect(enter(text, { anchor: 5, head: 5 }, { plugins })).toBeNull()
  })

  it('Enter on a normal list line still works (no regression)', () => {
    const edit = enter('- milk', { anchor: 2, head: 2 }, { plugins })
    expect(edit).not.toBeNull()
  })
})
