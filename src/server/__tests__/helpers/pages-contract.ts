// ─── PagesRepository contract (memory + Postgres) ───────────────────────────
// Content hash and hash-guarded writes; one suite for both implementations so
// the in-memory repository used by route tests cannot drift from production.

import { describe, it, expect, beforeEach } from 'vitest'
import type { PagesRepository, SearchHit } from '../../db/repository'
import { SNIPPET_END, SNIPPET_START } from '../../db/repository'
import { contentHash } from '../../pages/content-hash'
import { moveInput } from './move-contract'
import { pageLinks } from '../../pages/page-links'

export function describePagesContract(
  name: string,
  repo: () => PagesRepository,
  reset: () => Promise<void> = async () => undefined,
): void {
  describe(`${name}: content hash`, () => {
    beforeEach(reset)

    it('stores the SHA-256 of the UTF-8 content on create, put and update', async () => {
      const r = repo()
      const created = await r.create('ch/a', { title: 'A', content: 'héllo ✓' })
      expect(created).toMatchObject({ ok: true, record: { contentHash: contentHash('héllo ✓') } })
      expect(contentHash('héllo ✓')).toMatch(/^[0-9a-f]{64}$/)

      const put = await r.put('ch/a', { title: 'A', content: 'two' })
      expect(put.contentHash).toBe(contentHash('two'))
      const saved = await r.putIfMatch('ch/a', { title: 'A', content: 'three' }, put.version)
      expect(saved).toMatchObject({ ok: true, record: { contentHash: contentHash('three') } })
      expect((await r.get('ch/a'))?.contentHash).toBe(contentHash('three'))
    })

    it('putIfHash writes only over the named content', async () => {
      const r = repo()
      const base = await r.put('ch/b', { title: 'B', content: 'base' })

      const ok = await r.putIfHash(
        'ch/b',
        { title: 'B', content: 'next', by: 'x' },
        base.contentHash,
      )
      expect(ok).toMatchObject({
        ok: true,
        record: { content: 'next', version: base.version + 1, contentHash: contentHash('next') },
      })

      // Same base again: the content it names is gone.
      const stale = await r.putIfHash('ch/b', { title: 'B', content: 'lost' }, base.contentHash)
      expect(stale).toMatchObject({
        ok: false,
        reason: 'conflict',
        current: { version: base.version + 1, contentHash: contentHash('next') },
      })
      expect((await r.get('ch/b'))?.content).toBe('next')

      expect(await r.putIfHash('ch/none', { title: 'N', content: 'x' }, base.contentHash)).toEqual({
        ok: false,
        reason: 'missing',
      })
    })

    it('deleteIfHash deletes only the named content', async () => {
      const r = repo()
      const base = await r.put('ch/c', { title: 'C', content: 'one' })
      await r.put('ch/c', { title: 'C', content: 'two' })

      expect(await r.deleteIfHash('ch/c', base.contentHash)).toMatchObject({
        ok: false,
        reason: 'conflict',
        current: { contentHash: contentHash('two') },
      })
      expect(await r.get('ch/c')).not.toBeNull()

      expect(await r.deleteIfHash('ch/c', contentHash('two'))).toEqual({ ok: true })
      expect(await r.get('ch/c')).toBeNull()
      expect(await r.deleteIfHash('ch/c', contentHash('two'))).toEqual({
        ok: false,
        reason: 'missing',
      })
    })

    it('version conflicts report the current hash too', async () => {
      const r = repo()
      const base = await r.put('ch/d', { title: 'D', content: 'v1' })
      await r.put('ch/d', { title: 'D', content: 'v2' })
      expect(await r.putIfMatch('ch/d', { title: 'D', content: 'v3' }, base.version)).toMatchObject(
        {
          ok: false,
          reason: 'conflict',
          current: { contentHash: contentHash('v2') },
        },
      )
      expect(await r.deleteIfMatch('ch/d', base.version)).toMatchObject({
        ok: false,
        reason: 'conflict',
        current: { contentHash: contentHash('v2') },
      })
    })

    it('a move re-hashes rewritten pages and keeps moved pages’ hashes', async () => {
      const r = repo()
      await r.put('ch/target', { title: 'T', content: 'target body' })
      await r.put('ch/linker', { title: 'L', content: 'see [[/ch/target]]' })

      expect(await r.move(moveInput('ch/target', 'ch/moved'))).toMatchObject({ ok: true })
      expect((await r.get('ch/moved'))?.contentHash).toBe(contentHash('target body'))
      const linker = await r.get('ch/linker')
      expect(linker?.content).toBe('see [[/ch/moved]]')
      expect(linker?.contentHash).toBe(contentHash('see [[/ch/moved]]'))
    })
  })
}

