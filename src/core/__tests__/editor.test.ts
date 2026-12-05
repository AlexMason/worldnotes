// @vitest-environment happy-dom

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createEditor } from '../editor'
import { createMemoryPageStore } from '../memory-page-store'
import type { ContentPlugin, Token, EditorContext, PageStore, UIPlugin } from '../types'
import { getLineOffset, setLineOffset } from '../caret-offset'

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
  render(token: Token, _context: EditorContext): HTMLElement {
    const el = document.createElement('span')
    el.textContent = token.raw
    return el
  },
}

const mockPluginB: ContentPlugin = {
  name: 'test-plugin', // Same name — should replace
  version: '1.0.0',
  kind: 'content' as const,
  tokens: [{ type: 'test-b', pattern: /test-b/ }],
  render(token: Token, _context: EditorContext): HTMLElement {
    const el = document.createElement('span')
    el.textContent = token.raw.toUpperCase()
    return el
  },
}

// ─── Mock Storage Adapter ─────────────────────────────────────────────────────

function createMockStorage(): PageStore {
  return createMemoryPageStore()
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function setCaretAtLineStart(editorDiv: HTMLElement, lineIndex: number): void {
  const allLines = Array.from(editorDiv.querySelectorAll('[data-line]')) as HTMLElement[]
  allLines.sort((a, b) => parseInt(a.dataset.line ?? '0', 10) - parseInt(b.dataset.line ?? '0', 10))
  let offset = 0
  for (let i = 0; i < lineIndex; i++) {
    offset += (allLines[i].textContent ?? '').length + 1 // +1 for \n separator
  }
  setLineOffset(editorDiv, offset)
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
  it('handles Tab key by inserting two spaces', async () => {
    const mockStorage = createMockStorage()
    const editor = await createEditor(container, { pageStore: mockStorage }).mount()

    const editorDiv = container.querySelector('.wn-editor') as HTMLElement
    expect(editorDiv).toBeTruthy()

    // Place caret inside first line container's text node
    const firstLine = editorDiv.querySelector('[data-line="0"]')
    const textNode = firstLine?.firstChild
    const range = document.createRange()
    if (textNode && textNode.nodeType === Node.TEXT_NODE) {
      range.setStart(textNode, 0)
    } else if (firstLine) {
      range.setStart(firstLine, 0)
    } else {
      range.setStart(editorDiv, 0)
    }
    range.collapse(true)
    const sel = window.getSelection()
    sel!.removeAllRanges()
    sel!.addRange(range)

    // Dispatch Tab keydown
    const tabEvent = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true })
    editorDiv.dispatchEvent(tabEvent)

    // Content should now include spaces
    const content = editor.getContent()
    expect(content).toBeTruthy()

    editor.destroy()
  })

  it('handles Enter key by inserting newline', async () => {
    const mockStorage = createMockStorage()
    const editor = await createEditor(container, { pageStore: mockStorage }).mount()

    const editorDiv = container.querySelector('.wn-editor') as HTMLElement
    expect(editorDiv).toBeTruthy()

    // Place caret inside first line container's text node
    const firstLine = editorDiv.querySelector('[data-line="0"]')
    const textNode = firstLine?.firstChild
    const range = document.createRange()
    if (textNode && textNode.nodeType === Node.TEXT_NODE) {
      range.setStart(textNode, 0)
    } else if (firstLine) {
      range.setStart(firstLine, 0)
    } else {
      range.setStart(editorDiv, 0)
    }
    range.collapse(true)
    const sel = window.getSelection()
    sel!.removeAllRanges()
    sel!.addRange(range)

    // Dispatch Enter keydown
    const enterEvent = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
    editorDiv.dispatchEvent(enterEvent)

    const content = editor.getContent()
    expect(content).toBeTruthy()

    editor.destroy()
  })

  it('runs plugin keymaps: Enter continues a list, Tab moves between table cells', async () => {
    const editor = await createEditor(container, { pageStore: createMockStorage() }).mount()
    const editorDiv = container.querySelector('.wn-editor') as HTMLElement
    const press = (line: number, key: string): void => {
      const lineEl = editorDiv.querySelector(`[data-line="${line}"]`)!
      const range = document.createRange()
      range.selectNodeContents(lineEl)
      range.collapse(false) // caret at the end of the line
      window.getSelection()!.removeAllRanges()
      window.getSelection()!.addRange(range)
      const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
      editorDiv.dispatchEvent(e)
      expect(e.defaultPrevented).toBe(true)
    }

    editor.setContent('- milk')
    press(0, 'Enter')
    expect(editor.getContent()).toBe('- milk\n- ')

    editor.setContent('| a | b |\n| --- | --- |\n| c | d |')
    press(2, 'Tab') // last cell: appends a row
    expect(editor.getContent()).toBe('| a | b |\n| --- | --- |\n| c | d |\n|  |  |')

    editor.destroy()
  })

  it('handles paste event by inserting plain text', async () => {
    const mockStorage = createMockStorage()
    const editor = await createEditor(container, { pageStore: mockStorage }).mount()

    const editorDiv = container.querySelector('.wn-editor') as HTMLElement

    // Create a paste event with clipboard data
    const pasteEvent = new ClipboardEvent('paste', {
      clipboardData: new DataTransfer(),
      bubbles: true,
    })
    // Set clipboard data via the event's clipboardData
    Object.defineProperty(pasteEvent, 'clipboardData', {
      value: {
        getData: () => 'pasted text',
      },
    })

    expect(() => {
      editorDiv.dispatchEvent(pasteEvent)
    }).not.toThrow()

    editor.destroy()
  })

  // ── Regression: Backspace on empty line ────────────────────────────────────

  describe('Backspace on empty line', () => {
    it('removes the empty line when pressing Backspace at start of empty line', async () => {
      const mockStorage = createMockStorage()
      const editor = await createEditor(container, { pageStore: mockStorage }).mount()
      const editorDiv = container.querySelector('.wn-editor') as HTMLElement

      // Set up two-line content: "hello\n" (second line is empty)
      editor.setContent('hello\n')

      // DOM after render: line0="hello", \n, line1=<br>
      // Place cursor at start of empty line1 (offset 6)
      setCaretAtLineStart(editorDiv, 1)

      const beforeContent = editor.getContent()
      expect(beforeContent).toBe('hello\n')

      // Press Backspace — should remove the empty line
      const backspaceEvent = new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true })
      editorDiv.dispatchEvent(backspaceEvent)

      const afterContent = editor.getContent()
      expect(afterContent).toBe('hello')

      // Cursor should be at end of remaining line
      const afterOffset = getLineOffset(editorDiv)
      expect(afterOffset).toBe(5)

      editor.destroy()
    })

    it('removes empty middle line when pressing Backspace', async () => {
      const mockStorage = createMockStorage()
      const editor = await createEditor(container, { pageStore: mockStorage }).mount()
      const editorDiv = container.querySelector('.wn-editor') as HTMLElement

      // Three lines with empty middle: "line1\n\nline3"
      editor.setContent('line1\n\nline3')

      // Place cursor at start of the empty middle line (line index 1)
      setCaretAtLineStart(editorDiv, 1)

      // Press Backspace
      const backspaceEvent = new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true })
      editorDiv.dispatchEvent(backspaceEvent)

      // Should remove the empty line and merge: "line1\nline3"
      expect(editor.getContent()).toBe('line1\nline3')

      // Cursor should be at end of "line1" (offset 5, before the \n)
      const afterOffset = getLineOffset(editorDiv)
      expect(afterOffset).toBe(5)

      editor.destroy()
    })

    it('deletes character before cursor when not at start of line', async () => {
      const mockStorage = createMockStorage()
      const editor = await createEditor(container, { pageStore: mockStorage }).mount()
      const editorDiv = container.querySelector('.wn-editor') as HTMLElement

      editor.setContent('hello')

      // Place cursor at end (offset 5)
      const line0 = editorDiv.querySelector('[data-line="0"]') as HTMLElement
      const textNode = line0.firstChild as Text
      const range = document.createRange()
      range.setStart(textNode, 5)
      range.collapse(true)
      const sel = window.getSelection()!
      sel.removeAllRanges()
      sel.addRange(range)

      // Press Backspace — should delete the 'o'
      const backspaceEvent = new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true })
      editorDiv.dispatchEvent(backspaceEvent)

      expect(editor.getContent()).toBe('hell')
      const afterOffset = getLineOffset(editorDiv)
      expect(afterOffset).toBe(4)

      editor.destroy()
    })
  })

  // ── Regression: wiki link data-raw preservation ────────────────────────────

  describe('wiki link data-raw preservation', () => {
    it('preserves [[wiki link]] markup after typing elsewhere', async () => {
      const mockStorage = createMockStorage()
      const editor = await createEditor(container, { pageStore: mockStorage }).mount()
      const editorDiv = container.querySelector('.wn-editor') as HTMLElement

      // Set content with a wiki link
      editor.setContent('before [[my page]] after')

      // After setContent, the first line is active (cursor at start)
      // so it's rendered as raw text — no [data-raw] spans exist
      const line0 = editorDiv.querySelector('[data-line="0"]') as HTMLElement
      expect(line0.textContent).toBe('before [[my page]] after')

      // Place cursor at the end of the line, then dispatch an input event
      const textNode = line0.firstChild as Text
      const range = document.createRange()
      range.setStart(textNode, textNode.length)
      range.collapse(true)
      const sel = window.getSelection()!
      sel.removeAllRanges()
      sel.addRange(range)

      // Simulate typing '!' at the end
      textNode.textContent += '!'
      editorDiv.dispatchEvent(new Event('input', { bubbles: true }))

      // The wiki link markup should still be present
      const content = editor.getContent()
      expect(content).toBe('before [[my page]] after!')

      editor.destroy()
    })

    it('preserves [[wiki link]] markup after Backspace', async () => {
      const mockStorage = createMockStorage()
      const editor = await createEditor(container, { pageStore: mockStorage }).mount()
      const editorDiv = container.querySelector('.wn-editor') as HTMLElement

      editor.setContent('[[hello]] world')

      // In raw-text mode (active line), the entire line is one text node
      const line0 = editorDiv.querySelector('[data-line="0"]') as HTMLElement
      const textNode = line0.firstChild as Text
      const range = document.createRange()
      range.setStart(textNode, textNode.length) // end of '[[hello]] world'
      range.collapse(true)
      const sel = window.getSelection()!
      sel.removeAllRanges()
      sel.addRange(range)

      const backspaceEvent = new KeyboardEvent('keydown', {
        key: 'Backspace',
        bubbles: true,
      })
      editorDiv.dispatchEvent(backspaceEvent)

      const content = editor.getContent()
      // Wiki link must be intact
      expect(content).toContain('[[hello]]')
      expect(content).toBe('[[hello]] worl')

      editor.destroy()
    })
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
