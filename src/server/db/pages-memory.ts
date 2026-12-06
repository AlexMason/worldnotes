// ─── In-memory PagesRepository ───────────────────────────────────────────────
// Mirrors the Postgres semantics (version bump per write, If-Match conflict,
// case-sensitive unique slug, aliases pointing at a stable page id) so tests
// exercise the real contract.

import type {
  Backlink,
  CreateResult,
  DeleteResult,
  MoveResult,
  OutgoingLink,
  PageListItem,
  PageRecord,
  PageWrite,
  PagesRepository,
  PutResult,
  SearchHit,
} from './repository'
import { computeRowUpdates, moveSuccess, planMove } from './page-move'
import { contentHash } from '../pages/content-hash'
import { scorePage } from './search-memory'

/** A seed row; `contentHash` is derived from `content` when omitted. */
export type SeedPage = Omit<PageRecord, 'contentHash'> & { contentHash?: string }

function toListItem(page: PageRecord): PageListItem {
  return { slug: page.slug, title: page.title, updatedAt: page.updatedAt }
}

export function createMemoryPagesRepository(
  seed: SeedPage[] = [],
): PagesRepository & { dump(): PageRecord[] } {
  const pages = new Map<string, PageRecord>()
  // Stable page identity (pages.id): survives moves, owns aliases.
  const ids = new Map<string, number>()
  const aliases = new Map<string, number>()
  // Link index (page_links): page id → resolved outgoing link slugs.
  const links = new Map<number, Set<string>>()
  let nextId = 1

  function slugOfId(id: number): string | null {
    for (const [slug, pageId] of ids) if (pageId === id) return slug
    return null
  }

  function resolveAlias(slug: string): string | null {
    const id = aliases.get(slug)
    return id === undefined ? null : slugOfId(id)
  }

  function remove(slug: string): boolean {
    const id = ids.get(slug)
    if (!pages.delete(slug)) return false
    ids.delete(slug)
    if (id !== undefined) links.delete(id)
    for (const [alias, pageId] of aliases) if (pageId === id) aliases.delete(alias)
    return true
  }

  function snapshot(slug: string, data: PageWrite): PageRecord {
    const prev = pages.get(slug)
    const record: PageRecord = {
      slug,
      title: data.title,
      content: data.content,
      contentHash: contentHash(data.content),
      version: (prev?.version ?? 0) + 1,
      updatedAt: Date.now(),
      updatedBy: data.by ?? null,
    }
    if (!ids.has(slug)) ids.set(slug, nextId++)
    pages.set(slug, record)
    links.set(ids.get(slug)!, new Set(data.links))
    return { ...record }
  }

  /** Shared by the version- and hash-guarded writes (put and delete agree on failures). */
  function guarded(
    slug: string,
    matches: (page: PageRecord) => boolean,
  ): { ok: true } | Extract<PutResult, { ok: false }> {
    const prev = pages.get(slug)
    if (!prev) return { ok: false, reason: 'missing' }
    if (!matches(prev)) {
      return {
        ok: false,
        reason: 'conflict',
        current: {
          version: prev.version,
          updatedAt: prev.updatedAt,
          contentHash: prev.contentHash,
        },
      }
    }
    return { ok: true }
  }

  for (const page of seed) {
    pages.set(page.slug, { ...page, contentHash: page.contentHash ?? contentHash(page.content) })
    ids.set(page.slug, nextId++)
  }

  return {
    async get(slug) {
      const page = pages.get(slug)
      return page ? { ...page } : null
    },

    async existing(slugs) {
      return new Set(slugs.filter((slug) => pages.has(slug) || aliases.has(slug)))
    },

    async titles(slugs) {
      const found = new Map<string, string>()
      for (const slug of slugs) {
        const page = pages.get(slug)
        if (page) found.set(slug, page.title)
      }
      return found
    },

    async resolveAlias(slug) {
      return resolveAlias(slug)
    },

    async move({
      from,
      to,
      by = null,
      validate,
      rewrite,
      title,
      links: linksOf,
    }): Promise<MoveResult> {
      const subtree = [...pages.keys()]
        .filter((slug) => slug === from || slug.startsWith(`${from}/`))
        .sort()
      if (!pages.has(from)) {
        const current = resolveAlias(from)
        return current === null
          ? { ok: false, reason: 'missing' }
          : { ok: false, reason: 'moved', to: current }
      }
      const plan = planMove(from, to, subtree, validate)
      if (!plan.ok) return plan
      const sources = new Set(subtree)
      for (const target of plan.moved.values()) {
        if (pages.has(target) && !sources.has(target))
          return { ok: false, reason: 'taken', slug: target }
      }

      const rows = [...pages.values()].filter((p) => sources.has(p.slug) || p.content.includes('['))
      const updates = computeRowUpdates(rows, plan.moved, rewrite, title)
      // Apply: detach every moving row first, then re-insert under its new slug
      // (targets never collide with sources — planMove refused overlaps).
      const staged = updates.map((u) => ({
        u,
        prev: pages.get(u.oldSlug)!,
        id: ids.get(u.oldSlug)!,
      }))
      for (const { u } of staged) {
        pages.delete(u.oldSlug)
        ids.delete(u.oldSlug)
      }
      const now = Date.now()
      for (const { u, prev, id } of staged) {
        pages.set(u.newSlug, {
          slug: u.newSlug,
          title: u.title,
          content: u.content,
          contentHash: contentHash(u.content),
          version: prev.version + (u.contentChanged ? 1 : 0),
          updatedAt: now,
          updatedBy: by,
        })
        ids.set(u.newSlug, id)
        links.set(id, new Set(linksOf(u.newSlug, u.content)))
      }
      for (const target of plan.moved.values()) aliases.delete(target)
      for (const [oldSlug, newSlug] of plan.moved) aliases.set(oldSlug, ids.get(newSlug)!)
      return moveSuccess(plan.moved, updates)
    },

    async list({ prefix, depth, after, limit }) {
      const maxSegments =
        depth === undefined ? Infinity : (prefix ? prefix.split('/').length : 0) + depth
      return [...pages.values()]
        .filter(
          (p) =>
            (prefix === undefined || p.slug.startsWith(`${prefix}/`)) &&
            p.slug.split('/').length <= maxSegments &&
            (after === undefined || p.slug > after),
        )
        .sort((a, b) => (a.slug < b.slug ? -1 : 1))
        .slice(0, limit)
        .map(toListItem)
    },

    async search({ query, limit }) {
      const hits: SearchHit[] = []
      for (const page of pages.values()) {
        const scored = scorePage(query, page)
        if (scored) hits.push({ ...toListItem(page), ...scored })
      }
      return hits.sort((a, b) => b.score - a.score || b.updatedAt - a.updatedAt).slice(0, limit)
    },

    async suggest({ query, limit }) {
      const needle = query.toLowerCase()
      return [...pages.values()]
        .filter(
          (p) => p.slug.toLowerCase().includes(needle) || p.title.toLowerCase().includes(needle),
        )
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, limit)
        .map(toListItem)
    },

    async put(slug, data) {
      return snapshot(slug, data)
    },

    async putIfMatch(slug, data, ifMatch): Promise<PutResult> {
      const check = guarded(slug, (p) => p.version === ifMatch)
      if (!check.ok) return check
      return { ok: true, record: snapshot(slug, data) }
    },

    async putIfHash(slug, data, hash): Promise<PutResult> {
      const check = guarded(slug, (p) => p.contentHash === hash)
      if (!check.ok) return check
      return { ok: true, record: snapshot(slug, data) }
    },

    async create(slug, data): Promise<CreateResult> {
      if (pages.has(slug))
        return { ok: false, reason: 'exists', current: { version: pages.get(slug)!.version } }
      return { ok: true, record: snapshot(slug, data) }
    },

    async deleteIfMatch(slug, ifMatch): Promise<DeleteResult> {
      const check = guarded(slug, (p) => p.version === ifMatch)
      if (!check.ok) return check
      remove(slug)
      return { ok: true }
    },

    async deleteIfHash(slug, hash): Promise<DeleteResult> {
      const check = guarded(slug, (p) => p.contentHash === hash)
      if (!check.ok) return check
      remove(slug)
      return { ok: true }
    },

    async delete(slug) {
      return remove(slug)
    },

    async outgoingLinks(slug): Promise<OutgoingLink[]> {
      const id = ids.get(slug)
      const targets = id === undefined ? [] : [...(links.get(id) ?? [])]
      return targets
        .sort()
        .map((target) => ({ slug: target, exists: pages.has(target) || aliases.has(target) }))
    },

    async backlinks(slug): Promise<Backlink[]> {
      const id = ids.get(slug)
      const names = new Set([slug])
      for (const [alias, pageId] of aliases) if (id !== undefined && pageId === id) names.add(alias)
      const found: Backlink[] = []
      for (const [sourceId, targets] of links) {
        if (![...targets].some((t) => names.has(t))) continue
        const source = pages.get(slugOfId(sourceId)!)!
        found.push({ slug: source.slug, title: source.title })
      }
      return found.sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0))
    },

    async relinkPages(entries) {
      for (const { slug, links: targets } of entries) {
        const id = ids.get(slug)
        if (id !== undefined) links.set(id, new Set(targets))
      }
    },

    async destroy() {
      pages.clear()
      ids.clear()
      aliases.clear()
      links.clear()
    },

    dump() {
      return [...pages.values()].map((p) => ({ ...p }))
    },
  }
}
