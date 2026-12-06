// ─── Page operations (the token API / MCP contract), memory-backed ──────────

import { describe, it, expect, beforeEach } from 'vitest'
import { createMemoryPagesRepository } from '../db/pages-memory'
import { createPageService } from '../pages/page-service'
import { createPageOperations, type Actor, type PageOperations } from '../pages/operations'
import { contentHash } from '../pages/content-hash'
import { DEFAULT_SETTINGS } from '../settings'
import { moveInput } from './helpers/move-contract'

const editor: Actor = { by: 'user-1', role: 'editor', scopes: ['pages:read', 'pages:write'] }
const machine: Actor = { by: 'client:wnc_1', role: 'editor', scopes: ['pages:write'] }
const reader: Actor = { by: 'user-2', role: 'editor', scopes: ['pages:read'] }
const viewer: Actor = { by: 'user-3', role: 'viewer', scopes: ['pages:read', 'pages:write'] }

describe('page operations', () => {
  let repo: ReturnType<typeof createMemoryPagesRepository>
  let ops: PageOperations
  const writes: string[] = []
  const logged: string[] = []
  let settingsWrite: () => Promise<unknown>

  beforeEach(() => {
    repo = createMemoryPagesRepository()
    writes.length = 0
    logged.length = 0
    settingsWrite = async () => undefined
    const service = createPageService({
      pages: repo,
      getSettings: () => ({ ...DEFAULT_SETTINGS, homeSlug: 'home' }),
      updateSettings: () => settingsWrite(),
      onWrite: (slug, change) => writes.push(`${change}:${slug}`),
      log: {
        info: (_obj: unknown, msg?: string) => void logged.push(`info:${msg}`),
        error: (_obj: unknown, msg?: string) => void logged.push(`error:${msg}`),
      } as never,
    })
    ops = createPageOperations({ pages: repo, service })
  })

  async function create(slug: string, content: string) {
    const res = await ops.createPage(editor, { slug, content })
    if (!res.ok) throw new Error(JSON.stringify(res.error))
    return res.value
  }

  describe('authorization', () => {
    it('reads need pages:read (implied by pages:write)', async () => {
      await create('a', 'x')
      expect((await ops.getPage(machine, { slug: 'a' })).ok).toBe(true)
      const none: Actor = { ...editor, scopes: [] }
      expect(await ops.getPage(none, { slug: 'a' })).toEqual({
        ok: false,
        error: { code: 'forbidden', needed: 'pages:read', reason: 'scope' },
      })
    })

    it('writes need pages:write and an editorial role', async () => {
      expect(await ops.createPage(reader, { slug: 'b', content: 'x' })).toEqual({
        ok: false,
        error: { code: 'forbidden', needed: 'pages:write', reason: 'scope' },
      })
      expect(await ops.createPage(viewer, { slug: 'b', content: 'x' })).toEqual({
        ok: false,
        error: { code: 'forbidden', needed: 'pages:write', reason: 'role' },
      })
      expect(await repo.get('b')).toBeNull()
    })

    it('authorizes before validating input', async () => {
      expect(await ops.createPage(reader, { nonsense: true })).toMatchObject({
        ok: false,
        error: { code: 'forbidden' },
      })
    })
  })

  describe('reads', () => {
    it('getPage returns the content hash; a former slug resolves with redirectedFrom', async () => {
      await create('old', '# Old\n\nbody')
      const got = await ops.getPage(editor, { slug: 'old' })
      expect(got).toMatchObject({
        ok: true,
        value: {
          slug: 'old',
          title: 'Old',
          hash: contentHash('# Old\n\nbody'),
          version: 1,
          updatedBy: 'user-1',
        },
      })
      await repo.move(moveInput('old', 'new'))
      expect(await ops.getPage(editor, { slug: 'old' })).toMatchObject({
        ok: true,
        value: { slug: 'new', redirectedFrom: 'old' },
      })
      expect(await ops.getPage(editor, { slug: 'nope' })).toEqual({
        ok: false,
        error: { code: 'not_found' },
      })
      expect(await ops.getPage(editor, { slug: 'Bad Slug' })).toMatchObject({
        ok: false,
        error: { code: 'invalid' },
      })
    })

    it('listPages pages through a prefix with a cursor', async () => {
      for (const s of ['w/a', 'w/b', 'w/c', 'w/c/d']) await create(s, 'x')
      const first = await ops.listPages(editor, { prefix: 'w', limit: 2 })
      expect(first).toMatchObject({ ok: true, value: { nextCursor: 'w/b' } })
      if (!first.ok) return
      expect(first.value.pages.map((p) => p.slug)).toEqual(['w/a', 'w/b'])
      const next = await ops.listPages(editor, { prefix: 'w', cursor: 'w/b', limit: 2 })
      expect(next).toMatchObject({ ok: true, value: { nextCursor: null } })
      if (next.ok) expect(next.value.pages.map((p) => p.slug)).toEqual(['w/c', 'w/c/d'])
      const children = await ops.listPages(editor, { prefix: 'w', depth: '1' })
      if (children.ok)
        expect(children.value.pages.map((p) => p.slug)).toEqual(['w/a', 'w/b', 'w/c'])
      expect(await ops.listPages(editor, { limit: 0 })).toMatchObject({
        ok: false,
        error: { code: 'invalid' },
      })
      expect(await ops.listPages(editor, { prefix: 'API' })).toMatchObject({
        ok: false,
        error: { code: 'invalid' },
      })
      // The prefix is a slug like any other: surrounding slashes fold away.
      const slashed = await ops.listPages(editor, { prefix: '/w/', depth: 1 })
      if (slashed.ok) expect(slashed.value.pages.map((p) => p.slug)).toEqual(['w/a', 'w/b', 'w/c'])
      else expect.unreachable(JSON.stringify(slashed.error))
    })

    it('searchPages returns plain-text snippets', async () => {
      await create('fruit', 'a ripe pineapple')
      const res = await ops.searchPages(editor, { query: 'pineapple' })
      expect(res).toMatchObject({
        ok: true,
        value: { results: [{ slug: 'fruit', snippet: 'a ripe pineapple' }] },
      })
      expect(await ops.searchPages(editor, { query: '  ' })).toMatchObject({
        ok: false,
        error: { code: 'invalid' },
      })
    })

    it('getPageLinks lists outgoing links and backlinks', async () => {
      await create('hub', 'see [[/spoke]] and [[/ghost]]')
      await create('spoke', 'back to [[/hub]]')
      expect(await ops.getPageLinks(editor, { slug: 'hub' })).toEqual({
        ok: true,
        value: {
          slug: 'hub',
          outgoing: [
            { slug: 'ghost', exists: false },
            { slug: 'spoke', exists: true },
          ],
          backlinks: [{ slug: 'spoke', title: 'Spoke' }],
        },
      })
      expect(await ops.getPageLinks(editor, { slug: 'ghost' })).toEqual({
        ok: false,
        error: { code: 'not_found' },
      })
    })
  })

  describe('writes', () => {
    it('create refuses blank content, an existing page and a former slug', async () => {
      expect(await ops.createPage(editor, { slug: 'c', content: '  ' })).toMatchObject({
        ok: false,
        error: { code: 'invalid' },
      })
      await create('c', 'x')
      expect(await ops.createPage(editor, { slug: 'c', content: 'y' })).toEqual({
        ok: false,
        error: { code: 'exists' },
      })
      await repo.move(moveInput('c', 'd'))
      expect(await ops.createPage(editor, { slug: 'c', content: 'y' })).toEqual({
        ok: false,
        error: { code: 'moved', movedTo: 'd' },
      })
      expect(await ops.createPage(editor, { slug: 'big', content: 'x'.repeat(1_000_001) })).toEqual(
        {
          ok: false,
          error: { code: 'too_large' },
        },
      )
    })

    it('update requires the base hash; two writers on one base: the second loses', async () => {
      const page = await create('p', 'v1')
      expect(await ops.updatePage(editor, { slug: 'p', content: 'v2' })).toEqual({
        ok: false,
        error: { code: 'precondition_required' },
      })
      const first = await ops.updatePage(machine, { slug: 'p', content: 'v2', baseHash: page.hash })
      expect(first).toMatchObject({ ok: true, value: { content: 'v2', updatedBy: 'client:wnc_1' } })
      const second = await ops.updatePage(editor, { slug: 'p', content: 'v3', baseHash: page.hash })
      expect(second).toEqual({
        ok: false,
        error: {
          code: 'conflict',
          current: { hash: contentHash('v2'), version: 2, updatedAt: expect.any(Number) },
        },
      })
      expect((await repo.get('p'))?.content).toBe('v2')
      expect(writes).toEqual(['created:p', 'updated:p'])
    })

    it('update refuses blank content (deleting is explicit) and malformed hashes', async () => {
      const page = await create('p', 'v1')
      expect(
        await ops.updatePage(editor, { slug: 'p', content: '', baseHash: page.hash }),
      ).toMatchObject({
        ok: false,
        error: { code: 'invalid', message: expect.stringMatching(/delete/) },
      })
      expect(
        await ops.updatePage(editor, { slug: 'p', content: 'x', baseHash: 'abc' }),
      ).toMatchObject({
        ok: false,
        error: { code: 'invalid', message: expect.stringMatching(/^baseHash/) },
      })
      expect(
        await ops.updatePage(editor, { slug: 'nope', content: 'x', baseHash: page.hash }),
      ).toEqual({
        ok: false,
        error: { code: 'not_found' },
      })
    })

    describe('partial edits', () => {
      const edit = (slug: string, baseHash: string, e: Record<string, string>) =>
        ops.editPage(editor, { slug, baseHash, edit: e })

      it('append adds the text on a new line', async () => {
        const a = await create('a', 'first')
        const r1 = await edit('a', a.hash, { op: 'append', text: 'second' })
        expect(r1).toMatchObject({ ok: true, value: { content: 'first\nsecond' } })
        const b = await create('b', 'first\n')
        expect(await edit('b', b.hash, { op: 'append', text: 'second' })).toMatchObject({
          ok: true,
          value: { content: 'first\nsecond' },
        })
      })

      it('replace swaps exactly one occurrence, else refuses', async () => {
        const p = await create('r', 'the cat sat on the mat')
        expect(await edit('r', p.hash, { op: 'replace', find: 'dog', replace: 'x' })).toEqual({
          ok: false,
          error: { code: 'edit_not_applicable', reason: 'not_found' },
        })
        expect(await edit('r', p.hash, { op: 'replace', find: 'the', replace: 'a' })).toEqual({
          ok: false,
          error: { code: 'edit_not_applicable', reason: 'ambiguous', count: 2 },
        })
        const ok = await edit('r', p.hash, { op: 'replace', find: 'cat ', replace: '' })
        expect(ok).toMatchObject({ ok: true, value: { content: 'the sat on the mat' } })
        const o = await create('o', 'aaa')
        expect(await edit('o', o.hash, { op: 'replace', find: 'aa', replace: 'b' })).toMatchObject({
          ok: false,
          error: { reason: 'ambiguous', count: 2 },
        })
      })

      it('refuses a stale base, a blank result, an oversize result, and edits of a former slug', async () => {
        const p = await create('e', 'only text')
        await ops.updatePage(editor, { slug: 'e', content: 'changed', baseHash: p.hash })
        expect(await edit('e', p.hash, { op: 'append', text: 'x' })).toMatchObject({
          ok: false,
          error: { code: 'conflict', current: { hash: contentHash('changed') } },
        })
        const now = (await ops.getPage(editor, { slug: 'e' })) as {
          ok: true
          value: { hash: string }
        }
        expect(
          await edit('e', now.value.hash, { op: 'replace', find: 'changed', replace: ' ' }),
        ).toMatchObject({
          ok: false,
          error: { code: 'invalid' },
        })
        expect(
          await edit('e', now.value.hash, { op: 'append', text: 'x'.repeat(1_000_000) }),
        ).toEqual({ ok: false, error: { code: 'too_large' } })
        expect(
          await ops.editPage(editor, { slug: 'e', edit: { op: 'append', text: 'x' } }),
        ).toEqual({
          ok: false,
          error: { code: 'precondition_required' },
        })
        await repo.move(moveInput('e', 'f'))
        expect(await edit('e', now.value.hash, { op: 'append', text: 'x' })).toEqual({
          ok: false,
          error: { code: 'moved', movedTo: 'f' },
        })
        expect(await edit('zz', now.value.hash, { op: 'append', text: 'x' })).toEqual({
          ok: false,
          error: { code: 'not_found' },
        })
        expect(
          await ops.editPage(editor, { slug: 'f', baseHash: now.value.hash, edit: { op: 'x' } }),
        ).toMatchObject({
          ok: false,
          error: { code: 'invalid' },
        })
      })
    })

    it('delete requires the current hash', async () => {
      const page = await create('d', 'one')
      await ops.updatePage(editor, { slug: 'd', content: 'two', baseHash: page.hash })
      expect(await ops.deletePage(editor, { slug: 'd' })).toEqual({
        ok: false,
        error: { code: 'precondition_required' },
      })
      expect(await ops.deletePage(editor, { slug: 'd', baseHash: page.hash })).toMatchObject({
        ok: false,
        error: { code: 'conflict' },
      })
      expect(await ops.deletePage(editor, { slug: 'd', baseHash: contentHash('two') })).toEqual({
        ok: true,
        value: { deleted: 'd' },
      })
      expect(await ops.deletePage(editor, { slug: 'd', baseHash: contentHash('two') })).toEqual({
        ok: false,
        error: { code: 'not_found' },
      })
    })

    it('move relocates the subtree and reports refusals', async () => {
      await create('from', 'x')
      await create('from/kid', 'y')
      await create('taken', 'z')
      expect(await ops.movePage(editor, { from: 'from', to: 'Taken' })).toEqual({
        ok: false,
        error: { code: 'taken', slug: 'taken' },
      })
      expect(await ops.movePage(editor, { from: 'from', to: 'from/inner' })).toMatchObject({
        ok: false,
        error: { code: 'invalid' },
      })
      expect(await ops.movePage(editor, { from: 'ghost', to: 'x' })).toEqual({
        ok: false,
        error: { code: 'not_found' },
      })
      expect(await ops.movePage(editor, { from: 'from', to: 'To' })).toEqual({
        ok: true,
        value: {
          moved: [
            { from: 'from', to: 'to' },
            { from: 'from/kid', to: 'to/kid' },
          ],
          rewritten: [],
          settings: [],
        },
      })
      expect(await ops.movePage(editor, { from: 'from', to: 'elsewhere' })).toEqual({
        ok: false,
        error: { code: 'moved', movedTo: 'to' },
      })
    })

    it('a move is logged on every surface, and so is a setting that failed to follow it', async () => {
      await create('home', 'x')
      settingsWrite = async () => {
        throw new Error('settings store down')
      }
      expect(await ops.movePage(editor, { from: 'home', to: 'start' })).toMatchObject({
        ok: true,
        value: { settings: [] },
      })
      expect(logged).toEqual(['error:settings did not follow page move', 'info:page moved'])
    })
  })
})
