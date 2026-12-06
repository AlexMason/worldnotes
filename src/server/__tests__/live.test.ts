import { describe, it, expect, vi } from 'vitest'
import { createLiveHub } from '../live'
import type { LivePageState } from '../../shared/dto'
import type { PageRecord } from '../db/repository'

/** Scriptable page lookups: `versions` (slug → version), `aliases`. */
function fakePages() {
  const versions = new Map<string, number>()
  const aliases = new Map<string, string>()
  const gets: string[] = []
  let gate: Promise<void> | null = null
  const pages = {
    get: vi.fn(async (slug: string): Promise<PageRecord | null> => {
      gets.push(slug)
      const version = versions.get(slug)
      if (gate) await gate
      return version === undefined ? null : ({ slug, version } as PageRecord)
    }),
    resolveAlias: vi.fn(async (slug: string) => aliases.get(slug) ?? null),
  }
  return {
    pages,
    versions,
    aliases,
    gets,
    hold(): () => void {
      let release!: () => void
      gate = new Promise((r) => (release = r))
      return () => {
        gate = null
        release()
      }
    },
  }
}

/** One macrotask boundary: every queued lookup/send microtask has run (no duration guess). */
const settle = () => new Promise((r) => setTimeout(r, 0))

describe('createLiveHub', () => {
  it('sends the current state on subscribe', async () => {
    const f = fakePages()
    f.versions.set('a', 3)
    f.aliases.set('old', 'new/place')
    const hub = createLiveHub({ pages: f.pages })
    const got: Record<string, LivePageState[]> = { a: [], old: [], gone: [] }
    for (const slug of Object.keys(got)) hub.subscribe(slug, (s) => got[slug]!.push(s))
    await settle()
    expect(got).toEqual({
      a: [{ version: 3 }],
      old: [{ version: null, movedTo: 'new/place' }],
      gone: [{ version: null }],
    })
  })

  it('fans a write out to every subscriber of that slug only', async () => {
    const f = fakePages()
    f.versions.set('a', 1)
    f.versions.set('b', 1)
    const hub = createLiveHub({ pages: f.pages })
    const a1: LivePageState[] = []
    const a2: LivePageState[] = []
    const b: LivePageState[] = []
    hub.subscribe('a', (s) => a1.push(s))
    hub.subscribe('a', (s) => a2.push(s))
    hub.subscribe('b', (s) => b.push(s))
    await settle()
    f.versions.set('a', 2)
    hub.notify('a')
    await settle()
    expect(a1).toEqual([{ version: 1 }, { version: 2 }])
    expect(a2).toEqual([{ version: 1 }, { version: 2 }])
    expect(b).toEqual([{ version: 1 }])
  })

  it('does no lookup for a write nobody follows', async () => {
    const f = fakePages()
    const hub = createLiveHub({ pages: f.pages })
    hub.notify('nobody')
    await settle()
    expect(f.gets).toEqual([])
  })

  it('delivers states in write order even when an earlier lookup is slow', async () => {
    const f = fakePages()
    f.versions.set('a', 1)
    const hub = createLiveHub({ pages: f.pages })
    const got: LivePageState[] = []
    hub.subscribe('a', (s) => got.push(s))
    await settle()

    const release = f.hold()
    f.versions.set('a', 2)
    hub.notify('a') // lookup reads v2, then blocks on the gate
    await settle()
    f.versions.set('a', 3)
    hub.notify('a') // must wait for the first lookup
    await settle()
    expect(f.gets).toEqual(['a', 'a']) // the second lookup has not started
    release()
    await settle()
    await settle()
    expect(got).toEqual([{ version: 1 }, { version: 2 }, { version: 3 }])
  })

  it('refuses subscriptions at the cap and frees a slot on unsubscribe', async () => {
    const f = fakePages()
    const hub = createLiveHub({ pages: f.pages, maxStreams: 2 })
    const u1 = hub.subscribe('a', vi.fn())
    expect(hub.subscribe('b', vi.fn())).not.toBeNull()
    expect(hub.subscribe('c', vi.fn())).toBeNull()
    expect(hub.size).toBe(2)
    u1!()
    u1!() // idempotent
    expect(hub.size).toBe(1)
    expect(hub.subscribe('c', vi.fn())).not.toBeNull()
  })

  it('stops sending after unsubscribe', async () => {
    const f = fakePages()
    f.versions.set('a', 1)
    const hub = createLiveHub({ pages: f.pages })
    const got: LivePageState[] = []
    const off = hub.subscribe('a', (s) => got.push(s))!
    off()
    await settle()
    hub.notify('a')
    await settle()
    expect(got).toEqual([])
  })

  it('closeAll closes every stream and refuses new ones', async () => {
    const f = fakePages()
    const hub = createLiveHub({ pages: f.pages })
    const close1 = vi.fn()
    const close2 = vi.fn()
    hub.subscribe('a', vi.fn(), close1)
    hub.subscribe('b', vi.fn(), close2)
    hub.closeAll()
    expect(close1).toHaveBeenCalledOnce()
    expect(close2).toHaveBeenCalledOnce()
    expect(hub.size).toBe(0)
    expect(hub.subscribe('a', vi.fn())).toBeNull()
  })

  it('logs a failed lookup or send and keeps the chain going', async () => {
    const f = fakePages()
    f.versions.set('a', 1)
    const log = vi.fn()
    const hub = createLiveHub({ pages: f.pages, log })
    const got: LivePageState[] = []
    hub.subscribe('a', () => {
      throw new Error('socket gone')
    })
    hub.subscribe('a', (s) => got.push(s))
    await settle()
    f.pages.get.mockRejectedValueOnce(new Error('db down'))
    hub.notify('a')
    await settle()
    f.versions.set('a', 2)
    hub.notify('a')
    await settle()
    expect(got).toEqual([{ version: 1 }, { version: 2 }])
    expect(log.mock.calls.map(([err]) => (err as Error).message)).toEqual([
      'socket gone',
      'db down',
      'socket gone',
    ])
  })
})
