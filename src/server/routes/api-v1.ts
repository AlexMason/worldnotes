// ─── Token API: /api/v1 ──────────────────────────────────────────────────────
// Page operations for OAuth client-credentials clients, over the shared
// operations layer (pages/operations.ts) — the MCP server exposes the same
// operations as tools. Bearer tokens only: session cookies are never read
// here, so there is nothing for a cross-site request to ride on.
//
// The content hash is the ETag of a page; updates, partial edits (PATCH) and
// deletes require `If-Match: "<hash>"`.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { Actor, OpError, OpResult, PageOperations } from '../pages/operations'
import {
  insufficientScope,
  protectedResourceMetadata,
  verifyBearer,
  type BearerDeps,
} from '../oauth/bearer'

export interface ApiV1Deps {
  bearer: BearerDeps
  operations: PageOperations
}

const STATUS: Record<OpError['code'], number> = {
  invalid: 400,
  forbidden: 403,
  not_found: 404,
  precondition_required: 428,
  conflict: 409,
  moved: 409,
  exists: 409,
  busy: 409,
  taken: 409,
  edit_not_applicable: 422,
  too_large: 413,
}

/** `If-Match: "<hash>"` (quotes optional); undefined when absent. */
function ifMatch(req: FastifyRequest): string | undefined {
  const raw = req.headers['if-match']
  if (typeof raw !== 'string') return undefined
  return raw.trim().replace(/^"(.*)"$/, '$1')
}

const slugParam = (req: FastifyRequest): string => (req.params as { '*': string })['*']

export async function registerApiV1Routes(app: FastifyInstance, deps: ApiV1Deps): Promise<void> {
  const { endpoints } = deps.bearer

  /** The bearer's actor, or the 401 already sent. */
  async function authenticate(req: FastifyRequest, reply: FastifyReply): Promise<Actor | null> {
    const result = await verifyBearer(deps.bearer, req.headers.authorization, 'api')
    if (result.ok) return result.actor
    await reply
      .code(result.error === 'invalid_request' ? 400 : 401)
      .header('www-authenticate', result.challenge)
      .header('cache-control', 'no-store')
      .send({ error: result.error ?? 'unauthorized' })
    return null
  }

  function send<T>(reply: FastifyReply, result: OpResult<T>, status = 200): FastifyReply {
    reply.header('cache-control', 'no-store')
    if (result.ok) {
      const value = result.value as T & { hash?: unknown }
      if (typeof value === 'object' && value !== null && typeof value.hash === 'string') {
        reply.header('etag', `"${value.hash}"`)
      }
      return reply.code(status).send(value)
    }
    const { code, ...fields } = result.error
    if (result.error.code === 'forbidden' && result.error.reason === 'scope') {
      reply.header('www-authenticate', insufficientScope(endpoints, 'api', result.error.needed))
    }
    if (result.error.code === 'conflict') reply.header('etag', `"${result.error.current.hash}"`)
    return reply.code(STATUS[code]).send({ error: code, ...fields })
  }

  /** Run an operation for the authenticated caller. */
  function handle<T>(
    op: (actor: Actor, req: FastifyRequest) => Promise<OpResult<T>>,
    status = 200,
  ) {
    return async (req: FastifyRequest, reply: FastifyReply) => {
      const actor = await authenticate(req, reply)
      if (actor === null) return reply
      return send(reply, await op(actor, req), status)
    }
  }

  app.get('/.well-known/oauth-protected-resource/api/v1', async (_req, reply) => {
    reply.header('cache-control', 'public, max-age=3600')
    return protectedResourceMetadata(endpoints, 'api')
  })

  const ops = deps.operations

  app.get(
    '/api/v1/pages',
    handle((actor, req) => ops.listPages(actor, req.query)),
  )
  app.get(
    '/api/v1/search',
    handle((actor, req) => {
      const q = (req.query ?? {}) as Record<string, unknown>
      return ops.searchPages(actor, { query: q.q, limit: q.limit })
    }),
  )
  app.get(
    '/api/v1/pages/*',
    handle((actor, req) => ops.getPage(actor, { slug: slugParam(req) })),
  )
  app.get(
    '/api/v1/links/*',
    handle((actor, req) => ops.getPageLinks(actor, { slug: slugParam(req) })),
  )
  app.post(
    '/api/v1/pages',
    handle((actor, req) => ops.createPage(actor, req.body), 201),
  )
  app.put(
    '/api/v1/pages/*',
    handle((actor, req) => {
      const body = (req.body ?? {}) as Record<string, unknown>
      return ops.updatePage(actor, {
        slug: slugParam(req),
        content: body.content,
        baseHash: ifMatch(req),
      })
    }),
  )
  app.patch(
    '/api/v1/pages/*',
    handle((actor, req) =>
      ops.editPage(actor, { slug: slugParam(req), baseHash: ifMatch(req), edit: req.body }),
    ),
  )
  app.delete('/api/v1/pages/*', async (req, reply) => {
    const actor = await authenticate(req, reply)
    if (actor === null) return reply
    const result = await ops.deletePage(actor, { slug: slugParam(req), baseHash: ifMatch(req) })
    if (result.ok) return reply.code(204).header('cache-control', 'no-store').send()
    return send(reply, result)
  })
  app.post(
    '/api/v1/moves',
    handle((actor, req) => ops.movePage(actor, req.body)),
  )
}
