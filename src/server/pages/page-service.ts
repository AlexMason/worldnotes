// ─── Page writes ─────────────────────────────────────────────────────────────
// The ONE place pages are written. Every surface that changes a page — the
// editor's session API, the token API, MCP — goes through this service, so
// title derivation, the size cap, alias handling, page-move link rewriting,
// settings that follow moves, and post-write invalidation (render cache,
// nav links, live updates) can never drift between surfaces.
//
// Results are typed unions; HTTP status codes and messages are the callers'
// business. Slugs handed to the update/delete methods are already validated
// (callers parse them from their own request shapes).

import type {
  DeleteResult,
  MoveInput,
  PageRecord,
  PageState,
  PageWrite,
  PagesRepository,
  PutResult,
} from '../db/repository'
import type { FastifyBaseLogger } from 'fastify'
import type { AppSettings, SettingsPatch } from '../settings'
import { validateSlug, navTargetToSlug, wikiLinkBase } from '../../shared/slug'
import { isBlankContent } from '../../shared/content'
import { pageTitle } from '../../core/page-title'
import { rewriteLinks } from '../../core/link-rewrite'
import { defaultPlugins } from '../../core/plugins/defaults'
import { pageLinks } from './page-links'

export const MAX_CONTENT_BYTES = 1_000_000 // 1 MB

/** Settings that name a page by slug — they follow the page when it moves. */
const PAGE_SLUG_SETTINGS = ['homeSlug', 'navSlug', 'notFoundSlug', 'forbiddenSlug'] as const

/**
 * What a write did, for invalidation: whether it altered page EXISTENCE
 * (created / deleted / moved) — reader HTML of every page linking to it is
 * then stale — or the page's TITLE (retitled), which every descendant's
 * breadcrumb shows.
 */
export type PageWriteChange = 'created' | 'updated' | 'retitled' | 'deleted' | 'moved'

/** Who is writing; stored as `updated_by` (informational). */
export interface PageActor {
  by: string | null
}

export interface PageServiceDeps {
  pages: PagesRepository
  getSettings: () => AppSettings
  /** Settings follow moved pages (home/nav/404/403 slugs). */
  updateSettings: (patch: SettingsPatch, by: string | null) => Promise<unknown>
  /** Called once per touched slug after every successful write. */
  onWrite?: (slug: string, change: PageWriteChange) => void
  /** Moves are logged here, whichever surface made them. */
  log: Pick<FastifyBaseLogger, 'info' | 'error'>
}

export type CreateOutcome =
  | { ok: true; record: PageRecord }
  | { ok: false; reason: 'blank' | 'too_large' }
  | { ok: false; reason: 'moved'; movedTo: string }
  | { ok: false; reason: 'exists'; current: { version: number } }

/** A guarded write that reached the store. */
export type ReplaceOutcome =
  | { ok: true; record: PageRecord }
  | { ok: false; reason: 'not_found' }
  | { ok: false; reason: 'moved'; movedTo: string }
  | { ok: false; reason: 'conflict'; current: PageState }

export type SaveOutcome =
  | ReplaceOutcome
  /** A blank save removed the page. */
  | { ok: true; deleted: true }
  | { ok: false; reason: 'too_large' }

export type UpdateOutcome = ReplaceOutcome | { ok: false; reason: 'blank' | 'too_large' }

export type DeleteOutcome =
  | { ok: true }
  | { ok: false; reason: 'not_found' }
  | { ok: false; reason: 'moved'; movedTo: string }
  | { ok: false; reason: 'conflict'; current: PageState }

export type MoveOutcome =
  | {
      ok: true
      moved: { from: string; to: string }[]
      rewritten: string[]
      /** Settings fields that followed the move (empty if that write failed, which is logged). */
      settings: string[]
    }
  | { ok: false; reason: 'invalid'; error: string; slug?: string }
  | { ok: false; reason: 'not_found' | 'busy' }
  | { ok: false; reason: 'moved'; movedTo: string }
  | { ok: false; reason: 'taken'; slug: string }

