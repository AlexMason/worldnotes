// @vitest-environment happy-dom

// CM6 editing surface on a real EditorView: live preview activation, the
// worldnotes keymap (Decision 7), plugin keymaps, link clicks, paste/drop
// hooks and per-page sessions. Includes the regressions from issue #29.

import { describe, it, expect, afterEach, vi } from 'vitest'
import { Decoration, EditorView } from '@codemirror/view'
import { undo } from '@codemirror/commands'
import { defaultPlugins } from '../plugins/defaults'
import { createEditorExtensions, createPageState, refreshLinks } from '../cm6/view'
import type { EditorCallbacks, EditorExtensionOptions, EditorExtensions } from '../cm6/view'
import { createPageSessions } from '../cm6/page-sessions'
import { CM6_CSS } from '../cm6/theme'

let view: EditorView | null = null
let host: HTMLElement | null = null

function mount(
  doc: string,
  callbacks: EditorCallbacks = {},
  opts: Pick<EditorExtensionOptions, 'extra' | 'fetchOriginals'> = {},
): { view: EditorView; ext: EditorExtensions } {
  host = document.createElement('div')
  document.body.appendChild(host)
  const ext = createEditorExtensions({ plugins: defaultPlugins, callbacks, ...opts })
  view = new EditorView({ parent: host, state: createPageState(doc, ext) })
  return { view, ext }
}

const text = (): string => view!.state.doc.toString()
const caret = (anchor: number, head = anchor): void =>
  view!.dispatch({ selection: { anchor, head } })
const lines = (): HTMLElement[] => Array.from(host!.querySelectorAll<HTMLElement>('.cm-line'))

function press(key: string, mods: KeyboardEventInit = {}): KeyboardEvent {
  const ev = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...mods })
  view!.contentDOM.dispatchEvent(ev)
  return ev
}

afterEach(() => {
  view?.contentDOM.blur()
  document.getSelection()?.removeAllRanges()
  view?.destroy()
  host?.remove()
  view = null
  host = null
  vi.restoreAllMocks()
})

describe('surface hooks', () => {
  it('content element carries wn-editor + a11y attributes; placeholder is wn-placeholder', () => {
    mount('')
    expect(view!.contentDOM.classList.contains('wn-editor')).toBe(true)
    expect(view!.contentDOM.getAttribute('aria-label')).toBe('Page editor')
    expect(view!.contentDOM.getAttribute('spellcheck')).toBe('true')
    expect(host!.querySelector('.cm-placeholder .wn-placeholder')).not.toBeNull()
  })

  it('CM6 layout CSS uses no important-flags', () => {
    expect(CM6_CSS).not.toContain('!important')
  })
})

describe('live preview', () => {
  it('collapses marks on inactive lines, expands (dimmed) on the caret line', () => {
    mount('**bold**\nplain')
    caret(12)
    expect(lines()[0]!.textContent).toBe('bold')
    caret(3)
    expect(lines()[0]!.textContent).toBe('**bold**')
    expect(lines()[0]!.querySelectorAll('.wn-punct')).toHaveLength(2)
  })

  it('expands every line of a fence when the caret is on any of them', () => {
    mount('```\ncode\n```\nafter')
    caret(6)
    expect(lines().map((l) => l.classList.contains('wn-line-active'))).toEqual([
      true,
      true,
      true,
      false,
    ])
  })

  it('activates only the caret row of a table: separator and other rows keep their layout', () => {
    mount('| a | **b** |\n|---|---|\n| c | d |\nafter')
    caret(text().indexOf('c'))
    expect(lines().map((l) => l.classList.contains('wn-line-active'))).toEqual([
      false,
      false,
      true,
      false,
    ])
    expect(lines()[1]!.classList.contains('wn-table-sep-collapsed')).toBe(true)
    // Other rows keep pipes and markup collapsed; the caret row shows its
    // pipes as zero-width wn-table-pipe marks.
    expect(lines()[0]!.querySelectorAll('.wn-table-pipe, .wn-punct')).toHaveLength(0)
    const pipes = Array.from(lines()[2]!.querySelectorAll('.wn-table-pipe'))
    expect(pipes.map((p) => p.textContent)).toEqual(['|', '|', '|'])
    caret(text().indexOf('---'))
    expect(lines()[1]!.classList.contains('wn-table-sep-collapsed')).toBe(false)
    expect(lines()[0]!.classList.contains('wn-line-active')).toBe(false)
  })

  it('collapsed image line shows a safe <img>; collapsed bullet is an aria-hidden widget', () => {
    mount('![alt](https://x.test/a.png)\n- item\nx')
    caret(text().length)
    const img = host!.querySelector('img.wn-image-img')!
    expect(img.getAttribute('referrerpolicy')).toBe('no-referrer')
    const marker = lines()[1]!.querySelector('.wn-list-item-marker')!
    expect(marker.textContent).toBe('• ')
    expect(marker.getAttribute('aria-hidden')).toBe('true')
  })

  it('table cells get widths and spacers; pipes dim while the caret is inside', () => {
    mount('| aaa | b |\n|---|---|\n| x ||\nafter')
    caret(text().length)
    const cells = Array.from(lines()[0]!.querySelectorAll<HTMLElement>('.wn-table-cell'))
    expect(cells.map((c) => c.style.width)).toEqual(['75%', '25%'])
    expect(lines()[1]!.classList.contains('wn-table-sep-collapsed')).toBe(true)
    expect(lines()[2]!.querySelector('.wn-table-cell-empty')).not.toBeNull()
    caret(2)
    // Source text only: the table +/− controls are widgets with their own text.
    const row = lines()[0]!.cloneNode(true) as HTMLElement
    row.querySelectorAll('.wn-table-ctl').forEach((b) => b.remove())
    expect(row.textContent).toBe('| aaa | b |')
  })

  it('refreshLinks re-reads link state (missing-link class) without a doc change', () => {
    const ctx = { linkBase: 'alpha', pageExists: (_: string) => true }
    mount('[[beta]]\nx', { linkContext: () => ctx })
    caret(10)
    const link = () => lines()[0]!.querySelector<HTMLElement>('.wn-wiki-link')!
    expect(link().dataset.page).toBe('/alpha/beta')
    expect(link().classList.contains('wn-link-missing')).toBe(false)
    ctx.pageExists = () => false
    refreshLinks(view!)
    expect(link().classList.contains('wn-link-missing')).toBe(true)
  })
})

