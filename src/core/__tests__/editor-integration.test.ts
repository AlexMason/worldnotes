// @vitest-environment happy-dom

// ─── End-to-end editor gate: mount → edit → undo → autosave ─────────────────
// Exercises the whole client pipeline over a PageStore with the real builder,
// the real CM6 view, and real (short) debounce timers. Typing is a user-event
// transaction on the view, exactly what CM6's input handling dispatches.

import { describe, it, expect, afterEach, vi } from 'vitest'
import { EditorView } from '@codemirror/view'
import { createEditor } from '../editor'
import { createMemoryPageStore } from '../memory-page-store'
import type { EditorOptions, PageStore } from '../types'

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function mountEditor(
  seed: Record<string, string>,
  options: EditorOptions = {},
  store: PageStore & { dump(): Record<string, string> } = createMemoryPageStore(seed),
) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const saves: { page: string; content: string }[] = []
  const instance = await createEditor(container, {
    pageStore: store,
    saveDebounceMs: 20,
    initialPage: 'home',
    onSave: (page, content) => saves.push({ page, content }),
    ...options,
  }).mount()
  const view = EditorView.findFromDOM(container.querySelector<HTMLElement>('.cm-editor')!)!
  /** Replace the whole document as typed input. */
  const type = (text: string): void =>
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: text },
      userEvent: 'input.type',
    })
  const key = (init: KeyboardEventInit): void => {
    view.contentDOM.dispatchEvent(
      new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }),
    )
  }
  return { container, store, saves, instance, view, type, key }
}

afterEach(() => {
  vi.useRealTimers()
  document.body.innerHTML = ''
})

