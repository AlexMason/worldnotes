// ─── Live page events (Server-Sent Events) ───────────────────────────────────
// GET /api/page-events?slug=<slug> streams the page's state (`event: page`,
// data `{version}` | `{version:null}` | `{version:null,movedTo}`): once on
// connect, then after every write that touches the slug. One stream follows
// ONE page — a site-wide feed would hand anonymous readers the slug of every
// write. Lives outside /api/pages/* (that wildcard would read the path as a
// slug). Same read gate as the pages API; a full hub answers 503 and the page
// simply stays static (EventSource does not retry a non-200).

import type { FastifyInstance } from 'fastify'
import { requireLoginJson } from '../auth/login-gate'
import type { AppSettings } from '../settings'
import type { LiveHub } from '../live'
import type { LivePageState } from '../../shared/dto'
import { validateSlug } from '../../shared/slug'

/** Comment ping interval — under Cloudflare's 100 s idle-connection cutoff. */
export const HEARTBEAT_MS = 25_000

export interface PageEventDeps {
  hub: LiveHub
  getSettings: () => AppSettings
  /** Heartbeat interval (tests shorten it). */
  heartbeatMs?: number
}

export async function registerPageEventRoutes(
  app: FastifyInstance,
  deps: PageEventDeps,
): Promise<void> {
  const readGate = requireLoginJson(deps.getSettings)
  const heartbeatMs = deps.heartbeatMs ?? HEARTBEAT_MS

  app.get<{ Querystring: { slug?: unknown } }>(
    '/api/page-events',
    { preHandler: [readGate] },
    async (req, reply) => {
      const raw = req.query.slug
      const validated = typeof raw === 'string' ? validateSlug(raw) : null
      if (!validated?.ok) {
        return reply
          .code(400)
          .header('cache-control', 'no-store')
          .send({ error: validated ? validated.error : 'slug is required' })
      }

      const res = reply.raw
      const write = (chunk: string): void => {
        if (!res.writableEnded && !res.destroyed) res.write(chunk)
      }
      // Subscribing first tells us about the cap before the response is
      // committed; the hub delivers the initial state asynchronously, i.e.
      // after the head below is written.
      const unsubscribe = deps.hub.subscribe(
        validated.slug,
        (state: LivePageState) => write(`event: page\ndata: ${JSON.stringify(state)}\n\n`),
        () => res.end(),
      )
      if (unsubscribe === null) {
        // Operators otherwise cannot tell why pages stopped live-updating.
        req.log.warn({ streams: deps.hub.size }, 'live stream cap reached')
        return reply
          .code(503)
          .header('cache-control', 'no-store')
          .send({ error: 'too many live connections' })
      }

      reply.hijack()
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-store, no-transform',
        'x-accel-buffering': 'no',
        connection: 'keep-alive',
      })
      write('retry: 5000\n\n')
      const heartbeat = setInterval(() => write(': ping\n\n'), heartbeatMs)
      const release = (): void => {
        clearInterval(heartbeat)
        unsubscribe()
      }
      res.on('close', release)
      // A client that left while the request sat in async hooks (session /
      // role lookup) closed the socket BEFORE this listener existed: its
      // 'close' already fired, so release now or the slot leaks forever.
      if (res.destroyed || req.raw.destroyed || req.raw.socket.destroyed) release()
    },
  )
}
