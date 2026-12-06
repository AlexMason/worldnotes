import { describe, it, expect } from 'vitest'
import { createMemoryPagesRepository } from '../db/pages-memory'
import { describeMoveContract, moveInput } from './helpers/move-contract'
import {
  describeLinkIndexContract,
  describePagesContract,
  describeSearchContract,
} from './helpers/pages-contract'

function page(
  slug: string,
  over: Partial<{ title: string; content: string; version: number }> = {},
) {
  return {
    slug,
    title: over.title ?? slug,
    content: over.content ?? 'x',
    version: over.version ?? 1,
    updatedAt: Date.now(),
    updatedBy: null,
  }
}

describe('memory PagesRepository', () => {
  it('put inserts then bumps version on update', async () => {
    const repo = createMemoryPagesRepository()
    const first = await repo.put('a', { title: 'A', content: 'one' })
    expect(first.version).toBe(1)
    const second = await repo.put('a', { title: 'A', content: 'two' })
    expect(second.version).toBe(2)
    await expect(repo.get('a')).resolves.toMatchObject({ content: 'two', version: 2 })
  })

  it('get returns unknown slugs as null', async () => {
    const repo = createMemoryPagesRepository()
    await expect(repo.get('ghost')).resolves.toBeNull()
  })

  it('putIfMatch succeeds on version match and conflicts otherwise', async () => {
    const repo = createMemoryPagesRepository()
    await repo.put('a', { title: 'A', content: 'v1' })

    const ok = await repo.putIfMatch('a', { title: 'A', content: 'v2' }, 1)
    expect(ok.ok).toBe(true)

    const stale = await repo.putIfMatch('a', { title: 'A', content: 'v3' }, 1)
    expect(stale).toMatchObject({ ok: false, reason: 'conflict', current: { version: 2 } })
  })

  it('putIfMatch on missing page reports missing', async () => {
    const repo = createMemoryPagesRepository()
    const res = await repo.putIfMatch('nope', { title: 'N', content: '' }, 1)
    expect(res).toEqual({ ok: false, reason: 'missing' })
  })

  it('create conflicts when the slug exists', async () => {
    const repo = createMemoryPagesRepository([page('dup')])
    const res = await repo.create('dup', { title: 'D', content: '' })
    expect(res).toMatchObject({ ok: false, reason: 'exists' })

    const fresh = await repo.create('new', { title: 'New', content: 'hi' })
    expect(fresh.ok).toBe(true)
    if (fresh.ok) expect(fresh.record.version).toBe(1)
  })

  it('suggest matches slug and title case-insensitively, never the body, newest first', async () => {
    const seed = (slug: string, title: string, content: string, updatedAt: number) => ({
      slug,
      title,
      content,
      version: 1,
      updatedAt,
      updatedBy: null,
    })
    const repo = createMemoryPagesRepository([
      seed('lore/old-gods', 'The Old Gods', 'nothing relevant', 1),
      seed('diary', 'Diary', 'I read about the old gods today', 2),
      seed('gods-list', 'Gods', 'x', 3),
    ])

    expect((await repo.suggest({ query: 'old gods', limit: 10 })).map((p) => p.slug)).toEqual([
      'lore/old-gods',
    ])
    expect((await repo.suggest({ query: 'GODS', limit: 10 })).map((p) => p.slug)).toEqual([
      'gods-list',
      'lore/old-gods',
    ])
    expect((await repo.suggest({ query: 'LORE', limit: 5 })).map((p) => p.slug)).toEqual([
      'lore/old-gods',
    ])
    expect(await repo.suggest({ query: 'gods', limit: 1 })).toHaveLength(1)
  })

  it('delete removes and reports whether a row went away', async () => {
    const repo = createMemoryPagesRepository([page('gone')])
    expect(await repo.delete('gone')).toBe(true)
    expect(await repo.delete('gone')).toBe(false)
  })

  it('deleteIfMatch deletes only the guarded version', async () => {
    const repo = createMemoryPagesRepository([page('v')])
    await repo.put('v', { title: 'V', content: 'newer' }) // version 2

    const stale = await repo.deleteIfMatch('v', 1)
    expect(stale).toMatchObject({ ok: false, reason: 'conflict' })
    if (!stale.ok && stale.reason === 'conflict') expect(stale.current.version).toBe(2)
    expect(await repo.get('v')).not.toBeNull()

    expect(await repo.deleteIfMatch('v', 2)).toEqual({ ok: true })
    expect(await repo.get('v')).toBeNull()

    expect(await repo.deleteIfMatch('v', 2)).toMatchObject({ ok: false, reason: 'missing' })
  })

  it('records are defensive copies', async () => {
    const repo = createMemoryPagesRepository()
    const rec = await repo.put('a', { title: 'A', content: 'x' })
    rec.content = 'tampered'
    await expect(repo.get('a')).resolves.toMatchObject({ content: 'x' })
  })

  it('destroy clears the world', async () => {
    const repo = createMemoryPagesRepository([page('a')])
    await repo.destroy()
    expect(await repo.list({ limit: 10 })).toEqual([])
  })
})

describe('memory PagesRepository.existing', () => {
  it('returns only stored slugs and tracks create/delete', async () => {
    const repo = createMemoryPagesRepository([page('a'), page('b/c')])
    expect([...(await repo.existing(['a', 'b/c', 'nope', 'a']))].sort()).toEqual(['a', 'b/c'])
    expect(await repo.existing([])).toEqual(new Set())

    await repo.delete('a')
    await repo.put('nope', { title: 'N', content: 'x' })
    expect([...(await repo.existing(['a', 'nope']))]).toEqual(['nope'])
  })
})

describe('memory PagesRepository.titles', () => {
  it('maps stored page slugs to titles, never aliases', async () => {
    const repo = createMemoryPagesRepository([page('a', { title: 'Alpha' }), page('b')])
    expect(await repo.titles([])).toEqual(new Map())
    expect(await repo.move(moveInput('b', 'c'))).toMatchObject({ ok: true })
    expect(await repo.titles(['a', 'b', 'c', 'nope'])).toEqual(
      new Map([
        ['a', 'Alpha'],
        ['c', 'C'],
      ]),
    )
  })
})

describeMoveContract('memory PagesRepository', () => createMemoryPagesRepository())
describePagesContract('memory PagesRepository', () => createMemoryPagesRepository())
describeLinkIndexContract('memory PagesRepository', () => createMemoryPagesRepository())
// The search suite seeds in beforeEach and reads in the test: one instance per test.
let searchRepo = createMemoryPagesRepository()
describeSearchContract(
  'memory PagesRepository',
  () => searchRepo,
  async () => {
    searchRepo = createMemoryPagesRepository()
  },
)
