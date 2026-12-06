// ─── Pages JSON API ──────────────────────────────────────────────────────────
// Reads are public (cached at the edge/browser); writes require an editor
// session, same-origin, and optimistic concurrency (If-Match).
//
// Page moves (POST /api/page-moves) relocate a page and its subtree, rewrite
// every internal link to moved pages through the ONE engine (core
// link-rewrite), and leave an alias at each old slug. Aliases answer reads
// with a 301 and mutations with `409 {movedTo}` — never 404, which the edit
// client would treat as "deleted underneath me" and recreate the old page.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { requireRole, requireSameOrigin } from '../auth/session'
import { cacheControlFor, requireLoginJson } from '../auth/login-gate'
import type { PagesRepository } from '../db/repository'
import type { AppSettings } from '../settings'
import { contentTooLarge, type PageActor, type PageService } from '../pages/page-service'
import { validateSlug } from '../../shared/slug'
import { plainSnippet } from '../pages/snippet'

/** Slugs per /api/pages-exist or /api/page-titles request. */
const MAX_BATCH_SLUGS = 100

export interface PageApiDeps {
  /** Reads. */
  pages: PagesRepository
  /** Every write goes through the page service. */
  service: PageService
  /** Login-only gate reads the dynamic settings snapshot per request. */
  getSettings: () => AppSettings
}

function actorOf(req: FastifyRequest): PageActor {
  return { by: req.user?.sub ?? null }
}

/** `GET /api/pages` query: a repeated or oversized `q`, or a limit outside 1–500, is a 400. */
const ListQuery = z.object({
  q: z.string({ error: 'q must be a single string' }).max(200, 'q is too long').optional(),
  limit: z.coerce
    .number({ error: 'limit must be a number' })
    .int('limit must be an integer between 1 and 500')
    .min(1, 'limit must be an integer between 1 and 500')
    .max(500, 'limit must be an integer between 1 and 500')
    .optional(),
  scope: z.literal('name', { error: "scope must be 'name'" }).optional(),
})

function apiPagePath(slug: string): string {
  return `/api/pages/${slug.split('/').map(encodeURIComponent).join('/')}`
}

interface PageBody {
  content?: unknown
  slug?: unknown
}

function etagOf(version: number): string {
  return `"${version}"`
}

function parseIfMatch(raw: string | undefined): number | null {
  if (!raw) return null
  const match = /^"??(\d+)"??$/.exec(raw.trim())
  return match ? Number(match[1]) : null
}

