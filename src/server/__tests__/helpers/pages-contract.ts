// ─── PagesRepository contract (memory + Postgres) ───────────────────────────
// Content hash and hash-guarded writes; one suite for both implementations so
// the in-memory repository used by route tests cannot drift from production.

import { describe, it, expect, beforeEach } from 'vitest'
import type { PagesRepository } from '../../db/repository'
import { contentHash } from '../../pages/content-hash'
import { moveInput } from './move-contract'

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
