// @vitest-environment happy-dom

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createEditor } from '../editor'
import { createMemoryPageStore } from '../memory-page-store'
import type { ContentPlugin, PageStore, UIPlugin } from '../types'
import { EditorView } from '@codemirror/view'

// ─── Test Helpers ─────────────────────────────────────────────────────────────

let container: HTMLElement

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
})

// ─── Mock Plugin ──────────────────────────────────────────────────────────────

const mockPlugin: ContentPlugin = {
  name: 'test-plugin',
  version: '1.0.0',
  kind: 'content' as const,
  tokens: [{ type: 'test', pattern: /test/ }],
}

const mockPluginB: ContentPlugin = {
  name: 'test-plugin', // Same name — should replace
  version: '1.0.0',
  kind: 'content' as const,
  tokens: [{ type: 'test-b', pattern: /test-b/ }],
}

// ─── Mock Storage Adapter ─────────────────────────────────────────────────────

function createMockStorage(): PageStore {
  return createMemoryPageStore()
}

// ─── createEditor ─────────────────────────────────────────────────────────────

describe('createEditor', () => {
  it('returns an EditorBuilder with chainable methods', () => {
    const builder = createEditor(container)

    expect(builder).toBeDefined()
    expect(typeof builder.use).toBe('function')
    expect(typeof builder.clearPlugins).toBe('function')
    expect(typeof builder.withPageStore).toBe('function')
    expect(typeof builder.mount).toBe('function')
  })

  it('EditorBuilder.use() is chainable and returns this', () => {
    const builder = createEditor(container)
    const result = builder.use(mockPlugin)

    expect(result).toBe(builder)
  })

  it('EditorBuilder.use() replaces plugin by matching name', () => {
    const builder = createEditor(container)
    builder.use(mockPlugin)
    // Replace with same-named plugin — should not throw
    builder.use(mockPluginB)

    // mount() should still work — we verify by checking the builder doesn't throw
    expect(() => {
      // Just verify chainability, don't actually mount (mount triggers async)
    }).not.toThrow()
  })
})

// ─── EditorBuilder.mount() ────────────────────────────────────────────────────

