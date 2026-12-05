// @vitest-environment happy-dom

// ─── Editor page moves (core flow) ───────────────────────────────────────────

import { describe, it, expect, vi, afterEach } from 'vitest'
import { createPageMover } from '../editor-page-move'
import { createEditorState } from '../editor-state'
import { createPageSessions } from '../cm6/page-sessions'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { history, undoDepth } from '@codemirror/commands'
import { createEditor } from '../editor'
import { createMemoryPageStore } from '../memory-page-store'
import type { EditorOptions, PageMoveResult, PageStore } from '../types'
import type { NotificationSystem } from '../notifications'

function setup(opts: {
  move?: PageStore['move']
  load?: PageStore['load']
  initialPage?: string
  onPageMoved?: EditorOptions['onPageMoved']
  flushSaves?: () => Promise<boolean>
}) {
  const options: EditorOptions = {
    initialPage: opts.initialPage ?? 'projects/acme',
    homeSlug: 'home',
    onPageMoved: opts.onPageMoved,
  }
  const state = createEditorState(options)
  const sessions = createPageSessions((doc) => EditorState.create({ doc, extensions: history() }))
  /** Session text helpers: `edit` appends an undoable change. */
  const buffers = {
    seed: (slug: string, text: string): void => void sessions.fresh(slug, text),
    edit(slug: string, text: string): void {
      const s = sessions.get(slug)!
      sessions.set(slug, s.update({ changes: { from: 0, to: s.doc.length, insert: text } }).state)
    },
    text: (slug: string): string | undefined => sessions.get(slug)?.doc.toString(),
    canUndo: (slug: string): boolean => undoDepth(sessions.get(slug)!) > 0,
  }
  const events: string[] = []
  const refresh = vi.fn(() => events.push('refresh'))
  const notify = vi.fn(() => 'id')
  const notifications = {
    notify,
    dismiss: vi.fn(),
    destroy: vi.fn(),
  } as unknown as NotificationSystem
  const pageStore: PageStore = {
    load: opts.load ?? (async () => null),
    save: async () => undefined,
    ...(opts.move ? { move: opts.move } : {}),
  }
  const mover = createPageMover({
    state,
    pageStore,
    notifications,
    options,
    flushSaves: opts.flushSaves ?? (async () => true),
    retargetSave: vi.fn(),
    renameSession: (from, to) => sessions.rename(from, to),
    dropSession: (slug) => sessions.drop(slug),
    textOf: buffers.text,
    reloadSession: (slug, text) => void sessions.fresh(slug, text),
    refresh,
  })
  return { mover, state, buffers, refresh, notify, events }
}

const okResult = (moved: [string, string][], rewritten: string[] = []): PageMoveResult => ({
  ok: true,
  moved: moved.map(([from, to]) => ({ from, to })),
  rewritten,
})

