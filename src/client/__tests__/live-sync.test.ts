// ─── Editor live sync (fake EventSource, store and editor) ───────────────────

import { describe, it, expect, vi } from 'vitest'
import { createLiveSync, type LiveSyncDeps } from '../live-sync'
import type { PageSnapshotDto } from '../api-page-store'
import type { LivePageState } from '../../shared/dto'
import type { ToastOptions } from '../../core/types'

class FakeEventSource {
  readonly listeners: ((e: { data: string }) => void)[] = []
  closed = false
  constructor(readonly url: string) {}
  addEventListener(_type: string, fn: (e: { data: string }) => void): void {
    this.listeners.push(fn)
  }
  close(): void {
    this.closed = true
  }
  emit(state: LivePageState): void {
    for (const fn of this.listeners) fn({ data: JSON.stringify(state) })
  }
}

function snap(slug: string, version: number, content: string): PageSnapshotDto {
  return { slug, title: slug, content, version }
}

/** A world with one page `a` at v1 whose buffer equals the server text. */
function setup() {
  const sources: FakeEventSource[] = []
  const versions = new Map<string, number>([['a', 1]])
  const synced = new Map<string, string>([['a', 'v1 text']])
  let content = 'v1 text'
  let saving = false
  const server = new Map<string, PageSnapshotDto>([['a', snap('a', 1, 'v1 text')]])

  const editor = {
    getContent: () => content,
    setContent: vi.fn((text: string) => (content = text)),
    isSaving: () => saving,
    notify: vi.fn((_options: ToastOptions) => 'id'),
  }
  const store = {
    versionOf: (page: string) => versions.get(page) ?? null,
    syncedText: (page: string) => synced.get(page) ?? null,
    snapshot: vi.fn(async (page: string) => server.get(page) ?? null),
    adopt: vi.fn((s: PageSnapshotDto) => {
      versions.set(s.slug, s.version)
      synced.set(s.slug, s.content)
    }),
  }
  const deps: LiveSyncDeps = {
    store,
    editor: () => editor,
    conflict: vi.fn(),
    goTo: vi.fn(),
    eventSource: (url) => {
      const es = new FakeEventSource(url)
      sources.push(es)
      return es as unknown as EventSource
    },
  }
  const live = createLiveSync(deps)
  return {
    live,
    deps,
    editor,
    store,
    server,
    sources,
    stream: () => sources[sources.length - 1]!,
    type: (text: string) => (content = text),
    setSaving: (value: boolean) => (saving = value),
  }
}

/** Let the evaluation's snapshot fetch resolve (no timers involved). */
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve()
}