describe('issue #29 regressions', () => {
  it('forward Delete at the end of an empty line above a list item keeps the bullet', () => {
    mount('a\n\n- item')
    caret(2)
    press('Delete')
    expect(text()).toBe('a\n- item')
    expect(view!.state.selection.main.head).toBe(2)
  })

  it('Backspace at the start of a list line joins it to the previous line', () => {
    mount('a\n- item')
    caret(2)
    press('Backspace')
    expect(text()).toBe('a- item')
  })

  it('Alt+ArrowDown moves exactly one line for a caret, the whole block for a selection', () => {
    mount('one\ntwo\nthree\nfour')
    caret(1)
    press('ArrowDown', { altKey: true })
    expect(text()).toBe('two\none\nthree\nfour')
    caret(1, 5) // "two" + "one"
    press('ArrowDown', { altKey: true })
    expect(text()).toBe('three\ntwo\none\nfour')
    press('ArrowUp', { altKey: true })
    expect(text()).toBe('two\none\nthree\nfour')
  })

  it('Enter continues a list and an empty item ends it', () => {
    mount('- one')
    caret(5)
    press('Enter')
    expect(text()).toBe('- one\n- ')
    press('Enter')
    expect(text()).toBe('- one\n')
  })

  it('Tab / Shift-Tab indent and dedent list items', () => {
    mount('- x')
    caret(3)
    press('Tab')
    expect(text()).toBe('  - x')
    press('Tab', { shiftKey: true })
    expect(text()).toBe('- x')
  })

  it('Tab / Shift-Tab move between table cells; Enter in a fence is a plain newline', () => {
    mount('| a | b |\n|---|---|\n| c | d |')
    caret(2)
    press('Tab')
    const afterTab = view!.state.selection.main.head
    expect(text().slice(afterTab, afterTab + 1)).toBe('b')
    press('Tab', { shiftKey: true })
    expect(text().slice(view!.state.selection.main.head).startsWith('a')).toBe(true)

    mount('```\n1. step\n```')
    caret(10)
    press('Enter')
    expect(text()).not.toContain('2. ')
  })

  it('Tab outside lists and tables replaces the selection with two spaces (fences too)', () => {
    mount('plain text')
    caret(6, 10)
    const ev = press('Tab')
    expect(ev.defaultPrevented).toBe(true)
    expect(text()).toBe('plain   ')
    expect(view!.state.selection.main.head).toBe(8)

    mount('```\ncode\n```')
    caret(4)
    expect(press('Tab').defaultPrevented).toBe(true)
    expect(text()).toBe('```\n  code\n```')
  })
})

