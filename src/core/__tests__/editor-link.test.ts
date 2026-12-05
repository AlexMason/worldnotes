// @vitest-environment happy-dom

// ─── Link field (Link button + Ctrl+K): end-to-end through the real CM6 editor ─

import { describe, it, expect, afterEach, vi } from 'vitest'
import { EditorView } from '@codemirror/view'
import { createEditor } from '../editor'
import { createMemoryPageStore } from '../memory-page-store'
import type { PageStore, PageSuggestion } from '../types'

const DOC = 'alpha one\nbeta two\ngamma three'

async function mount(home: string, extra: { store?: PageStore; homeSlug?: string } = {}) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const instance = await createEditor(container, {
    pageStore: extra.store ?? createMemoryPageStore({ home }),
    saveDebounceMs: 5,
    initialPage: 'home',
    homeSlug: extra.homeSlug,
  }).mount()
  vi.useFakeTimers()
  const view = EditorView.findFromDOM(container.querySelector<HTMLElement>('.cm-editor')!)!
  // happy-dom fires `selectionchange` synchronously when a focused CM6 view
  // writes its DOM selection, re-entering the update; browsers queue it. So
  // the view never takes real focus here: focus requests are recorded.
  const focus = vi.spyOn(view, 'focus').mockImplementation(() => undefined)
  return {
    container,
    instance,
    view,
    focus,
    field: () => container.querySelector('.wn-link-field') as HTMLElement | null,
    input: () => container.querySelector('.wn-link-field-input') as HTMLInputElement,
    msg: () => container.querySelector('.wn-link-field-msg')!.textContent,
    group: () => container.querySelector('.wn-toolbar-group') as HTMLElement,
    options: () => Array.from(container.querySelectorAll('.wn-link-field-option')),
    linkButton: () => container.querySelector('[data-action="link"]') as HTMLButtonElement,
    selection: () => {
      const { anchor, head } = view.state.selection.main
      return { anchor, head }
    },
    select: (anchor: number, head = anchor) => view.dispatch({ selection: { anchor, head } }),
    /** Ctrl+K in the editor. */
    modK: () => key(view.contentDOM, { key: 'k', ctrlKey: true }),
  }
}

type Mounted = Awaited<ReturnType<typeof mount>>

function key(el: HTMLElement, init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  el.dispatchEvent(event)
  return event
}

/** What a browser does when Enter is pressed in a form's text input. */
function enter(input: HTMLInputElement): void {
  const down = key(input, { key: 'Enter' })
  if (!down.defaultPrevented) submit(input)
}

/** Implicit submission without a keydown: a soft keyboard's Go key. */
function submit(input: HTMLInputElement): void {
  input.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
}

/** Focus leaving `from` for `to` (null = nowhere, e.g. the soft keyboard closing). */
function focusOut(from: HTMLElement, to: HTMLElement | null = null): void {
  const event = new FocusEvent('focusout', { bubbles: true })
  Object.defineProperty(event, 'relatedTarget', { value: to })
  from.dispatchEvent(event)
}