describe('createPageMover', () => {
  it('flushes pending saves BEFORE asking the store to move', async () => {
    const order: string[] = []
    const { mover } = setup({
      flushSaves: async () => {
        order.push('flush')
        return true
      },
      move: async () => {
        order.push('move')
        return okResult([['projects/acme', 'clients/acme']])
      },
    })
    await mover.movePage('clients/acme')
    expect(order).toEqual(['flush', 'move'])
  })

  it('re-keys moved buffers (history kept), moves the trail, then repaints', async () => {
    const onPageMoved = vi.fn()
    const { mover, state, buffers, events } = setup({
      onPageMoved: (...args) => {
        events.push('onPageMoved')
        onPageMoved(...args)
      },
      move: async () =>
        okResult([
          ['projects/acme', 'clients/acme'],
          ['projects/acme/notes', 'clients/acme/notes'],
        ]),
    })
    buffers.seed('projects/acme', 'v1')
    buffers.edit('projects/acme', 'v2')
    buffers.seed('projects/acme/notes', 'n')

    await expect(mover.movePage('clients/acme')).resolves.toBeNull()

    expect(state.getCurrentPage()).toBe('clients/acme')
    expect(state.getTrail()).toEqual(['home', 'clients', 'acme'])
    expect(buffers.text('projects/acme')).toBeUndefined()
    expect(buffers.text('clients/acme')).toBe('v2')
    expect(buffers.canUndo('clients/acme')).toBe(true)
    expect(buffers.text('clients/acme/notes')).toBe('n')
    expect(onPageMoved).toHaveBeenCalledWith(
      'projects/acme',
      'clients/acme',
      expect.objectContaining({ ok: true }),
    )
    // The host hears about the move before the breadcrumb (onTrailChange) repaints.
    expect(events).toEqual(['onPageMoved', 'refresh'])
  })

  it('drops rewritten buffers and reloads the current page when its own text changed', async () => {
    const load = vi.fn(async () => 'server text')
    const { mover, buffers, notify } = setup({
      load,
      move: async () =>
        okResult([['projects/acme', 'clients/acme']], ['clients/acme', 'linker', 'other']),
    })
    buffers.seed('projects/acme', 'mine')
    buffers.seed('linker', 'stale [[/projects/acme]]')

    await mover.movePage('clients/acme')

    expect(load).toHaveBeenCalledWith('clients/acme')
    expect(buffers.text('clients/acme')).toBe('server text')
    expect(buffers.canUndo('clients/acme')).toBe(false)
    expect(buffers.text('linker')).toBeUndefined()
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'Moved to /clients/acme · links updated in 2 pages' }),
    )
  })

  it('reports store errors and leaves the editor untouched', async () => {
    const { mover, state, buffers, refresh } = setup({
      move: async () => ({ ok: false, error: 'a page already exists at /x' }),
    })
    buffers.seed('projects/acme', 'mine')
    await expect(mover.movePage('x')).resolves.toBe('a page already exists at /x')
    expect(state.getCurrentPage()).toBe('projects/acme')
    expect(buffers.text('projects/acme')).toBe('mine')
    expect(refresh).not.toHaveBeenCalled()

    const offline = setup({
      move: async () => {
        throw new Error('network')
      },
    })
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    await expect(offline.mover.movePage('x')).resolves.toMatch(/not moved/)
  })

  it('without store support there is nothing to move', async () => {
    const { mover } = setup({})
    expect(mover.canMove()).toBe(false)
    await expect(mover.movePage('x')).resolves.toMatch(/not supported/)
  })

  it('pageMoved re-keys a page moved elsewhere and follows it when current', () => {
    const onPageMoved = vi.fn()
    const { mover, state, buffers, notify } = setup({ onPageMoved })
    buffers.seed('projects/acme', 'mine')
    buffers.seed('elsewhere', 'e')

    mover.pageMoved('elsewhere', 'moved/elsewhere')
    expect(buffers.text('moved/elsewhere')).toBe('e')
    expect(state.getCurrentPage()).toBe('projects/acme')
    expect(onPageMoved).not.toHaveBeenCalled()

    mover.pageMoved('projects/acme', 'clients/acme')
    expect(state.getCurrentPage()).toBe('clients/acme')
    expect(buffers.text('clients/acme')).toBe('mine')
    expect(onPageMoved).toHaveBeenCalledWith('projects/acme', 'clients/acme', undefined)
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'This page was moved to /clients/acme' }),
    )
  })
})