describe('worldnotes keymap', () => {
  it('Mod-b / Mod-i / Mod-u toggle bold, italic, underline as one minimal change', () => {
    mount('word')
    caret(0, 4)
    press('b', { ctrlKey: true })
    expect(text()).toBe('**word**')
    press('b', { ctrlKey: true })
    expect(text()).toBe('word')
    caret(0, 4)
    press('i', { ctrlKey: true })
    expect(text()).toBe('*word*')
    caret(1, 5)
    press('i', { ctrlKey: true })
    caret(0, 4)
    press('u', { ctrlKey: true })
    expect(text()).toBe('<u>word</u>')
  })

  it('formatting inside a fence is consumed and does nothing', () => {
    mount('```\ncode\n```')
    caret(4, 8)
    const ev = press('b', { ctrlKey: true })
    expect(ev.defaultPrevented).toBe(true)
    expect(text()).toBe('```\ncode\n```')
  })

  it('Mod-i / Mod-u never run CM6 defaults; Mod-/ is declined and toggleComment cannot run', () => {
    mount('a\nb')
    caret(0)
    press('u', { ctrlKey: true }) // undoSelection would move nothing; underline inserts
    expect(text()).toBe('<u></u>a\nb')
    const ev = press('/', { ctrlKey: true })
    expect(ev.defaultPrevented).toBe(false)
    expect(text()).toBe('<u></u>a\nb')
  })

  it('Mod-Shift-d duplicates and Mod-Shift-k deletes the line', () => {
    mount('one\ntwo')
    caret(1)
    press('D', { ctrlKey: true, shiftKey: true, keyCode: 68 })
    expect(text()).toBe('one\none\ntwo')
    press('K', { ctrlKey: true, shiftKey: true, keyCode: 75 })
    expect(text()).toBe('one\ntwo')
  })

  it('Mod-s and Mod-k reach the host callbacks', () => {
    const onSave = vi.fn()
    const onLinkField = vi.fn()
    const { ext } = mount('x')
    press('s', { ctrlKey: true })
    expect(onSave).not.toHaveBeenCalled() // set later: holder is read per event
    Object.assign(ext.callbacks, { onSave, onLinkField })
    expect(press('s', { ctrlKey: true }).defaultPrevented).toBe(true)
    press('k', { ctrlKey: true })
    expect(onSave).toHaveBeenCalledOnce()
    expect(onLinkField).toHaveBeenCalledOnce()
  })

  it('Mod-z / Mod-Shift-z / Mod-y undo and redo', () => {
    mount('x')
    caret(0, 1)
    press('b', { ctrlKey: true })
    press('z', { ctrlKey: true })
    expect(text()).toBe('x')
    press('Z', { ctrlKey: true, shiftKey: true, keyCode: 90 })
    expect(text()).toBe('**x**')
    press('z', { ctrlKey: true })
    press('y', { ctrlKey: true })
    expect(text()).toBe('**x**')
  })
})

describe('callbacks', () => {
  it('doc and selection listeners fire for transactions, not for setState', () => {
    const onDocChange = vi.fn()
    const onSelectionChange = vi.fn()
    const { ext } = mount('a', { onDocChange, onSelectionChange })
    view!.dispatch({ changes: { from: 1, insert: 'b' }, selection: { anchor: 2 } })
    expect(onDocChange).toHaveBeenCalledOnce()
    expect(onSelectionChange).toHaveBeenCalledOnce()
    view!.setState(createPageState('other', ext))
    expect(onDocChange).toHaveBeenCalledOnce()
  })
})

describe('link clicks', () => {
  function click(el: Element, mods: MouseEventInit = {}): MouseEvent {
    const ev = new MouseEvent('mousedown', { bubbles: true, cancelable: true, ...mods })
    el.dispatchEvent(ev)
    // End any CM6 mouse-selection gesture so it cannot outlive the test.
    el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    return ev
  }

  it('navigates from a collapsed line, or with Mod on the active line', () => {
    const onOpenPage = vi.fn()
    mount('go [[Some Page]]\nother', { onOpenPage })
    caret(20)
    expect(click(host!.querySelector('.wn-wiki-link')!).defaultPrevented).toBe(true)
    expect(onOpenPage).toHaveBeenCalledExactlyOnceWith('Some Page')
    onOpenPage.mockClear()
    caret(3)
    click(host!.querySelector('.wn-wiki-link')!)
    expect(onOpenPage).not.toHaveBeenCalled()
    click(host!.querySelector('.wn-wiki-link')!, { ctrlKey: true })
    expect(onOpenPage).toHaveBeenCalledExactlyOnceWith('Some Page')
  })

  it('opens external links only with Mod, isolated from the opener', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    mount('[x](https://x.test/)\nother')
    caret(1) // link line active: a plain click is caret placement
    const link = host!.querySelector('[data-href]')!
    click(link)
    expect(open).not.toHaveBeenCalled()
    click(link, { ctrlKey: true })
    expect(open).toHaveBeenCalledExactlyOnceWith('https://x.test/', '_blank', 'noopener,noreferrer')
  })

  it('ignores non-primary buttons, even with Mod', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const onOpenPage = vi.fn()
    mount('[x](https://x.test/) [[Some Page]]\nother', { onOpenPage })
    caret(40) // link line collapsed: a primary click on the wiki link would navigate
    const ext = click(host!.querySelector('[data-href]')!, { ctrlKey: true, button: 2 })
    const wiki = click(host!.querySelector('.wn-wiki-link')!, { ctrlKey: true, button: 2 })
    click(host!.querySelector('.wn-wiki-link')!, { button: 1 })
    expect(open).not.toHaveBeenCalled()
    expect(onOpenPage).not.toHaveBeenCalled()
    expect(ext.defaultPrevented || wiki.defaultPrevented).toBe(false)
  })

  it('re-gates the href at click time: a javascript: data-href never opens', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    // A mark no plugin would emit, injected straight into the view.
    const evil = Decoration.mark({
      class: 'evil',
      attributes: { 'data-href': 'javascript:alert(1)' },
    })
    mount(
      'click me\nother',
      {},
      {
        extra: [EditorView.decorations.of(Decoration.set([evil.range(0, 5)]))],
      },
    )
    click(host!.querySelector('.evil')!, { ctrlKey: true })
    expect(open).not.toHaveBeenCalled()
  })
})

