// ─── /api/page-events over a real socket (inject cannot observe a stream) ────

import { describe, it, expect, afterEach, vi } from 'vitest'
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify'
import { usersFixture } from './helpers/users-fixture'
import { loadConfig, type ServerConfig } from '../config'
import { buildApp } from '../app'
import { createMemoryPagesRepository } from '../db/pages-memory'
import { createMemorySettingsRepository } from '../db/settings-memory'
import { seal } from '../auth/session'
import { createLiveHub } from '../live'
import { registerPageEventRoutes } from '../routes/page-events'
import type { AppSettings } from '../settings'

const baseEnv = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgres://x/y',
  OIDC_ISSUER: 'https://idp.test',
  OIDC_CLIENT_ID: 'wn',
  OIDC_CLIENT_SECRET: 's3cr3t-value-xxxxxxxxxxxxxxxxxxxxxx',
  OIDC_REDIRECT_URL: 'http://localhost:3000/oidc/callback',
  SESSION_SECRETS: 'a'.repeat(32),
}

function editorCookie(config: ServerConfig): string {
  return (
    'wn_session=' +
    seal(
      { exp: Math.floor(Date.now() / 1000) + 300, sub: 'user-1', email: 'e@x.test', name: 'E' },
      config.sessionSecrets,
    )
  )
}

interface SseEvent {
  event: string
  data: string
}

/** An open event stream: parsed `event:` blocks and raw comment lines, in order. */
interface Stream {
  status: number
  headers: Headers
  /** The next `event: page` payload (waits for it). */
  next(): Promise<unknown>
  /** Resolves once a `: ping` comment arrived. */
  ping(): Promise<void>
  /** Resolves when the server ended the stream. */
  ended: Promise<void>
  close(): void
}

async function openStream(base: string, query: string, headers?: HeadersInit): Promise<Stream> {
  const abort = new AbortController()
  const res = await fetch(`${base}/api/page-events?${query}`, { signal: abort.signal, headers })
  const events: SseEvent[] = []
  let pings = 0
  let wake: (() => void) | null = null
  let ended!: () => void
  const endedP = new Promise<void>((r) => (ended = r))
  const notify = (): void => {
    wake?.()
    wake = null
  }
  const wait = (): Promise<void> => new Promise<void>((r) => (wake = r))

  if (res.body) {
    void (async () => {
      const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader()
      let buf = ''
      try {
        for (;;) {
          const { value, done } = await reader.read()
          if (done) break
          buf += value
          let sep: number
          while ((sep = buf.indexOf('\n\n')) !== -1) {
            const block = buf.slice(0, sep)
            buf = buf.slice(sep + 2)
            if (block.startsWith(': ping')) pings++
            const event = /^event: (.*)$/m.exec(block)?.[1]
            const data = /^data: (.*)$/m.exec(block)?.[1]
            if (event && data !== undefined) events.push({ event, data })
          }
          notify()
        }
      } catch {
        /* aborted */
      }
      ended()
      notify()
    })()
  }

  return {
    status: res.status,
    headers: res.headers,
    async next() {
      while (events.length === 0) await wait()
      return JSON.parse(events.shift()!.data)
    },
    async ping() {
      while (pings === 0) await wait()
    },
    ended: endedP,
    close: () => abort.abort(),
  }
}