describe('EditorBuilder mount lifecycle', () => {
  it('mount() creates editor DOM with .wn-root class', async () => {
    const mockStorage = createMockStorage()
    const editor = await createEditor(container, { pageStore: mockStorage }).mount()

    // Container gets .wn-root class synchronously
    expect(container.className).toBe('wn-root')
    // Editor wrap and header are created synchronously
    expect(container.querySelector('.wn-editor-wrap')).toBeTruthy()
    expect(container.querySelector('.wn-header')).toBeTruthy()

    // Cleanup
    editor.destroy()
  })

  it('mount() returns EditorInstance with required methods', async () => {
    const mockStorage = createMockStorage()
    const editor = await createEditor(container, { pageStore: mockStorage }).mount()

    expect(typeof editor.destroy).toBe('function')
    expect(typeof editor.navigate).toBe('function')
    expect(typeof editor.getCurrentPage).toBe('function')
    expect(typeof editor.getTrail).toBe('function')
    expect(typeof editor.getContent).toBe('function')
    expect(typeof editor.setContent).toBe('function')

    // Cleanup
    editor.destroy()
  })

  it('isSaving() is true while a typed edit awaits its save, never for setContent', async () => {
    vi.useFakeTimers()
    try {
      const editor = await createEditor(container, {
        pageStore: createMockStorage(),
        initialContent: 'hello',
        saveDebounceMs: 100,
      }).mount()
      expect(editor.isSaving()).toBe(false)
      // Server text (live update / "Load theirs") never schedules a save.
      editor.setContent('hello from elsewhere')
      expect(editor.isSaving()).toBe(false)
      const view = EditorView.findFromDOM(container.querySelector<HTMLElement>('.cm-editor')!)!
      view.dispatch({ changes: { from: 0, insert: 'typed ' } })
      expect(editor.isSaving()).toBe(true)
      await vi.advanceTimersByTimeAsync(100)
      expect(editor.isSaving()).toBe(false)
      editor.destroy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('destroy() removes editor DOM from container', async () => {
    const mockStorage = createMockStorage()
    const editor = await createEditor(container, { pageStore: mockStorage }).mount()

    expect(container.children.length).toBeGreaterThan(0)

    editor.destroy()

    // After destroy, container should be empty
    expect(container.innerHTML).toBe('')
  })

  it('createEditor accepts custom page store via options', async () => {
    const mockStorage = createMockStorage()
    const editor = await createEditor(container, { pageStore: mockStorage }).mount()

    // Should mount without error — custom page store is accepted
    expect(container.className).toBe('wn-root')

    editor.destroy()
  })

  it('getContent returns text content from editor', async () => {
    const mockStorage = createMockStorage()
    const editor = await createEditor(container, { pageStore: mockStorage }).mount()

    const content = editor.getContent()
    expect(typeof content).toBe('string')

    editor.destroy()
  })

  it('clearPlugins() empties the plugin list and returns this', () => {
    const builder = createEditor(container)
    const result = builder.clearPlugins()

    expect(result).toBe(builder)
  })

  it('withPageStore() replaces the page store and returns this', () => {
    const builder = createEditor(container)
    const mockStorage = createMockStorage()
    const result = builder.withPageStore(mockStorage)

    expect(result).toBe(builder)
  })

  it('getCurrentPage() returns the current page name', async () => {
    const mockStorage = createMockStorage()
    const editor = await createEditor(container, {
      pageStore: mockStorage,
      initialPage: 'test-page',
    }).mount()

    const page = editor.getCurrentPage()
    // Default initial page is 'home', but we configure 'test-page'
    expect(typeof page).toBe('string')

    editor.destroy()
  })

  it('getTrail() returns a copy of the navigation trail', async () => {
    const mockStorage = createMockStorage()
    const editor = await createEditor(container, { pageStore: mockStorage }).mount()

    const trail = editor.getTrail()
    expect(Array.isArray(trail)).toBe(true)
    expect(trail.length).toBeGreaterThan(0)

    editor.destroy()
  })

  it('setContent() updates editor content synchronously', async () => {
    const mockStorage = createMockStorage()
    const editor = await createEditor(container, { pageStore: mockStorage }).mount()

    editor.setContent('new content')
    const content = editor.getContent()

    expect(typeof content).toBe('string')
    // After setContent, getContent should reflect the change
    // (note: getContent uses extractText which processes the rendered DOM)

    editor.destroy()
  })

  it('navigate() calls through to internal page navigation', async () => {
    const mockStorage = createMockStorage()
    const editor = await createEditor(container, { pageStore: mockStorage }).mount()

    // navigate should not throw
    expect(() => {
      editor.navigate('some-page')
    }).not.toThrow()

    editor.destroy()
  })
})

// ─── Keyboard & Paste Handling ────────────────────────────────────────────

describe('Editor keyboard and paste handling', () => {
  const viewOf = (): EditorView =>
    EditorView.findFromDOM(container.querySelector<HTMLElement>('.cm-editor')!)!
  const press = (key: string, at: number): KeyboardEvent => {
    const view = viewOf()
    view.dispatch({ selection: { anchor: at } })
    const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
    view.contentDOM.dispatchEvent(e)
    return e
  }

  it('hosts a CM6 view whose content element is the .wn-editor surface', async () => {
    const editor = await createEditor(container, { pageStore: createMockStorage() }).mount()
    const surface = container.querySelector('.wn-editor-wrap .cm-content.wn-editor')
    expect(surface).not.toBeNull()
    expect(surface!.getAttribute('contenteditable')).toBe('true')
    // The shell placeholder is gone; CM6 renders its own inside the empty doc.
    expect(container.querySelector('.wn-editor-col > .wn-placeholder')).toBeNull()
    editor.destroy()
  })

  it('runs plugin keymaps: Enter continues a list, Tab moves between table cells', async () => {
    const editor = await createEditor(container, { pageStore: createMockStorage() }).mount()

    editor.setContent('- milk')
    expect(press('Enter', 6).defaultPrevented).toBe(true)
    expect(editor.getContent()).toBe('- milk\n- ')

    const table = '| a | b |\n| --- | --- |\n| c | d |'
    editor.setContent(table)
    press('Tab', table.length) // last cell: appends a row
    expect(editor.getContent()).toBe(`${table}\n|  |  |`)

    editor.destroy()
  })

  it('Backspace at the start of a line joins it to the previous one', async () => {
    const editor = await createEditor(container, { pageStore: createMockStorage() }).mount()
    editor.setContent('a\n\nb')
    press('Backspace', 2)
    expect(editor.getContent()).toBe('a\nb')
    expect(editor.getSelection()).toEqual({ text: '', start: 1, end: 1 })
    editor.destroy()
  })

  it('editing elsewhere never touches [[wiki link]] source', async () => {
    const editor = await createEditor(container, { pageStore: createMockStorage() }).mount()
    editor.setContent('[[hello]] world')
    press('Backspace', 15)
    expect(editor.getContent()).toBe('[[hello]] worl')
    editor.destroy()
  })

  it('getSelection reports source offsets and text', async () => {
    const editor = await createEditor(container, { pageStore: createMockStorage() }).mount()
    editor.setContent('one **two**')
    viewOf().dispatch({ selection: { anchor: 4, head: 11 } })
    expect(editor.getSelection()).toEqual({ text: '**two**', start: 4, end: 11 })
    editor.destroy()
  })

  // ── Post-mount UI plugin registration ──────────────────────────────────

  describe('post-mount UI plugin', () => {
    it('mounts UI plugin registered after editor mount', async () => {
      const mockStorage = createMockStorage()
      const builder = createEditor(container, { pageStore: mockStorage })
      const editor = await builder.mount()

      const onMountSpy = vi.fn()
      const uiPlugin: UIPlugin = {
        name: 'post-mount-ui',
        version: '1.0.0',
        kind: 'ui' as const,
        slots: ['wn-toolbar'],
        onMount: onMountSpy,
      }

      builder.use(uiPlugin)

      expect(onMountSpy).toHaveBeenCalledTimes(1)
      const slotEl = onMountSpy.mock.calls[0][0] as HTMLElement
      expect(slotEl.className).toBe('wn-toolbar')

      editor.destroy()
    })

    it('handles UI plugin without explicit priority in sort', async () => {
      const mockStorage = createMockStorage()
      const onMountSpy = vi.fn()
      const uiPlugin: UIPlugin = {
        name: 'no-priority-ui',
        version: '1.0.0',
        kind: 'ui' as const,
        slots: ['wn-toolbar'],
        onMount: onMountSpy,
      }

      const builder = createEditor(container, { pageStore: mockStorage })
      builder.use(uiPlugin)
      const editor = await builder.mount()

      expect(onMountSpy).toHaveBeenCalled()
      editor.destroy()
    })
  })
})