describe('paste and drop', () => {
  function clipboard(data: Record<string, string>, files: File[] = []): DataTransfer {
    return {
      types: [...Object.keys(data), ...(files.length ? ['Files'] : [])],
      files,
      items: [],
      getData: (t: string) => data[t] ?? '',
    } as unknown as DataTransfer
  }
  function fire(type: string, prop: string, dt: DataTransfer, init: object = {}): Event {
    const ev = Object.assign(new Event(type, { bubbles: true, cancelable: true }), init)
    Object.defineProperty(ev, prop, { value: dt })
    view!.contentDOM.dispatchEvent(ev)
    return ev
  }

  it('uri-list fallback drops comment lines', () => {
    mount('')
    const ev = fire(
      'paste',
      'clipboardData',
      clipboard({ 'text/uri-list': '# comment\r\nhttps://a.test/\r\nhttps://b.test/' }),
    )
    expect(ev.defaultPrevented).toBe(true)
    expect(text()).toBe('https://a.test/\nhttps://b.test/')
  })

  it('an html-only GIF clipboard is an image paste only when originals can be fetched', () => {
    const html = { 'text/html': '<img src="https://media.giphy.com/media/abc/giphy.gif">' }
    const onPasteImages = vi.fn()
    mount('ab', { onPasteImages })
    fire('paste', 'clipboardData', clipboard(html))
    expect(onPasteImages).not.toHaveBeenCalled()
    view!.destroy()
    host!.remove()
    mount('ab', { onPasteImages }, { fetchOriginals: true })
    fire('paste', 'clipboardData', clipboard(html))
    expect(onPasteImages).toHaveBeenCalledOnce()
  })

  it('image paste goes to onPasteImages at the caret', () => {
    const onPasteImages = vi.fn()
    mount('ab', { onPasteImages })
    caret(1)
    const png = new File(['x'], 'shot.png', { type: 'image/png' })
    fire('paste', 'clipboardData', clipboard({}, [png]))
    expect(onPasteImages).toHaveBeenCalledExactlyOnceWith([png], 1)
    expect(text()).toBe('ab')
  })

  it('drop hands image files (only) to onDropImages', () => {
    const onDropImages = vi.fn()
    mount('ab', { onDropImages })
    const png = new File(['x'], 'a.png', { type: 'image/png' })
    const txt = new File(['x'], 'a.txt', { type: 'text/plain' })
    const ev = fire('drop', 'dataTransfer', clipboard({}, [txt, png]), { clientX: 0, clientY: 0 })
    expect(ev.defaultPrevented).toBe(true)
    expect(onDropImages).toHaveBeenCalledOnce()
    expect(onDropImages.mock.calls[0]![0]).toEqual([png])
  })
})

describe('page sessions', () => {
  it('keep each page’s undo history across setState swaps and renames', () => {
    const { ext } = mount('')
    const sessions = createPageSessions((doc) => createPageState(doc, ext))
    view!.setState(sessions.fresh('a', 'page a'))
    view!.dispatch({ changes: { from: 6, insert: '!' }, userEvent: 'input' })
    sessions.set('a', view!.state)

    view!.setState(sessions.fresh('b', 'page b'))
    undo(view!)
    expect(text()).toBe('page b') // fresh state: nothing to undo
    sessions.set('b', view!.state)

    sessions.rename('a', 'moved')
    expect(sessions.has('a')).toBe(false)
    view!.setState(sessions.get('moved')!)
    expect(text()).toBe('page a!')
    undo(view!)
    expect(text()).toBe('page a')

    sessions.drop('moved')
    expect(sessions.get('moved')).toBeUndefined()
  })
})