describe('GET /api/page-events', () => {
  let app: FastifyInstance | null = null
  const streams: Stream[] = []

  afterEach(async () => {
    for (const s of streams.splice(0)) s.close()
    await app?.close()
    app = null
  })

  async function start(settingsSeed: Record<string, string> = {}) {
    const config = loadConfig(baseEnv)
    const repo = createMemoryPagesRepository()
    app = await buildApp({
      config,
      pages: repo,
      settings: createMemorySettingsRepository(settingsSeed),
      users: usersFixture(),
      relyingParty: null,
    })
    const base = await app.listen({ port: 0, host: '127.0.0.1' })
    const auth = editorCookie(config)
    const open = async (query: string, headers?: HeadersInit) => {
      const s = await openStream(base, query, headers)
      streams.push(s)
      return s
    }
    return { app, repo, auth, open }
  }

  it('streams the current state, then one state per write', async () => {
    const { app, repo, auth, open } = await start()
    await repo.put('page', { title: 'P', content: 'v1' })
    const s = await open('slug=page')
    expect(s.status).toBe(200)
    expect(s.headers.get('content-type')).toBe('text/event-stream; charset=utf-8')
    expect(s.headers.get('cache-control')).toBe('no-store, no-transform')
    expect(await s.next()).toEqual({ version: 1 })

    const put = await app.inject({
      method: 'PUT',
      url: '/api/pages/page',
      payload: { content: 'v2' },
      headers: { cookie: auth, 'if-match': '"1"' },
    })
    expect(put.statusCode).toBe(200)
    expect(await s.next()).toEqual({ version: 2 })

    const del = await app.inject({
      method: 'DELETE',
      url: '/api/pages/page',
      headers: { cookie: auth },
    })
    expect(del.statusCode).toBe(204)
    expect(await s.next()).toEqual({ version: null })
  })

  it('reports a move on the old slug and a new version on a rewritten page', async () => {
    const { app, repo, auth, open } = await start()
    await repo.put('old', { title: 'Old', content: 'moving' })
    await repo.put('linker', { title: 'L', content: 'see [[/old]]' })
    const moved = await open('slug=old')
    const linker = await open('slug=linker')
    expect(await moved.next()).toEqual({ version: 1 })
    expect(await linker.next()).toEqual({ version: 1 })

    const res = await app.inject({
      method: 'POST',
      url: '/api/page-moves',
      payload: { from: 'old', to: 'new' },
      headers: { cookie: auth },
    })
    expect(res.statusCode).toBe(200)
    expect(await moved.next()).toEqual({ version: null, movedTo: 'new' })
    expect(await linker.next()).toEqual({ version: 2 })
  })

  it('rejects a missing or invalid slug with 400', async () => {
    const { open } = await start()
    expect((await open('')).status).toBe(400)
    expect((await open('slug=Not%20A%20Slug')).status).toBe(400)
  })

  it('is gated like the pages API while login-only', async () => {
    const { auth, open } = await start({ require_login: 'true' })
    expect((await open('slug=page')).status).toBe(403)
    const authed = await open('slug=page', { cookie: auth })
    expect(authed.status).toBe(200)
    expect(await authed.next()).toEqual({ version: null })
  })

  it('lets app.close() finish with a stream open', async () => {
    const { open } = await start()
    const s = await open('slug=page')
    await s.next()
    await app!.close()
    app = null
    await s.ended
  })
})

describe('page-events route (bare app)', () => {
  let app: FastifyInstance | null = null
  const streams: Stream[] = []

  afterEach(async () => {
    for (const s of streams.splice(0)) s.close()
    await app?.close()
    app = null
  })

  async function bare(opts: {
    maxStreams?: number
    heartbeatMs?: number
    onRequest?: (req: FastifyRequest) => Promise<void>
  }) {
    const pages = createMemoryPagesRepository()
    const hub = createLiveHub({ pages, maxStreams: opts.maxStreams })
    // Close the client's pooled keep-alive sockets too, or close() idles ~4 s.
    app = Fastify({ forceCloseConnections: true })
    app.addHook('preClose', (done) => {
      hub.closeAll()
      done()
    })
    if (opts.onRequest) app.addHook('onRequest', opts.onRequest)
    await registerPageEventRoutes(app, {
      hub,
      getSettings: () => ({ requireLogin: false }) as AppSettings,
      heartbeatMs: opts.heartbeatMs,
    })
    const base = await app.listen({ port: 0, host: '127.0.0.1' })
    const open = async (query: string) => {
      const s = await openStream(base, query)
      streams.push(s)
      return s
    }
    return { open, hub, base }
  }

  it('releases the slot of a client that left while the request sat in async hooks', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    let socketClosed!: Promise<void>
    let entered!: () => void
    const inHook = new Promise<void>((r) => (entered = r))
    const { hub, base } = await bare({
      // Stands in for the session/role lookup (users.ensure hits the DB).
      onRequest: async (req) => {
        socketClosed = new Promise((r) => req.raw.socket.once('close', () => r()))
        entered()
        await gate
      },
    })
    const subscribe = vi.spyOn(hub, 'subscribe')
    const abort = new AbortController()
    const pending = fetch(`${base}/api/page-events?slug=a`, { signal: abort.signal }).catch(
      () => null,
    )
    await inHook
    abort.abort()
    await socketClosed
    release()
    await pending
    await vi.waitFor(() => expect(subscribe).toHaveBeenCalledOnce())
    expect(hub.size).toBe(0)
  })

  it('answers 503 once the hub is full, and admits again after a stream closes', async () => {
    const { open } = await bare({ maxStreams: 1 })
    const first = await open('slug=a')
    await first.next()
    const refused = await open('slug=b')
    expect(refused.status).toBe(503)
    first.close()
    await first.ended
    // The server notices the closed socket asynchronously; retry until admitted.
    let admitted = await open('slug=b')
    while (admitted.status === 503) admitted = await open('slug=b')
    expect(admitted.status).toBe(200)
  })

  it('sends heartbeat comments', async () => {
    const { open } = await bare({ heartbeatMs: 5 })
    const s = await open('slug=a')
    await s.ping()
  })
})