export interface PageService {
  create(slug: string, content: string, actor: PageActor): Promise<CreateOutcome>
  /**
   * The editor's version-guarded save (If-Match). Blank content means "all
   * content deleted": the save REMOVES the page — version-guarded, so a stale
   * client can never destroy newer content — and never recreates it.
   */
  saveIfVersion(
    slug: string,
    content: string,
    version: number,
    actor: PageActor,
  ): Promise<SaveOutcome>
  /**
   * Hash-guarded update (token API / MCP): applies only when the page's
   * current content hash is `hash`. Blank content is refused — deleting is
   * always an explicit {@link deleteIfHash}.
   */
  updateIfHash(
    slug: string,
    content: string,
    hash: string,
    actor: PageActor,
  ): Promise<UpdateOutcome>
  /** Hash-guarded delete (token API / MCP). */
  deleteIfHash(slug: string, hash: string): Promise<DeleteOutcome>
  /** Unconditional delete (the editor's DELETE route). */
  deleteUnconditional(slug: string): Promise<DeleteOutcome>
  /** Move `from` (and its subtree) to `to`; `to` folds like a wiki target. */
  move(from: string, to: string, actor: PageActor): Promise<MoveOutcome>
  /**
   * The home page's links resolve from the root, every other page's under
   * itself: when `homeSlug` changes, re-index the old and the new home page.
   */
  reindexHome(previous: string | null, next: string | null): Promise<void>
}

export function contentTooLarge(content: string): boolean {
  return Buffer.byteLength(content, 'utf8') > MAX_CONTENT_BYTES
}

export function createPageService(deps: PageServiceDeps): PageService {
  const { pages } = deps
  const notify = (slug: string, change: PageWriteChange): void => deps.onWrite?.(slug, change)
  const linksOf = (slug: string, content: string): string[] =>
    pageLinks(slug, content, deps.getSettings().homeSlug)

  /** A write found no page: a former slug reports where it moved. */
  async function missingOrMoved(
    slug: string,
  ): Promise<{ ok: false; reason: 'not_found' } | { ok: false; reason: 'moved'; movedTo: string }> {
    const movedTo = await pages.resolveAlias(slug)
    return movedTo === null
      ? { ok: false, reason: 'not_found' }
      : { ok: false, reason: 'moved', movedTo }
  }

  /** Shared tail of the guarded updates: title, write, invalidation. */
  async function replace(
    slug: string,
    content: string,
    actor: PageActor,
    write: (data: PageWrite) => Promise<PutResult>,
  ): Promise<ReplaceOutcome> {
    const title = pageTitle(content, slug)
    // The row this write replaces when the guard holds (a concurrent
    // delete-and-recreate can at worst cost one cache clear too many/few).
    const previous = await pages.get(slug)
    const result = await write({ title, content, by: actor.by, links: linksOf(slug, content) })
    if (result.ok === false) {
      if (result.reason === 'missing') return missingOrMoved(slug)
      return { ok: false, reason: 'conflict', current: result.current }
    }
    notify(slug, previous?.title === title ? 'updated' : 'retitled')
    return { ok: true, record: result.record }
  }

  /** Shared tail of the guarded deletes. */
  async function remove(slug: string, result: DeleteResult): Promise<DeleteOutcome> {
    if (result.ok === false) {
      if (result.reason === 'missing') return missingOrMoved(slug)
      return { ok: false, reason: 'conflict', current: result.current }
    }
    notify(slug, 'deleted')
    return { ok: true }
  }

  return {
    async create(slug, content, actor) {
      // No-blank-pages invariant: a page comes into existence only when it
      // first holds content.
      if (isBlankContent(content)) return { ok: false, reason: 'blank' }
      if (contentTooLarge(content)) return { ok: false, reason: 'too_large' }
      const title = pageTitle(content, slug)

      const movedTo = await pages.resolveAlias(slug)
      if (movedTo !== null) return { ok: false, reason: 'moved', movedTo }

      const result = await pages.create(slug, {
        title,
        content,
        by: actor.by,
        links: linksOf(slug, content),
      })
      if (!result.ok) return { ok: false, reason: 'exists', current: result.current }
      notify(slug, 'created')
      return { ok: true, record: result.record }
    },

    async saveIfVersion(slug, content, version, actor) {
      if (isBlankContent(content)) {
        const deleted = await remove(slug, await pages.deleteIfMatch(slug, version))
        return deleted.ok ? { ok: true, deleted: true } : deleted
      }
      if (contentTooLarge(content)) return { ok: false, reason: 'too_large' }
      return replace(slug, content, actor, (data) => pages.putIfMatch(slug, data, version))
    },

    async updateIfHash(slug, content, hash, actor) {
      if (isBlankContent(content)) return { ok: false, reason: 'blank' }
      if (contentTooLarge(content)) return { ok: false, reason: 'too_large' }
      return replace(slug, content, actor, (data) => pages.putIfHash(slug, data, hash))
    },

    async deleteIfHash(slug, hash) {
      return remove(slug, await pages.deleteIfHash(slug, hash))
    },

    async deleteUnconditional(slug) {
      const removed = await pages.delete(slug)
      if (!removed) return missingOrMoved(slug)
      notify(slug, 'deleted')
      return { ok: true }
    },

    async move(rawFrom, rawTo, actor) {
      const from = validateSlug(rawFrom)
      if (!from.ok) return { ok: false, reason: 'invalid', error: from.error }
      // The new address folds like a wiki-link target (`Clients/Acme Corp`).
      const folded = navTargetToSlug(rawTo)
      const to = validateSlug(folded ?? rawTo)
      if (!to.ok) return { ok: false, reason: 'invalid', error: to.error }
      if (to.slug === from.slug) {
        return { ok: false, reason: 'invalid', error: 'already at that address' }
      }
      if (to.slug.startsWith(`${from.slug}/`)) {
        return { ok: false, reason: 'invalid', error: 'cannot move a page inside itself' }
      }

      const result = await pages.move({
        from: from.slug,
        to: to.slug,
        by: actor.by,
        validate: (slug) => {
          const v = validateSlug(slug)
          return v.ok ? null : v.error
        },
        ...moveCallbacks(() => deps.getSettings().homeSlug),
        title: (slug, content) => pageTitle(content, slug),
      })

      if (result.ok === false) {
        switch (result.reason) {
          case 'missing':
            return { ok: false, reason: 'not_found' }
          case 'moved':
            return { ok: false, reason: 'moved', movedTo: result.to }
          case 'taken':
            return { ok: false, reason: 'taken', slug: result.slug }
          case 'invalid':
            return {
              ok: false,
              reason: 'invalid',
              error: `/${result.slug}: ${result.error}`,
              slug: result.slug,
            }
          case 'busy':
            return { ok: false, reason: 'busy' }
        }
      }

      // The move committed: invalidate first, so nothing below can leave stale
      // reader HTML behind.
      const touched = new Set([
        ...result.moved.flatMap(({ from: f, to: t }) => [f, t]),
        ...result.rewritten,
      ])
      for (const slug of touched) notify(slug, 'moved')

      // Settings that named a moved page follow it — judged against settings
      // as they are NOW (a concurrent admin change wins). Not atomic with the
      // move (accepted risk); a lagging setting still resolves via the alias.
      const relocated = new Map(result.moved.map(({ from: f, to: t }) => [f, t]))
      const patch = settingsPatchFor(deps.getSettings(), relocated)
      const settings = Object.keys(patch)
      if (settings.length > 0) {
        try {
          await deps.updateSettings(patch, actor.by)
        } catch (err) {
          deps.log.error({ err, from: from.slug, to: to.slug }, 'settings did not follow page move')
          settings.length = 0
        }
      }
      deps.log.info(
        {
          from: from.slug,
          to: to.slug,
          by: actor.by,
          moved: result.moved.length,
          rewritten: result.rewritten.length,
          settings,
        },
        'page moved',
      )
      return { ok: true, moved: result.moved, rewritten: result.rewritten, settings }
    },

    async reindexHome(previous, next) {
      const entries: { slug: string; links: string[] }[] = []
      for (const slug of new Set([previous, next])) {
        if (slug === null) continue
        const page = await pages.get(slug)
        if (page) entries.push({ slug, links: pageLinks(slug, page.content, next) })
      }
      await pages.relinkPages(entries)
    },
  }
}