export function describeLinkIndexContract(
  name: string,
  repo: () => PagesRepository,
  reset: () => Promise<void> = async () => undefined,
): void {
  describe(`${name}: link index`, () => {
    beforeEach(reset)

    /** A write carrying the links the page service would compute. */
    const write = (slug: string, content: string) => ({
      title: slug,
      content,
      links: pageLinks(slug, content, null),
    })

    it('stores outgoing links on create and replaces them on every update', async () => {
      const r = repo()
      await r.put('li/b', write('li/b', 'b'))
      await r.create('li/a', write('li/a', '[[/li/b]] [[/li/missing]] [x](/li/b)'))
      expect(await r.outgoingLinks('li/a')).toEqual([
        { slug: 'li/b', exists: true },
        { slug: 'li/missing', exists: false },
      ])
      expect(await r.backlinks('li/b')).toEqual([{ slug: 'li/a', title: 'li/a' }])

      const a = (await r.get('li/a'))!
      await r.putIfHash('li/a', write('li/a', 'now [[/li/c]]'), a.contentHash)
      expect(await r.outgoingLinks('li/a')).toEqual([{ slug: 'li/c', exists: false }])
      expect(await r.backlinks('li/b')).toEqual([])
      expect(await r.backlinks('li/c')).toEqual([{ slug: 'li/a', title: 'li/a' }])

      const again = (await r.get('li/a'))!
      await r.putIfMatch('li/a', write('li/a', 'no links'), again.version)
      expect(await r.outgoingLinks('li/a')).toEqual([])
    })

    it('a deleted page leaves no backlinks; a page that does not exist has none', async () => {
      const r = repo()
      await r.put('li/t', write('li/t', 't'))
      await r.put('li/s', write('li/s', '[[/li/t]]'))
      expect(await r.delete('li/s')).toBe(true)
      expect(await r.backlinks('li/t')).toEqual([])
      expect(await r.outgoingLinks('li/s')).toEqual([])
    })

    it('a move re-indexes moved and rewritten rows; links to a former slug count as backlinks', async () => {
      const r = repo()
      await r.put('li/old', write('li/old', 'see [[kid]]'))
      await r.put('li/old/kid', write('li/old/kid', 'kid'))
      await r.put('li/linker', write('li/linker', '[[/li/old]]'))
      expect(await r.outgoingLinks('li/old')).toEqual([{ slug: 'li/old/kid', exists: true }])

      expect(await r.move(moveInput('li/old', 'li/new'))).toMatchObject({ ok: true })
      // Relative link followed the moved page's new base.
      expect(await r.outgoingLinks('li/new')).toEqual([{ slug: 'li/new/kid', exists: true }])
      // The linker was rewritten and re-indexed.
      expect(await r.outgoingLinks('li/linker')).toEqual([{ slug: 'li/new', exists: true }])
      expect(await r.backlinks('li/new/kid')).toEqual([{ slug: 'li/new', title: 'New' }])

      // Written after the move with the stale address: an alias is the page.
      await r.put('li/stale', write('li/stale', '[[/li/old]]'))
      expect(await r.outgoingLinks('li/stale')).toEqual([{ slug: 'li/old', exists: true }])
      expect((await r.backlinks('li/new')).map((b) => b.slug)).toEqual(['li/linker', 'li/stale'])
    })

    it('relinkPages replaces links of existing pages and skips missing ones', async () => {
      const r = repo()
      await r.put('li/r', write('li/r', '[[/li/x]]'))
      await r.relinkPages([
        { slug: 'li/r', links: ['li/y', 'li/y'] },
        { slug: 'li/ghost', links: ['li/z'] },
      ])
      expect(await r.outgoingLinks('li/r')).toEqual([{ slug: 'li/y', exists: false }])
      expect(await r.backlinks('li/z')).toEqual([])
    })
  })
}