function type(input: HTMLInputElement, value: string): void {
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

/** Select [start, end) and press Ctrl+K. */
function open(t: Mounted, start: number, end = start): void {
  t.select(start, end)
  t.modK()
}

afterEach(() => {
  vi.useRealTimers()
  document.body.innerHTML = ''
})

describe('link field', () => {
  it('Ctrl+K opens the field in the toolbar row in place of the buttons', async () => {
    const t = await mount(DOC)
    t.select(0, 5)
    expect(t.modK().defaultPrevented).toBe(true)
    expect(t.field()!.parentElement!.classList.contains('wn-toolbar')).toBe(true)
    expect(t.group().hidden).toBe(true)
    expect(t.input().getAttribute('role')).toBe('combobox')
  })

  it('the Link button opens the same field', async () => {
    const t = await mount(DOC)
    t.select(0, 5)
    t.linkButton().click()
    expect(t.field()).not.toBeNull()
    expect(t.input().value).toBe('alpha')
  })

  it('the Link button acts on the editor state even when the DOM selection is gone', async () => {
    const t = await mount(DOC)
    t.select(0, 5)
    window.getSelection()!.removeAllRanges() // what a touch browser may do on tap
    t.linkButton().click()
    submit(t.input())
    expect(t.instance.getContent()).toBe('[[alpha]] one\nbeta two\ngamma three')
  })

  it('Ctrl+K while the field is open refocuses it', async () => {
    const t = await mount(DOC)
    open(t, 0, 5)
    const input = t.input()
    const refocus = vi.spyOn(input, 'focus')
    t.modK()
    expect(refocus).toHaveBeenCalledTimes(1)
    expect(t.container.querySelectorAll('.wn-link-field')).toHaveLength(1)
  })

  it('a wiki target links the selection; one undo step; field closes, buttons return', async () => {
    const t = await mount(DOC)
    open(t, 0, 5)
    type(t.input(), 'lore/old-gods')
    expect(t.msg()).toBe('Wiki link → /home/lore/old-gods')
    enter(t.input())

    expect(t.instance.getContent()).toBe('[[lore/old-gods|alpha]] one\nbeta two\ngamma three')
    expect(t.selection()).toEqual({ anchor: 23, head: 23 })
    expect(t.field()).toBeNull()
    expect(t.group().hidden).toBe(false)
    expect(t.focus).toHaveBeenCalled() // back to the document
    expect(t.container.textContent).not.toContain('link not added')

    expect(t.instance.undo()).toBe(true)
    expect(t.instance.getContent()).toBe(DOC)
  })

  it('applies the link as one minimal change, not a whole-document replace', async () => {
    const t = await mount(DOC)
    open(t, 10, 14)
    const dispatch = vi.spyOn(t.view, 'dispatch')
    submit(t.input())
    expect(t.instance.getContent()).toBe('alpha one\n[[beta]] two\ngamma three')
    expect(dispatch.mock.calls[0]![0]).toMatchObject({
      changes: { from: 10, to: 14, insert: '[[beta]]' },
      userEvent: 'input.link',
    })
  })

  it('a URL links the selection (bare hosts get https://)', async () => {
    const t = await mount(DOC)
    open(t, 0, 5)
    type(t.input(), 'example.com')
    expect(t.msg()).toBe('URL')
    enter(t.input())
    expect(t.instance.getContent()).toBe('[alpha](https://example.com) one\nbeta two\ngamma three')
  })

  it('refuses unsafe URLs inline and writes nothing', async () => {
    const t = await mount(DOC)
    open(t, 0, 5)
    type(t.input(), 'javascript:alert(1)')
    enter(t.input())
    expect(t.msg()).toBe('That kind of link is not allowed')
    expect(t.input().getAttribute('aria-invalid')).toBe('true')
    expect(t.field()).not.toBeNull()
    expect(t.instance.getContent()).toBe(DOC)
  })

  it('a multi-line selection stays open with the reason and writes nothing', async () => {
    const t = await mount(DOC)
    open(t, 0, 15)
    expect(t.input().value).toBe('') // not prefilled either
    type(t.input(), 'page')
    enter(t.input())
    expect(t.msg()).toBe('Select text on a single line to turn it into a link')
    expect(t.instance.getContent()).toBe(DOC)
  })

  it('Escape cancels without writing, restores the selection and refocuses the editor', async () => {
    const t = await mount(DOC)
    open(t, 5, 0) // backwards selection
    type(t.input(), 'page')
    t.select(2) // e.g. a tap in the editor on touch, field still open
    const e = key(t.input(), { key: 'Escape' })
    expect(e.defaultPrevented).toBe(true)
    expect(t.field()).toBeNull()
    expect(t.group().hidden).toBe(false)
    expect(t.instance.getContent()).toBe(DOC)
    expect(t.selection()).toEqual({ anchor: 5, head: 0 })
    expect(t.focus).toHaveBeenCalled()
  })

  it('the visible Link button commits, the cancel button restores the selection', async () => {
    const t = await mount(DOC)
    open(t, 0, 5)
    type(t.input(), 'page')
    ;(t.container.querySelector('.wn-link-field-submit') as HTMLButtonElement).click()
    expect(t.instance.getContent()).toBe('[[page|alpha]] one\nbeta two\ngamma three')
    expect(t.field()).toBeNull()

    open(t, 0, 3)
    type(t.input(), 'other')
    ;(t.container.querySelector('.wn-link-field-cancel') as HTMLButtonElement).click()
    expect(t.field()).toBeNull()
    expect(t.group().hidden).toBe(false)
    expect(t.instance.getContent()).toBe('[[page|alpha]] one\nbeta two\ngamma three')
    expect(t.selection()).toEqual({ anchor: 0, head: 3 })
  })

  it('on a fine pointer, focus leaving the field cancels it without touching the editor', async () => {
    const t = await mount(DOC)
    open(t, 0, 5)
    focusOut(t.input())
    expect(t.field()).toBeNull()
    expect(t.group().hidden).toBe(false)
    expect(t.focus).not.toHaveBeenCalled() // focus went where the user sent it
    expect(t.instance.getContent()).toBe(DOC)
  })

  it('focus moving between the field’s own controls does not cancel it', async () => {
    const t = await mount(DOC)
    open(t, 0, 5)
    const submitButton = t.container.querySelector('.wn-link-field-submit') as HTMLButtonElement
    focusOut(t.input(), submitButton)
    expect(t.field()).not.toBeNull()
  })

  it('on a touch device the soft keyboard closing (blur) does not cancel the field', async () => {
    const t = await mount(DOC) // CM6 itself reads matchMedia at mount
    const coarse = vi
      .spyOn(window, 'matchMedia')
      .mockImplementation((q) => ({ matches: q === '(pointer: coarse)' }) as MediaQueryList)
    try {
      open(t, 0, 5)
      type(t.input(), 'page')
      focusOut(t.input())
      expect(t.field()).not.toBeNull()
      expect(t.container.querySelector('.wn-link-field-submit')).not.toBeNull()
      expect(t.container.querySelector('.wn-link-field-cancel')).not.toBeNull()
      submit(t.input()) // still completes afterwards
      expect(t.instance.getContent()).toBe('[[page|alpha]] one\nbeta two\ngamma three')
    } finally {
      coarse.mockRestore()
    }
  })

  it('inside an existing link it is prefilled and rewrites the target, keeping the text', async () => {
    const t = await mount('see [t](https://x.test) now')
    open(t, 8)
    expect(t.input().value).toBe('https://x.test')
    type(t.input(), 'lore')
    enter(t.input())
    expect(t.instance.getContent()).toBe('see [[lore|t]] now')
  })

  it('an existing wiki link can be switched to a URL, keeping its label', async () => {
    const t = await mount('see [[lore|the lore]] now')
    open(t, 8)
    expect(t.input().value).toBe('lore')
    type(t.input(), 'https://x.test')
    enter(t.input())
    expect(t.instance.getContent()).toBe('see [the lore](https://x.test) now')
  })

  it.each([
    ['fenced code', '```\ncode line here\n```', 10],
    ['a table', '| a | b |\n| --- | --- |\n| c | d |', 3],
  ])('is a consumed no-op inside %s', async (_name, text, at) => {
    const t = await mount(text)
    t.select(at)
    expect(t.modK().defaultPrevented).toBe(true)
    expect(t.field()).toBeNull()
    expect(t.group().hidden).toBe(false)
  })

  it('drops the pending link with a warning when the page text changes under it', async () => {
    const t = await mount(DOC)
    open(t, 0, 5)
    type(t.input(), 'page')
    t.instance.setContent('something else entirely')
    expect(t.field()).toBeNull()
    expect(t.group().hidden).toBe(false)
    expect(t.instance.getContent()).toBe('something else entirely')
    expect(t.container.textContent).toContain('The page changed: link not added.')
  })

  it('keeps the field when the text is replaced by identical text', async () => {
    const t = await mount(DOC)
    open(t, 0, 5)
    t.instance.setContent(DOC)
    expect(t.field()).not.toBeNull()
    submit(t.input())
    expect(t.instance.getContent()).toBe('[[alpha]] one\nbeta two\ngamma three')
  })

  it('drops the pending link when the editor navigates to another page', async () => {
    const t = await mount(DOC, { store: createMemoryPageStore({ home: DOC, other: '# Other' }) })
    open(t, 0, 5)
    type(t.input(), 'page')
    t.instance.navigate('other')
    await vi.advanceTimersByTimeAsync(20)
    expect(t.instance.getCurrentPage()).toBe('other')
    expect(t.field()).toBeNull()
    expect(t.group().hidden).toBe(false)
    expect(t.instance.getContent()).toBe('# Other')
    expect(t.container.textContent).toContain('The page changed: link not added.')
  })

  it('destroying the editor with the field open cleans up without writing', async () => {
    const t = await mount(DOC)
    open(t, 0, 5)
    type(t.input(), 'page')
    t.instance.destroy()
    expect(t.container.querySelector('.wn-link-field')).toBeNull()
  })

  it('refuses to link inside an image and writes nothing', async () => {
    const text = '![alt](https://x.test/a.png) tail'
    const t = await mount(text)
    open(t, 3)
    type(t.input(), 'page')
    enter(t.input())
    expect(t.msg()).toBe('Links cannot go inside an image')
    expect(t.instance.getContent()).toBe(text)
  })

  it('the field is a form whose input asks for a Go key and caps its length', async () => {
    const t = await mount(DOC)
    open(t, 0, 5)
    expect(t.field()!.tagName).toBe('FORM')
    expect(t.input().getAttribute('enterkeyhint')).toBe('go')
    expect(t.input().maxLength).toBe(2048)
  })
})

describe('link field suggestions', () => {
  function storeWith(suggest: PageStore['suggest']): PageStore {
    return { ...createMemoryPageStore({ home: DOC }), suggest }
  }
  const GODS: PageSuggestion = { slug: 'lore/old-gods', title: 'The Old Gods' }

  it('asks store.suggest after the debounce; arrows + Enter pick one', async () => {
    const suggest = vi.fn(async () => [{ slug: 'diary/gods-and-old-men', title: 'Diary' }, GODS])
    const t = await mount(DOC, { store: storeWith(suggest), homeSlug: 'home' })
    open(t, 0, 5)
    type(t.input(), 'old')
    await vi.advanceTimersByTimeAsync(150)
    expect(suggest).toHaveBeenCalledWith('old', 30)
    expect(
      t.options().map((o) => o.querySelector('.wn-link-field-option-title')!.textContent),
    ).toEqual(['The Old Gods', 'Diary'])

    key(t.input(), { key: 'ArrowDown' })
    enter(t.input())
    // site-root link base → the bare slug
    expect(t.instance.getContent()).toBe('[[lore/old-gods|alpha]] one\nbeta two\ngamma three')
  })

  it('a suggested page outside the current link base is written root-absolute', async () => {
    const t = await mount(DOC, { store: storeWith(vi.fn(async () => [GODS])) })
    open(t, 0, 5)
    type(t.input(), 'old')
    await vi.advanceTimersByTimeAsync(150)
    key(t.input(), { key: 'ArrowDown' })
    enter(t.input())
    expect(t.instance.getContent()).toBe('[[/lore/old-gods|alpha]] one\nbeta two\ngamma three')
  })

  it('searches for the prefilled text straight away', async () => {
    const suggest = vi.fn(async () => [])
    const t = await mount(DOC, { store: storeWith(suggest) })
    open(t, 0, 5)
    await vi.advanceTimersByTimeAsync(150)
    expect(suggest).toHaveBeenCalledWith('alpha', 30)
  })

  it('a store without suggest simply offers none', async () => {
    const t = await mount(DOC, { store: { load: async () => DOC, save: async () => undefined } })
    open(t, 0, 5)
    type(t.input(), 'old')
    await vi.advanceTimersByTimeAsync(300)
    expect(t.options()).toHaveLength(0)
  })
})

describe('link field prefill from the selection', () => {
  it('is filled with the selected text, fully selected so typing replaces it', async () => {
    const t = await mount(DOC)
    open(t, 0, 5)
    expect(t.input().value).toBe('alpha')
    expect(t.input().selectionStart).toBe(0)
    expect(t.input().selectionEnd).toBe(5)
    expect(t.msg()).toBe('Wiki link → /home/alpha')
  })

  it('pressing Link right away links the selection to the page it names', async () => {
    const t = await mount(DOC)
    open(t, 0, 5)
    submit(t.input())
    expect(t.instance.getContent()).toBe('[[alpha]] one\nbeta two\ngamma three')
  })

  it('a selection that is a URL becomes a URL link', async () => {
    const t = await mount('see example.com now')
    open(t, 4, 15)
    expect(t.input().value).toBe('example.com')
    expect(t.msg()).toBe('URL')
    submit(t.input())
    expect(t.instance.getContent()).toBe('see [example.com](https://example.com) now')
  })

  it('surrounding whitespace in the selection is not prefilled', async () => {
    const t = await mount('a  alpha  b')
    open(t, 1, 10)
    expect(t.input().value).toBe('alpha')
  })

  it('a collapsed caret leaves the field empty and links the target as its own text', async () => {
    const t = await mount(DOC)
    open(t, 9)
    expect(t.input().value).toBe('')
    type(t.input(), 'lore')
    submit(t.input())
    expect(t.instance.getContent()).toBe('alpha one[[lore]]\nbeta two\ngamma three')
  })

  it('a long selection (prose, not a name) leaves the field empty', async () => {
    const prose = 'word '.repeat(60).trim() // 299 chars
    const t = await mount(prose)
    open(t, 0, prose.length)
    expect(t.input().value).toBe('')
  })

  it('an existing link still prefills its target, not the selected text', async () => {
    const t = await mount('see [the docs](https://x.test) now')
    open(t, 6, 14)
    expect(t.input().value).toBe('https://x.test')
  })
})