describe('editor instance + moves', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('navigating to a former slug lands on the page where it lives now', async () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const base = createMemoryPageStore({ start: 'go', 'clients/acme': 'acme body' })
    const store: PageStore = {
      load: (page) => base.load(page === 'projects/acme' ? 'clients/acme' : page),
      save: (page, content) => base.save(page, content),
      canonicalOf: (page) => (page === 'projects/acme' ? 'clients/acme' : page),
    }
    const instance = await createEditor(container, {
      pageStore: store,
      initialPage: 'start',
      homeSlug: 'start',
      saveDebounceMs: 5000,
    }).mount()

    instance.navigate('projects/acme')
    await vi.waitFor(() => expect(instance.getCurrentPage()).toBe('clients/acme'))
    expect(instance.getContent()).toBe('acme body')
    expect(container.textContent).toContain('/projects/acme moved to /clients/acme')
  })

  it('pageMoved on the instance follows the current page', async () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const trails: string[][] = []
    const instance = await createEditor(container, {
      pageStore: createMemoryPageStore({ 'a/b': 'body' }),
      initialPage: 'a/b',
      homeSlug: 'home',
      saveDebounceMs: 5000,
      onTrailChange: (trail) => trails.push(trail),
    }).mount()

    const view = EditorView.findFromDOM(container.querySelector<HTMLElement>('.cm-editor')!)!
    view.dispatch({ changes: { from: 0, insert: 'my ' }, userEvent: 'input.type' })

    instance.pageMoved('a/b', 'c/d')
    expect(instance.getCurrentPage()).toBe('c/d')
    expect(instance.getContent()).toBe('my body')
    // The session was re-keyed, not reloaded: undo still reaches the edit.
    expect(instance.undo()).toBe(true)
    expect(instance.getContent()).toBe('body')
    expect(trails.at(-1)).toEqual(['home', 'c', 'd'])
  })

  it('a server rewrite of the shown page reloads it: server text, fresh history, toolbar resynced', async () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const base = createMemoryPageStore({ 'projects/acme': '**Acme** [[/projects/acme/x]]' })
    const store: PageStore = {
      load: (page) => base.load(page),
      save: (page, content) => base.save(page, content),
      move: async (from, to) => {
        // The server rewrote the page's own absolute link into its subtree.
        await base.save(to, 'Acme [[/clients/acme/x]] edited')
        return { ok: true, moved: [{ from, to }], rewritten: [to] }
      },
    }
    const instance = await createEditor(container, {
      pageStore: store,
      initialPage: 'projects/acme',
      homeSlug: 'home',
      saveDebounceMs: 5000,
    }).mount()
    const view = EditorView.findFromDOM(container.querySelector<HTMLElement>('.cm-editor')!)!
    const bold = container.querySelector<HTMLElement>('.wn-toolbar-btn[data-action="bold"]')!

    // An earlier edit (flushed by the move), then the caret inside the bold.
    view.dispatch({ changes: { from: view.state.doc.length, insert: ' edited' } })
    view.dispatch({ selection: { anchor: 3 } })
    await vi.waitFor(() => expect(bold.getAttribute('aria-pressed')).toBe('true'))

    instance.beginMovePage()
    const input = container.querySelector('.wn-move-input') as HTMLInputElement
    input.value = 'clients/acme'
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await vi.waitFor(() => expect(instance.getCurrentPage()).toBe('clients/acme'))

    expect(instance.getContent()).toBe('Acme [[/clients/acme/x]] edited')
    expect(instance.canUndo()).toBe(false)
    expect(bold.getAttribute('aria-pressed')).toBe('false')
  })
})

describe('moves never lose or delete edits', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('refuses to move when the flushed save failed', async () => {
    const move = vi.fn(async () => okResult([['projects/acme', 'x']]))
    const { mover, state } = setup({ move, flushSaves: async () => false })
    await expect(mover.movePage('x')).resolves.toMatch(/could not be saved/)
    expect(move).not.toHaveBeenCalled()
    expect(state.getCurrentPage()).toBe('projects/acme')
  })

  it('typing while the move is in flight: the pending save follows the page, never a blank save to the old slug', async () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const base = createMemoryPageStore({ 'projects/acme': '# Acme\n\n[[/projects/acme/x]]' })
    const saves: [string, string][] = []
    let release!: () => void
    const store: PageStore = {
      load: (page) => base.load(page),
      save: async (page, content) => {
        saves.push([page, content])
      },
      move: async (from, to) => {
        await new Promise<void>((r) => (release = r))
        // The server rewrote the page's own absolute link into its subtree.
        await base.save(to, '# Acme\n\n[[/clients/acme/x]]')
        return { ok: true, moved: [{ from, to }], rewritten: [to] }
      },
    }
    const instance = await createEditor(container, {
      pageStore: store,
      initialPage: 'projects/acme',
      homeSlug: 'home',
      saveDebounceMs: 20,
    }).mount()

    instance.beginMovePage()
    const input = container.querySelector('.wn-move-input') as HTMLInputElement
    input.value = 'clients/acme'
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))

    // Typed during the move: arms a debounced save for projects/acme.
    EditorView.findFromDOM(container.querySelector<HTMLElement>('.cm-editor')!)!.dispatch({
      changes: { from: 0, insert: 'typed ' },
      userEvent: 'input.type',
    })
    release()

    await vi.waitFor(() => expect(instance.getCurrentPage()).toBe('clients/acme'))
    await vi.waitFor(() => expect(saves.length).toBeGreaterThan(0))
    await new Promise((r) => setTimeout(r, 60))

    // The typed text survives (the server reload did not clobber it) and is
    // saved under the NEW slug; no blank save was ever sent.
    expect(instance.getContent()).toContain('typed ')
    expect(saves.every(([, content]) => content.trim() !== '')).toBe(true)
    expect(saves.at(-1)![0]).toBe('clients/acme')
    expect(saves.at(-1)![1]).toContain('typed ')
  })
})