describe('editor autosave integration', () => {
  it('hydrates the initial page from the store on mount', async () => {
    const onPageLoad = vi.fn()
    const { instance } = await mountEditor({ home: '# Seeded home' }, { onPageLoad })
    expect(instance.getContent()).toBe('# Seeded home')
    expect(onPageLoad).toHaveBeenCalledExactlyOnceWith('home', '# Seeded home')
  })

  it('initialContent paints without asking the store', async () => {
    const store = createMemoryPageStore({ home: 'stored' })
    const load = vi.spyOn(store, 'load')
    const { instance } = await mountEditor({}, { initialContent: 'embedded' }, store)
    expect(instance.getContent()).toBe('embedded')
    expect(load).not.toHaveBeenCalled()
  })

  it('seeds default content for a brand-new page and does not save it yet', async () => {
    const { instance, store } = await mountEditor({})
    expect(instance.getContent()).toContain('Welcome to your world')
    await sleep(60)
    expect(store.dump()).toEqual({})
  })

  it('typing persists via debounced save; undo autosaves the reverted content', async () => {
    const { store, saves, instance, type } = await mountEditor({ home: '# Base' })

    type('# Base typed')
    await sleep(60)
    expect(store.dump()['home']).toBe('# Base typed')
    expect(saves).toEqual([{ page: 'home', content: '# Base typed' }])

    // Undo reverts to the loaded baseline (never past it) and autosaves.
    expect(instance.canUndo()).toBe(true)
    expect(instance.undo()).toBe(true)
    expect(instance.getContent()).toBe('# Base')
    expect(instance.canUndo()).toBe(false)
    expect(instance.undo()).toBe(false)
    await sleep(60)
    expect(store.dump()['home']).toBe('# Base')
    expect(saves.map((s) => s.content)).toEqual(['# Base typed', '# Base'])

    expect(instance.canRedo()).toBe(true)
    expect(instance.redo()).toBe(true)
    await sleep(60)
    expect(store.dump()['home']).toBe('# Base typed')
  })

  it('rapid typing collapses into one debounced save', async () => {
    const { store, saves, type } = await mountEditor({ home: '' })
    for (const text of ['a', 'ab', 'abc', 'abcd']) {
      type(text)
      await sleep(5)
    }
    await sleep(60)
    expect(store.dump()['home']).toBe('abcd')
    expect(saves).toHaveLength(1)
  })

  it('setContent (server text) is undoable but never schedules a save', async () => {
    const { saves, instance } = await mountEditor({ home: 'mine' })
    instance.setContent('theirs')
    expect(instance.getContent()).toBe('theirs')
    await sleep(60)
    expect(saves).toEqual([])
    expect(instance.undo()).toBe(true)
    expect(instance.getContent()).toBe('mine')
  })

  it('setContent changes only the differing span: the caret stays, undo restores, no save', async () => {
    const { saves, instance, view } = await mountEditor({ home: 'alpha beta gamma' })
    vi.useFakeTimers()
    view.dispatch({ selection: { anchor: 13 } }) // inside "gamma"
    instance.setContent('alpha BETA gamma')
    expect(instance.getContent()).toBe('alpha BETA gamma')
    // A whole-document replace would have mapped the caret to an edge.
    expect(view.state.selection.main.head).toBe(13)
    await vi.advanceTimersByTimeAsync(1000)
    expect(saves).toEqual([])
    expect(instance.undo()).toBe(true)
    expect(instance.getContent()).toBe('alpha beta gamma')
  })

  it('Mod-s saves at once and clears the pending debounce', async () => {
    const { saves, type, key } = await mountEditor({ home: 'x' }, { saveDebounceMs: 5000 })
    vi.useFakeTimers()
    type('edited')
    expect(saves).toHaveLength(0)
    key({ key: 's', ctrlKey: true })
    await vi.advanceTimersByTimeAsync(0)
    expect(saves).toEqual([{ page: 'home', content: 'edited' }])
    await vi.advanceTimersByTimeAsync(10_000)
    expect(saves).toHaveLength(1)
  })

  it('a text-changing shortcut schedules the debounced save', async () => {
    const { saves, view, key } = await mountEditor({ home: 'alpha\nbeta' })
    view.dispatch({ selection: { anchor: 7 } })
    key({ key: 'D', ctrlKey: true, shiftKey: true, keyCode: 68 })
    await sleep(60)
    expect(saves).toEqual([{ page: 'home', content: 'alpha\nbeta\nbeta' }])
  })

  it('a failed save shows a toast and keeps the text', async () => {
    const store = createMemoryPageStore({ home: 'x' })
    vi.spyOn(store, 'save').mockRejectedValue(new Error('down'))
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { container, instance, type } = await mountEditor({}, {}, store)
    type('kept')
    await sleep(60)
    expect(container.textContent).toContain('Failed to save page')
    expect(instance.getContent()).toBe('kept')
  })

  // ── Navigation ──────────────────────────────────────────────────────────

  it('clicking /Blog/First-Post opens blog/first-post with a clean trail', async () => {
    const onTrailChange = vi.fn()
    const { container, instance, view } = await mountEditor(
      {
        home: '# Home\n\n[Post](/Blog/First-Post) and [[other page]]\n',
        'blog/first-post': '# First Post\n\nBody.\n',
      },
      { onTrailChange },
    )

    const link = container.querySelector('[data-page="/Blog/First-Post"]') as HTMLElement
    expect(link).not.toBeNull()
    link.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
    link.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    await sleep(20)

    expect(instance.getCurrentPage()).toBe('blog/first-post')
    expect(instance.getTrail()).toEqual(['home', 'blog', 'first-post'])
    expect(instance.getContent()).toContain('Body.')
    expect(view.state.selection.main.head).toBe(0)
    expect(onTrailChange).toHaveBeenLastCalledWith(['home', 'blog', 'first-post'])
    for (const crumb of Array.from(container.querySelectorAll('.wn-crumb'))) {
      expect(crumb.textContent).not.toBe('')
    }
  })

  it('clicking a link to a missing page drops into a seeded editor (no 404, no save)', async () => {
    const { store, instance } = await mountEditor({ home: '# Home\n\nGo [[other page]].\n' })
    instance.navigate('other page')
    await sleep(60)
    expect(instance.getCurrentPage()).toBe('other-page')
    expect(instance.getContent()).toBe('# Other Page\n\n')
    expect(store.dump()).not.toHaveProperty('other-page')
  })

  it('refuses a target that is not a page address', async () => {
    const { container, instance } = await mountEditor({ home: 'x' })
    instance.navigate('https://evil.test/x')
    await sleep(0)
    expect(instance.getCurrentPage()).toBe('home')
    expect(container.textContent).toContain('is not a valid page address')
  })

  it('a failing load leaves the editor on the previous page with a toast', async () => {
    const store = createMemoryPageStore({ home: 'x' })
    const { container, instance } = await mountEditor({}, {}, store)
    vi.spyOn(store, 'load').mockRejectedValue(new Error('offline'))
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    instance.navigate('elsewhere')
    await sleep(0)
    expect(instance.getCurrentPage()).toBe('home')
    expect(instance.getContent()).toBe('x')
    expect(container.textContent).toContain('Failed to load the page')
  })

  it('each page keeps its own undo history across navigation', async () => {
    const { instance, type } = await mountEditor({ home: 'h', other: 'o' })
    type('h1')
    instance.navigate('other')
    await sleep(0)
    expect(instance.getContent()).toBe('o')
    expect(instance.canUndo()).toBe(false)
    type('o1')
    instance.navigate('home')
    await sleep(0)
    expect(instance.getContent()).toBe('h1')
    expect(instance.undo()).toBe(true)
    expect(instance.getContent()).toBe('h')
    instance.navigate('other')
    await sleep(0)
    expect(instance.getContent()).toBe('o1')
    expect(instance.undo()).toBe(true)
    expect(instance.getContent()).toBe('o')
  })

  it('breadcrumb crumbs navigate back up the trail', async () => {
    const { container, instance } = await mountEditor({ home: 'h', 'a/b': 'deep' })
    instance.navigate('a/b')
    await sleep(0)
    expect(instance.getTrail()).toEqual(['home', 'a', 'b'])
    const crumbs = container.querySelectorAll<HTMLElement>('.wn-breadcrumb .wn-crumb')
    crumbs[0]!.click()
    await sleep(0)
    expect(instance.getCurrentPage()).toBe('home')
    expect(instance.getContent()).toBe('h')
  })

  it('a pending save survives navigation and saves the ORIGINATING page', async () => {
    const { store, saves, instance, type } = await mountEditor({
      home: '# Base',
      'target-page': '# Target\n',
    })
    type('# Base edited')
    // Navigate BEFORE the debounce fires, to a page that does not exist.
    instance.navigate('never-typed-page')
    await sleep(60)
    expect(store.dump()['home']).toBe('# Base edited')
    expect(saves[0]?.page).toBe('home')
    expect(store.dump()).not.toHaveProperty('never-typed-page')
  })
})
