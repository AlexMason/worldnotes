// @vitest-environment happy-dom

// ─── Formatting toolbar: end-to-end through the real CM6 editor ─────────────
// Mounts the actual editor and drives the toolbar buttons like a user. The
// selection is CM6 state; real-browser focus/touch behaviour is covered by
// the review's browser pass.

import { describe, it, expect, afterEach, vi } from 'vitest'
import { EditorView } from '@codemirror/view'
import { createEditor } from '../editor'
import { createMemoryPageStore } from '../memory-page-store'
import type { ImageUploader } from '../types'

const DOC = 'alpha one\nbeta two\ngamma three'

async function mount(pages: Record<string, string>, opts: { imageUploader?: ImageUploader } = {}) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const saves: string[] = []
  const instance = await createEditor(container, {
    pageStore: createMemoryPageStore(pages),
    saveDebounceMs: 5,
    initialPage: 'home',
    onSave: (_page, content) => saves.push(content),
    imageUploader: opts.imageUploader,
  }).mount()
  // Fake timers drive the autosave debounce and the toolbar's rAF refresh.
  vi.useFakeTimers()
  const view = EditorView.findFromDOM(container.querySelector<HTMLElement>('.cm-editor')!)!
  // happy-dom fires `selectionchange` synchronously when a focused CM6 view
  // writes its DOM selection, re-entering the update; browsers queue it. So
  // the view never takes real focus here: focus requests are recorded.
  const focus = vi.spyOn(view, 'focus').mockImplementation(() => undefined)
  const button = (action: string) =>
    container.querySelector<HTMLButtonElement>(`.wn-toolbar-btn[data-action="${action}"]`)!
  /** Place the selection and let the rAF-coalesced refresh run. */
  const select = async (anchor: number, head = anchor): Promise<void> => {
    view.dispatch({ selection: { anchor, head } })
    await vi.advanceTimersByTimeAsync(40)
  }
  const pressed = (action: string) => button(action).getAttribute('aria-pressed')
  return { container, instance, view, focus, saves, button, select, pressed }
}

afterEach(() => {
  vi.useRealTimers()
  document.body.innerHTML = ''
})