export function describeSearchContract(
  name: string,
  repo: () => PagesRepository,
  reset: () => Promise<void> = async () => undefined,
): void {
  /** Hits among this suite's pages (pg keeps a seeded `home` page around). */
  const ours = (hits: SearchHit[]) => hits.filter((h) => h.slug.startsWith('se/'))
  const slugs = (hits: SearchHit[]) => ours(hits).map((h) => h.slug)

  describe(`${name}: search`, () => {
    beforeEach(async () => {
      await reset()
      const r = repo()
      await r.put('se/dragons', { title: 'Dragons', content: 'fire and scales' })
      await r.put('se/misc', { title: 'Misc', content: 'notes about dragons here' })
      await r.put('se/gods', { title: 'Old Gods', content: 'deep waters' })
      await r.put('se/notes', { title: 'Notes', content: 'mentions the pantheon running' })
      await r.put('se/plural', { title: 'Plural', content: 'the gods of old' })
    })

    it('ranks a title hit above a content-only hit', async () => {
      expect(slugs(await repo().search({ query: 'dragons', limit: 10 }))).toEqual([
        'se/dragons',
        'se/misc',
      ])
    })

    it('tolerates a typo in a title word and in a content word', async () => {
      expect(slugs(await repo().search({ query: 'old godz', limit: 10 }))).toContain('se/gods')
      expect(slugs(await repo().search({ query: 'pantheom', limit: 10 }))).toContain('se/notes')
    })

    it('matches singular and plural forms', async () => {
      expect(slugs(await repo().search({ query: 'god', limit: 10 }))).toContain('se/plural')
    })

    it('finds nothing for unrelated terms or LIKE metacharacters', async () => {
      expect(slugs(await repo().search({ query: 'zzqxv', limit: 10 }))).toEqual([])
      expect(await repo().search({ query: '%', limit: 10 })).toEqual([])
      expect(await repo().search({ query: '_', limit: 10 })).toEqual([])
    })

    it('honors the limit', async () => {
      expect(await repo().search({ query: 'dragons', limit: 1 })).toHaveLength(1)
    })

    it('returns a snippet with the match highlighted', async () => {
      const misc = ours(await repo().search({ query: 'dragons', limit: 10 })).find(
        (h) => h.slug === 'se/misc',
      )
      expect(misc?.snippet).toBe(`notes about ${SNIPPET_START}dragons${SNIPPET_END} here`)
    })
  })

  describe(`${name}: list`, () => {
    beforeEach(async () => {
      await reset()
      const r = repo()
      for (const slug of ['ls/b', 'ls/a/x/deep', 'ls/a', 'ls/a-b', 'ls/a/x']) {
        await r.put(slug, { title: slug, content: 'x' })
      }
    })

    const list = async (opts: Parameters<PagesRepository['list']>[0]) =>
      (await repo().list(opts)).map((p) => p.slug)

    it('lists strictly below a prefix in codepoint slug order', async () => {
      expect(await list({ prefix: 'ls', limit: 10 })).toEqual([
        'ls/a',
        'ls/a-b',
        'ls/a/x',
        'ls/a/x/deep',
        'ls/b',
      ])
      expect(await list({ prefix: 'ls/a', limit: 10 })).toEqual(['ls/a/x', 'ls/a/x/deep'])
    })

    it('limits depth below the prefix', async () => {
      expect(await list({ prefix: 'ls/a', depth: 1, limit: 10 })).toEqual(['ls/a/x'])
      expect(await list({ prefix: 'ls', depth: 1, limit: 10 })).toEqual(['ls/a', 'ls/a-b', 'ls/b'])
    })

    it('pages with a keyset cursor', async () => {
      expect(await list({ prefix: 'ls', limit: 2 })).toEqual(['ls/a', 'ls/a-b'])
      expect(await list({ prefix: 'ls', after: 'ls/a-b', limit: 2 })).toEqual([
        'ls/a/x',
        'ls/a/x/deep',
      ])
      expect(await list({ prefix: 'ls', after: 'ls/b', limit: 2 })).toEqual([])
    })
  })
}