export async function registerPageApiRoutes(
  app: FastifyInstance,
  deps: PageApiDeps,
): Promise<void> {
  const writeGuard = [requireSameOrigin, requireRole('editor', 'admin')]
  const readGate = requireLoginJson(deps.getSettings)

  function moved(reply: FastifyReply, movedTo: string): FastifyReply {
    return reply.code(409).send({ error: 'page moved', movedTo })
  }

  // ── Reads (public unless the instance is login-only) ─────────────────────────

  app.get('/api/pages', { preHandler: [readGate] }, async (req, reply) => {
    const parsed = ListQuery.safeParse(req.query ?? {})
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'invalid query' })
    }
    const { q, limit = 100, scope } = parsed.data
    const pages = !q
      ? await deps.pages.list({ limit })
      : scope === 'name'
        ? await deps.pages.suggest({ query: q, limit })
        : (await deps.pages.search({ query: q, limit })).map((hit) => ({
            slug: hit.slug,
            title: hit.title,
            updatedAt: hit.updatedAt,
            snippet: plainSnippet(hit.snippet),
          }))
    const gated = deps.getSettings().requireLogin
    if (gated) reply.header('vary', 'Cookie')
    // `scope=name` feeds a typing aid: a just-created page must show up at once.
    reply.header(
      'cache-control',
      scope === 'name'
        ? 'no-store'
        : cacheControlFor(gated, 'public, max-age=30, stale-while-revalidate=60'),
    )
    return { pages }
  })

  /** The valid slugs of a `?slugs=a,b/c` batch (invalid ones are omitted —
   *  unknown, not an error), or null when the batch exceeds the cap. */
  function batchSlugs(raw: unknown): Set<string> | null {
    const requested = typeof raw === 'string' && raw !== '' ? raw.split(',') : []
    if (requested.length > MAX_BATCH_SLUGS) return null
    const slugs = new Set<string>()
    for (const candidate of requested) {
      const validated = validateSlug(candidate)
      if (validated.ok) slugs.add(validated.slug)
    }
    return slugs
  }

  function batchCacheHeaders(reply: FastifyReply): void {
    const gated = deps.getSettings().requireLogin
    if (gated) reply.header('vary', 'Cookie')
    reply.header(
      'cache-control',
      cacheControlFor(gated, 'public, max-age=30, stale-while-revalidate=60'),
    )
  }

  // Link-state lookup: which of a batch of slugs exist. Backs the editor's
  // missing-page link styling (the reader resolves existence server-side).
  // Lives OUTSIDE /api/pages/* — that wildcard would read "pages-exist" as a
  // slug.
  app.get<{ Querystring: { slugs?: unknown } }>(
    '/api/pages-exist',
    { preHandler: [readGate] },
    async (req, reply) => {
      const slugs = batchSlugs(req.query.slugs)
      if (slugs === null) {
        return reply.code(400).send({ error: `at most ${MAX_BATCH_SLUGS} slugs per request` })
      }
      const found = await deps.pages.existing([...slugs])
      batchCacheHeaders(reply)
      const exists: Record<string, boolean> = {}
      for (const slug of slugs) exists[slug] = found.has(slug)
      return { exists }
    },
  )

  // Title lookup: stored titles of the existing pages in a batch. Backs the
  // editor's breadcrumb labels for ancestors it has not loaded. Same gate,
  // cap and placement rule as /api/pages-exist.
  app.get<{ Querystring: { slugs?: unknown } }>(
    '/api/page-titles',
    { preHandler: [readGate] },
    async (req, reply) => {
      const slugs = batchSlugs(req.query.slugs)
      if (slugs === null) {
        return reply.code(400).send({ error: `at most ${MAX_BATCH_SLUGS} slugs per request` })
      }
      const found = await deps.pages.titles([...slugs])
      batchCacheHeaders(reply)
      return { titles: Object.fromEntries(found) }
    },
  )

  app.get('/api/pages/*', { preHandler: [readGate] }, async (req, reply) => {
    const slug = (req.params as { '*': string })['*']
    const validated = validateSlug(slug)
    if (!validated.ok) return reply.code(400).send({ error: validated.error })

    const page = await deps.pages.get(validated.slug)
    if (!page) {
      const current = await deps.pages.resolveAlias(validated.slug)
      if (current === null) return reply.code(404).send({ error: 'page not found' })
      // A former slug: the client's fetch follows this to the live page
      // (whose `slug` field then tells it where the page lives now).
      const gated = deps.getSettings().requireLogin
      if (gated) reply.header('vary', 'Cookie')
      // At most a minute, no stale-while-revalidate: a reclaimed alias (the
      // page moved back) must stop redirecting quickly.
      return reply
        .code(301)
        .header('location', apiPagePath(current))
        .header('cache-control', cacheControlFor(gated, 'public, max-age=60'))
        .send()
    }

    const gated = deps.getSettings().requireLogin
    if (gated) reply.header('vary', 'Cookie')
    // Always revalidate: an editor's in-SPA load must never get a stale copy.
    // No 304 path — the version ETag restarts at 1 after delete + recreate,
    // so a match cannot prove the cached body is this page's.
    reply
      .header('etag', etagOf(page.version))
      .header('cache-control', cacheControlFor(gated, 'public, no-cache'))
    return {
      slug: page.slug,
      title: page.title,
      content: page.content,
      version: page.version,
      updatedAt: page.updatedAt,
      updatedBy: page.updatedBy,
    }
  })

  // ── Writes (authenticated editors) ────────────────────────────────────────

  app.post('/api/pages', { preHandler: writeGuard }, async (req, reply) => {
    const body = (req.body ?? {}) as PageBody
    if (typeof body.slug !== 'string') {
      return reply.code(400).send({ error: 'slug is required' })
    }
    const validated = validateSlug(body.slug)
    if (!validated.ok) return reply.code(400).send({ error: validated.error })

    const content = typeof body.content === 'string' ? body.content : ''
    const result = await deps.service.create(validated.slug, content, actorOf(req))
    if (result.ok === false) {
      switch (result.reason) {
        case 'blank':
          return reply.code(400).send({ error: 'cannot create an empty page' })
        case 'too_large':
          return reply.code(413).send({ error: 'content exceeds size limit' })
        case 'moved':
          return moved(reply, result.movedTo)
        case 'exists':
          return reply.code(409).send({ error: 'page exists', current: result.current })
      }
    }
    return reply
      .code(201)
      .header('etag', etagOf(result.record.version))
      .send({ ...result.record })
  })

  app.put('/api/pages/*', { preHandler: writeGuard }, async (req, reply) => {
    const slug = (req.params as { '*': string })['*']
    const validated = validateSlug(slug)
    if (!validated.ok) return reply.code(400).send({ error: validated.error })

    const body = (req.body ?? {}) as PageBody
    if (typeof body.content !== 'string') {
      return reply.code(400).send({ error: 'content is required' })
    }
    if (contentTooLarge(body.content)) {
      return reply.code(413).send({ error: 'content exceeds size limit' })
    }

    const ifMatch = parseIfMatch(req.headers['if-match'] as string | undefined)
    if (ifMatch === null) {
      return reply.code(428).send({ error: 'If-Match header with a version is required' })
    }

    const result = await deps.service.saveIfVersion(
      validated.slug,
      body.content,
      ifMatch,
      actorOf(req),
    )
    if (result.ok === false) {
      switch (result.reason) {
        case 'too_large':
          return reply.code(413).send({ error: 'content exceeds size limit' })
        case 'not_found':
          return reply.code(404).send({ error: 'page not found' })
        case 'moved':
          return moved(reply, result.movedTo)
        case 'conflict':
          return reply
            .code(409)
            .header('etag', etagOf(result.current.version))
            .send({ error: 'version conflict', current: result.current })
      }
    }
    if ('deleted' in result) return reply.code(204).send()
    return reply.header('etag', etagOf(result.record.version)).send({ ...result.record })
  })

  app.delete('/api/pages/*', { preHandler: writeGuard }, async (req, reply) => {
    const slug = (req.params as { '*': string })['*']
    const validated = validateSlug(slug)
    if (!validated.ok) return reply.code(400).send({ error: validated.error })
    const result = await deps.service.deleteUnconditional(validated.slug)
    if (result.ok === false) {
      if (result.reason === 'moved') return moved(reply, result.movedTo)
      return reply.code(404).send({ error: 'page not found' })
    }
    return reply.code(204).send()
  })

  // ── Page moves (outside /api/pages/*: that wildcard would read a `/move`
  // suffix as part of a slug) ────────────────────────────────────────────────

  app.post('/api/page-moves', { preHandler: writeGuard }, async (req, reply) => {
    const body = (req.body ?? {}) as { from?: unknown; to?: unknown }
    if (typeof body.from !== 'string' || typeof body.to !== 'string') {
      return reply.code(400).send({ error: 'from and to are required' })
    }
    const actor = actorOf(req)
    const result = await deps.service.move(body.from, body.to, actor)

    if (result.ok === false) {
      switch (result.reason) {
        case 'invalid':
          return reply
            .code(400)
            .send(
              result.slug === undefined
                ? { error: result.error }
                : { error: result.error, slug: result.slug },
            )
        case 'not_found':
          return reply.code(404).send({ error: 'page not found' })
        case 'moved':
          return moved(reply, result.movedTo)
        case 'taken':
          return reply
            .code(409)
            .send({ error: `a page already exists at /${result.slug}`, slug: result.slug })
        case 'busy':
          return reply
            .code(409)
            .send({ error: 'Another page move is in progress — try again in a moment.' })
      }
    }

    if (result.settingsError !== undefined) {
      req.log.error(
        { err: result.settingsError, from: body.from, to: body.to },
        'settings did not follow page move',
      )
    }
    req.log.info(
      {
        from: body.from,
        to: body.to,
        by: actor.by,
        moved: result.moved.length,
        rewritten: result.rewritten.length,
        settings: result.settings,
      },
      'page moved',
    )
    return reply.send({
      moved: result.moved,
      rewritten: result.rewritten,
      settings: result.settings,
    })
  })
}