describe('createLiveSync', () => {
  it('follows the page stream by slug and switches streams on navigation', () => {
    const t = setup()
    t.live.follow('a/b c')
    expect(t.stream().url).toBe('/api/page-events?slug=a%2Fb%20c')
    t.live.follow('a/b c') // unchanged: no new stream
    expect(t.sources).toHaveLength(1)
    t.live.follow('other')
    expect(t.sources[0]!.closed).toBe(true)
    expect(t.stream().url).toBe('/api/page-events?slug=other')
  })

  it('applies a remote save to a clean buffer and says so', async () => {
    const t = setup()
    t.live.follow('a')
    t.server.set('a', snap('a', 2, 'remote text'))
    t.stream().emit({ version: 2 })
    await settle()
    expect(t.store.adopt).toHaveBeenCalledWith(snap('a', 2, 'remote text'))
    expect(t.editor.setContent).toHaveBeenCalledWith('remote text')
    expect(t.editor.notify).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'Updated with changes from elsewhere' }),
    )
    expect(t.deps.conflict).not.toHaveBeenCalled()
  })

  it('does nothing for the version it already holds (its own save echoed back)', async () => {
    const t = setup()
    t.live.follow('a')
    t.stream().emit({ version: 1 })
    await settle()
    expect(t.store.snapshot).not.toHaveBeenCalled()
  })

  it('raises the conflict toast for unsaved changes without adopting', async () => {
    const t = setup()
    t.live.follow('a')
    t.type('my unsaved edit')
    t.server.set('a', snap('a', 2, 'remote text'))
    t.stream().emit({ version: 2 })
    await settle()
    expect(t.deps.conflict).toHaveBeenCalledWith(snap('a', 2, 'remote text'))
    expect(t.store.adopt).not.toHaveBeenCalled()
    expect(t.editor.setContent).not.toHaveBeenCalled()
  })

  it('waits while a save is pending, then applies on recheck', async () => {
    const t = setup()
    t.live.follow('a')
    t.setSaving(true)
    t.server.set('a', snap('a', 2, 'remote text'))
    t.stream().emit({ version: 2 })
    await settle()
    expect(t.store.snapshot).not.toHaveBeenCalled()
    t.setSaving(false)
    t.live.recheck()
    await settle()
    expect(t.editor.setContent).toHaveBeenCalledWith('remote text')
  })

  it('re-checks on its own when the pending save failed (no onSave)', async () => {
    vi.useFakeTimers()
    try {
      const t = setup()
      t.live.follow('a')
      t.setSaving(true)
      t.server.set('a', snap('a', 2, 'remote text'))
      t.stream().emit({ version: 2 })
      await settle()
      t.setSaving(false) // the save failed: nothing calls recheck()
      await vi.advanceTimersByTimeAsync(2000)
      expect(t.editor.setContent).toHaveBeenCalledWith('remote text')
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not apply a snapshot whose version it already holds', async () => {
    const t = setup()
    t.live.follow('a')
    // The event says v2, but the fetch still sees v1 (or our own save landed).
    t.stream().emit({ version: 2 })
    await settle()
    expect(t.store.snapshot).toHaveBeenCalledOnce()
    expect(t.store.adopt).not.toHaveBeenCalled()
  })

  it('a moved page: a clean buffer goes to the new address, a dirty one stays', async () => {
    const clean = setup()
    clean.live.follow('a')
    clean.stream().emit({ version: null, movedTo: 'b' })
    await settle()
    expect(clean.deps.goTo).toHaveBeenCalledWith('b')

    const dirty = setup()
    dirty.live.follow('a')
    dirty.type('unsaved')
    dirty.stream().emit({ version: null, movedTo: 'b' })
    await settle()
    expect(dirty.deps.goTo).not.toHaveBeenCalled()
  })

  it("does not reload for the editor's own move announced before its response", async () => {
    const t = setup()
    t.live.follow('a')
    let finish!: () => void
    t.store.snapshot.mockImplementationOnce(
      () => new Promise((r) => (finish = () => r(snap('b', 1, 'v1 text')))),
    )
    t.stream().emit({ version: null, movedTo: 'b' })
    await settle()
    // The move response lands meanwhile: the surface re-follows the new slug.
    t.live.follow('b')
    finish()
    await settle()
    expect(t.deps.goTo).not.toHaveBeenCalled()
  })

  it('a deleted page warns once and keeps the buffer', async () => {
    const t = setup()
    t.live.follow('a')
    t.stream().emit({ version: null })
    t.stream().emit({ version: null })
    await settle()
    expect(t.editor.notify).toHaveBeenCalledOnce()
    expect(t.editor.notify).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'This page was deleted elsewhere.' }),
    )
    expect(t.editor.setContent).not.toHaveBeenCalled()
  })

  it('a delete right after an update still warns (its own toast id)', async () => {
    const t = setup()
    t.live.follow('a')
    t.server.set('a', snap('a', 2, 'remote text'))
    t.stream().emit({ version: 2 })
    await settle()
    t.stream().emit({ version: null })
    await settle()
    const ids = t.editor.notify.mock.calls.map(([options]) => options.id)
    expect(ids).toHaveLength(2)
    expect(new Set(ids).size).toBe(2)
  })

  it('ignores states from a stream it no longer follows', async () => {
    const t = setup()
    t.live.follow('a')
    const old = t.stream()
    t.live.follow('b')
    t.server.set('a', snap('a', 2, 'remote text'))
    old.emit({ version: 2 })
    await settle()
    expect(t.store.snapshot).not.toHaveBeenCalled()
  })

  it('a failed snapshot fetch is logged, and the next state still applies', async () => {
    const t = setup()
    const warn = vi.spyOn(console, 'warn').mockImplementation(vi.fn())
    t.live.follow('a')
    t.store.snapshot.mockRejectedValueOnce(new Error('offline'))
    t.stream().emit({ version: 2 })
    await settle()
    expect(warn).toHaveBeenCalledOnce()
    t.server.set('a', snap('a', 3, 'later text'))
    t.stream().emit({ version: 3 })
    await settle()
    expect(t.editor.setContent).toHaveBeenCalledWith('later text')
    warn.mockRestore()
  })

  it('a state arriving during a fetch is evaluated once that fetch ends', async () => {
    const t = setup()
    t.live.follow('a')
    let finish!: () => void
    t.store.snapshot.mockImplementationOnce(
      () => new Promise((r) => (finish = () => r(snap('a', 2, 'v2 text')))),
    )
    t.stream().emit({ version: 2 })
    await settle()
    t.server.set('a', snap('a', 3, 'v3 text'))
    t.stream().emit({ version: 3 }) // coalesced: no second fetch yet
    expect(t.store.snapshot).toHaveBeenCalledOnce()
    finish()
    await settle()
    expect(t.editor.setContent.mock.calls.map(([text]) => text)).toEqual(['v2 text', 'v3 text'])
  })

  it('drops a snapshot when the editor navigated away during the fetch', async () => {
    const t = setup()
    t.live.follow('a')
    let finish!: () => void
    t.store.snapshot.mockImplementationOnce(
      () => new Promise((r) => (finish = () => r(snap('a', 2, 'remote text')))),
    )
    t.stream().emit({ version: 2 })
    await settle()
    t.live.follow('b')
    finish()
    await settle()
    expect(t.store.adopt).not.toHaveBeenCalled()
    expect(t.deps.conflict).not.toHaveBeenCalled()
  })

  it('drops a snapshot whose fetch was redirected to another page', async () => {
    const t = setup()
    t.live.follow('a')
    t.server.set('a', snap('elsewhere', 2, 'moved text'))
    t.stream().emit({ version: 2 })
    await settle()
    expect(t.store.adopt).not.toHaveBeenCalled()
    expect(t.deps.conflict).not.toHaveBeenCalled()
  })

  it('warns again when a page that came back is deleted again', async () => {
    const t = setup()
    t.live.follow('a')
    t.stream().emit({ version: null })
    t.stream().emit({ version: 1 }) // recreated (still the version we hold)
    t.stream().emit({ version: null })
    await settle()
    expect(t.editor.notify).toHaveBeenCalledTimes(2)
  })
})