describe('editor toolbar', () => {
  it('renders an accessible formatting toolbar, first in the wn-toolbar row', async () => {
    const { container, button } = await mount({ home: DOC })
    const group = container.querySelector('.wn-toolbar > .wn-toolbar-group')!
    expect(group.getAttribute('role')).toBe('toolbar')
    expect(group.getAttribute('aria-label')).toBe('Formatting')
    expect(group.previousElementSibling).toBeNull()
    expect(button('bold').getAttribute('aria-label')).toBe('Bold')
    expect(button('bold').title).toBe('Bold (Ctrl+B)')
    expect(button('link').title).toBe('Link (Ctrl+K)')
    expect(button('table').getAttribute('aria-label')).toBe('Insert table')
    expect(button('table').hasAttribute('aria-pressed')).toBe(false)
    const actions = Array.from(group.querySelectorAll<HTMLElement>('.wn-toolbar-btn')).map(
      (b) => b.dataset.action,
    )
    expect(actions).toEqual(['bold', 'italic', 'underline', 'list', 'link', 'table'])
    expect(button('bold').disabled).toBe(false) // the state selection is usable at once
  })

  it('mousedown on a button is cancelled so focus stays in the editor', async () => {
    const { button } = await mount({ home: DOC })
    for (const action of ['bold', 'list', 'link', 'table']) {
      const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
      button(action).dispatchEvent(down)
      expect(down.defaultPrevented).toBe(true)
    }
  })

  it('a press refocuses an unfocused editor and acts on its kept selection', async () => {
    const { instance, view, focus, button, select } = await mount({ home: DOC })
    await select(0, 5)
    expect(view.hasFocus).toBe(false)
    button('bold').click()
    expect(focus).toHaveBeenCalledTimes(1)
    expect(instance.getContent()).toBe('**alpha** one\nbeta two\ngamma three')
  })

  it.each([
    ['bold', '**alpha** one'],
    ['italic', '*alpha* one'],
    ['underline', '<u>alpha</u> one'],
    ['list', '- alpha one'],
  ])(
    '%s applies the same edit as its chord, as one undo step, and autosaves',
    async (action, firstLine) => {
      const { instance, button, saves, select } = await mount({ home: DOC })
      await select(0, 5)
      button(action).click()
      expect(instance.getContent()).toBe(`${firstLine}\nbeta two\ngamma three`)

      await vi.advanceTimersByTimeAsync(40)
      expect(saves.at(-1)).toBe(instance.getContent())

      expect(instance.undo()).toBe(true)
      expect(instance.getContent()).toBe(DOC)
    },
  )

  it('a second press toggles the format off and the button reflects it', async () => {
    const { instance, button, select, pressed } = await mount({ home: DOC })
    await select(0, 5)
    button('bold').click() // the inner text stays selected
    expect(pressed('bold')).toBe('true')
    button('bold').click()
    expect(instance.getContent()).toBe(DOC)
    expect(pressed('bold')).toBe('false')
  })

  it('aria-pressed follows the selection for bold, italic, underline, link and list', async () => {
    const text = 'a **b** <u>c</u> *d* [[e]]\n- item'
    const { select, pressed } = await mount({ home: text })
    const states = () =>
      ['bold', 'italic', 'underline', 'link', 'list'].filter((a) => pressed(a) === 'true')
    await select(4)
    expect(states()).toEqual(['bold'])
    await select(11)
    expect(states()).toEqual(['underline'])
    await select(18)
    expect(states()).toEqual(['italic'])
    await select(23)
    expect(states()).toEqual(['link'])
    await select(text.length - 1)
    expect(states()).toEqual(['list'])
    await select(1)
    expect(states()).toEqual([])
  })

  it('refreshes after typing (document change), coalesced to one frame', async () => {
    const { view, select, pressed } = await mount({ home: 'x' })
    await select(1)
    expect(pressed('bold')).toBe('false')
    view.dispatch({ changes: { from: 0, to: 1, insert: '**bold**' }, selection: { anchor: 3 } })
    expect(pressed('bold')).toBe('false') // not yet: next frame
    await vi.advanceTimersByTimeAsync(40)
    expect(pressed('bold')).toBe('true')
  })

  it('the list button toggles a multi-line selection and skips fenced lines', async () => {
    const text = 'one\ntwo\n```\ncode\n```'
    const { instance, button, select } = await mount({ home: text })
    await select(0, 7)
    button('list').click()
    expect(instance.getContent()).toBe('- one\n- two\n```\ncode\n```')
    expect(instance.undo()).toBe(true)
    // A selection that ends inside the fence is a block selection: disabled.
    await select(0, text.length)
    expect(button('list').disabled).toBe(true)
  })

  it('the list button removes bullets when every selected line has one', async () => {
    const text = '- one\n- two'
    const { instance, button, select, pressed } = await mount({ home: text })
    await select(0, text.length)
    expect(pressed('list')).toBe('true')
    button('list').click()
    expect(instance.getContent()).toBe('one\ntwo')
  })

  it.each([
    ['fenced code', '```\ncode line\n```', 8],
    ['a table', '| a | b |\n| --- | --- |\n| c | d |', 3],
  ])('is disabled and inert inside %s', async (_name, text, at) => {
    const { instance, button, select } = await mount({ home: text })
    await select(at)
    for (const action of ['bold', 'italic', 'underline', 'list', 'link', 'table']) {
      expect(button(action).disabled).toBe(true)
      button(action).click()
    }
    expect(instance.getContent()).toBe(text)
    expect(document.querySelector('.wn-link-field')).toBeNull()
  })

  it('the Table button inserts a 3-column table on its own lines, caret in the first header cell', async () => {
    const { instance, view, button, select } = await mount({ home: 'intro\nafter' })
    await select(2)
    button('table').click()
    expect(instance.getContent()).toBe(
      'intro\n|  |  |  |\n| --- | --- | --- |\n|  |  |  |\n\nafter',
    )
    expect(view.state.selection.main.head).toBe('intro\n| '.length)
    expect(instance.undo()).toBe(true)
    expect(instance.getContent()).toBe('intro\nafter')
  })

  it('the Table button fills a blank line in place', async () => {
    const { instance, button, select } = await mount({ home: '' })
    await select(0)
    button('table').click()
    expect(instance.getContent()).toBe('|  |  |  |\n| --- | --- | --- |\n|  |  |  |')
  })

  it('refreshes right away after a page swap (setState fires no update)', async () => {
    const { instance, button, select } = await mount({
      home: DOC,
      code: '```\ncode\n```',
    })
    await select(0, 5)
    expect(button('bold').disabled).toBe(false)
    instance.navigate('code')
    await vi.advanceTimersByTimeAsync(0)
    expect(instance.getCurrentPage()).toBe('code')
    expect(button('bold').disabled).toBe(true) // caret at 0 is in the fence
  })

  it('hides its buttons while the link field is open and refreshes when they return', async () => {
    const { container, button, select } = await mount({ home: '```\nx\n```\nplain' })
    await select(14)
    expect(button('bold').disabled).toBe(false)
    ;(container.querySelector('[data-action="link"]') as HTMLButtonElement).click()
    expect(button('bold').closest<HTMLElement>('.wn-toolbar-group')!.hidden).toBe(true)
    const esc = container.querySelector('.wn-link-field-input')!
    esc.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(button('bold').closest<HTMLElement>('.wn-toolbar-group')!.hidden).toBe(false)
    await select(1)
    expect(button('bold').disabled).toBe(true)
  })

  it('is removed with the editor', async () => {
    const { container, instance } = await mount({ home: DOC })
    instance.destroy()
    expect(container.querySelector('.wn-toolbar-group')).toBeNull()
    await vi.advanceTimersByTimeAsync(40)
  })
})