/**
 * The move's per-page callbacks. `rewrite` rewrites links: relative links
 * resolve under each page's link base before and after the move (the home
 * page's base is the root, and the home page itself may be moving). `links`
 * indexes each written row under its post-move base — it runs after
 * `rewrite` has seen every row. The home slug is read once, inside the move
 * transaction (first call), not when the request arrived.
 */
function moveCallbacks(getHomeSlug: () => string | null): Pick<MoveInput, 'rewrite' | 'links'> {
  let homeBefore: string | null | undefined
  let homeAfter: string | null = null
  return {
    rewrite(row, movedSlugs) {
      if (homeBefore === undefined) homeBefore = getHomeSlug()
      homeAfter = homeBefore === null ? null : (movedSlugs.get(homeBefore) ?? homeBefore)
      const content = rewriteLinks(row.content, defaultPlugins, {
        oldBase: wikiLinkBase(row.slug, homeBefore),
        newBase: wikiLinkBase(row.newSlug, homeAfter),
        moved: (slug) => movedSlugs.get(slug),
      })
      return content === row.content ? null : content
    },
    links: (slug, content) => pageLinks(slug, content, homeAfter),
  }
}

/** Settings fields naming a moved page, pointed at its new slug. */
function settingsPatchFor(
  settings: AppSettings,
  relocated: ReadonlyMap<string, string>,
): SettingsPatch {
  const patch: SettingsPatch = {}
  for (const field of PAGE_SLUG_SETTINGS) {
    const value = settings[field]
    const next = value === null ? undefined : relocated.get(value)
    if (next !== undefined) patch[field] = next
  }
  return patch
}