describe('editor toolbar — Image button', () => {
  const photo = new File(['x'], 'beach.jpg', { type: 'image/jpeg' })
  const uploader = () => vi.fn<ImageUploader>(async () => ({ url: '/media/5' }))

  /** happy-dom cannot open a dialog: stand in for the user's file choice. */
  async function pick(container: HTMLElement, files: File[]): Promise<void> {
    const input = container.querySelector('.wn-toolbar-file') as HTMLInputElement
    Object.defineProperty(input, 'files', { value: files, configurable: true })
    input.dispatchEvent(new Event('change', { bubbles: true }))
    await vi.advanceTimersByTimeAsync(40)
  }

  it('is not rendered when the editor has no image uploader', async () => {
    const { container } = await mount({ home: DOC })
    expect(container.querySelector('[data-action="image"]')).toBeNull()
    expect(container.querySelector('.wn-toolbar-file')).toBeNull()
  })

  it('renders a labelled, non-toggle button after Table', async () => {
    const { button } = await mount({ home: DOC }, { imageUploader: uploader() })
    expect(button('image').getAttribute('aria-label')).toBe('Insert image')
    expect(button('image').hasAttribute('aria-pressed')).toBe(false)
    expect(button('table').nextElementSibling).toBe(button('image'))
  })

  it('opens the hidden multi-file image picker on press', async () => {
    const { container, button, select } = await mount({ home: DOC }, { imageUploader: uploader() })
    const input = container.querySelector('.wn-toolbar-file') as HTMLInputElement
    expect(input.type).toBe('file')
    expect(input.accept).toBe('image/*')
    expect(input.multiple).toBe(true)
    expect(input.hidden).toBe(true)
    const open = vi.spyOn(input, 'click').mockImplementation(() => undefined)
    await select(3)
    button('image').click()
    expect(open).toHaveBeenCalledTimes(1)
  })

  it('uploads picked files and inserts them at the caret, resetting the input', async () => {
    const up = uploader()
    const { container, instance, select } = await mount({ home: DOC }, { imageUploader: up })
    const input = container.querySelector('.wn-toolbar-file') as HTMLInputElement
    await select(5)
    await pick(container, [photo])
    expect(up).toHaveBeenCalledWith(photo)
    expect(instance.getContent()).toBe('alpha![beach](/media/5) one\nbeta two\ngamma three')
    expect(input.value).toBe('')
  })

  it('does nothing when the dialog is dismissed without a file', async () => {
    const up = uploader()
    const { container, select } = await mount({ home: DOC }, { imageUploader: up })
    await select(3)
    await pick(container, [])
    expect(up).not.toHaveBeenCalled()
  })

  it('is disabled inside fenced code', async () => {
    const { button, select } = await mount(
      { home: '```\ncode line\n```' },
      { imageUploader: uploader() },
    )
    await select(8)
    expect(button('image').disabled).toBe(true)
  })
})
