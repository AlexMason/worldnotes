// ─── Token API (/api/v1): bearer auth, HTTP mapping, CORS ───────────────────

import { describe, it, expect, beforeEach } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { usersFixture } from './helpers/users-fixture'
import { grantToken } from './helpers/oauth-tokens'
import { loadConfig } from '../config'
import { buildApp } from '../app'
import { createMemoryPagesRepository } from '../db/pages-memory'
import { createMemoryOAuthRepository } from '../db/oauth-memory'
import type { OAuthRepository } from '../oauth/repository'
import { seal } from '../auth/session'
import { contentHash } from '../pages/content-hash'

const PUBLIC = 'https://wiki.test'
const baseEnv = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgres://x/y',
  OIDC_ISSUER: 'https://idp.test',
  OIDC_CLIENT_ID: 'wn',
  OIDC_CLIENT_SECRET: 's3cr3t-value-xxxxxxxxxxxxxxxxxxxxxx',
  OIDC_REDIRECT_URL: 'http://localhost:3000/oidc/callback',
  SESSION_SECRETS: 'a'.repeat(32),
  PUBLIC_URL: PUBLIC,
}
const METADATA = `${PUBLIC}/.well-known/oauth-protected-resource/api/v1`

describe('/api/v1', () => {
  let app: FastifyInstance
  let oauth: OAuthRepository
  let users: ReturnType<typeof usersFixture>
  let pages: ReturnType<typeof createMemoryPagesRepository>
  let token: string
  const writes: string[] = []

  beforeEach(async () => {
    oauth = createMemoryOAuthRepository()
    users = usersFixture({
      users: { 'admin-1': 'admin', 'user-1': 'editor', 'viewer-1': 'viewer' },
    })
    pages = createMemoryPagesRepository()
    writes.length = 0
    app = await buildApp({
      config: loadConfig(baseEnv),
      pages,
      users,
      relyingParty: null,
      oauth,
      onPageWrite: (slug) => writes.push(slug),
    })
    token = await grantToken(oauth, PUBLIC, { surface: 'api', clientId: 'wnc_bot' })
  })

  const call = (
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    opts: { token?: string; payload?: unknown; headers?: Record<string, string> } = {},
  ) =>
    app.inject({
      method,
      url,
      headers: {
        ...(opts.token !== undefined ? { authorization: `Bearer ${opts.token}` } : {}),
        ...opts.headers,
      },
      ...(opts.payload !== undefined ? { payload: opts.payload as object } : {}),
    })

  it('publishes RFC 9728 protected-resource metadata', async () => {
    const res = await call('GET', '/.well-known/oauth-protected-resource/api/v1')
    expect(res.json()).toEqual({
      resource: `${PUBLIC}/api/v1`,
      authorization_servers: [PUBLIC],
      scopes_supported: ['pages:read', 'pages:write'],
      bearer_methods_supported: ['header'],
      resource_name: 'WorldNotes page API',
    })
    expect(res.headers['access-control-allow-origin']).toBe('*')
  })

  describe('bearer authentication', () => {
    it('challenges a request without a token', async () => {
      const res = await call('GET', '/api/v1/pages')
      expect(res.statusCode).toBe(401)
      expect(res.headers['www-authenticate']).toBe(
        `Bearer scope="pages:read pages:write", resource_metadata="${METADATA}"`,
      )
    })

    it('ignores session cookies', async () => {
      const cookie =
        'wn_session=' +
        seal(
          { exp: Math.floor(Date.now() / 1000) + 300, sub: 'user-1' },
          loadConfig(baseEnv).sessionSecrets,
        )
      expect((await call('GET', '/api/v1/pages', { headers: { cookie } })).statusCode).toBe(401)
    })

    it('rejects a malformed header with 400 and bad tokens with invalid_token', async () => {
      const malformed = await call('GET', '/api/v1/pages', {
        headers: { authorization: 'Token abc' },
      })
      expect(malformed.statusCode).toBe(400)
      expect(malformed.headers['www-authenticate']).toContain('error="invalid_request"')

      const expired = await grantToken(oauth, PUBLIC, { surface: 'api', expiresAt: Date.now() - 1 })
      const forMcp = await grantToken(oauth, PUBLIC, { surface: 'mcp', role: 'editor' })
      for (const bad of ['wn_at_unknown', expired, forMcp]) {
        const res = await call('GET', '/api/v1/pages', { token: bad })
        expect(res.statusCode, bad).toBe(401)
        expect(res.headers['www-authenticate']).toContain('error="invalid_token"')
        expect(res.headers['www-authenticate']).toContain(`resource_metadata="${METADATA}"`)
      }
    })

    it('stops honoring tokens of a deleted or blocked client', async () => {
      await oauth.deleteClient('wnc_bot')
      expect((await call('GET', '/api/v1/pages', { token })).statusCode).toBe(401)
    })

    it('uses the user’s current role for user-delegated tokens', async () => {
      // A user-delegated token minted for the API resource (the API itself
      // only issues client credentials; the bearer check is shared).
      const userToken = await grantToken(oauth, PUBLIC, {
        surface: 'api',
        userSub: 'user-1',
        resource: `${PUBLIC}/api/v1`,
      })
      const created = await call('POST', '/api/v1/pages', {
        token: userToken,
        payload: { slug: 'mine', content: 'x' },
      })
      expect(created.statusCode).toBe(201)
      expect(created.json().updatedBy).toBe('user-1')
      await users.setRoleGuarded('user-1', 'viewer', 'admin-1')
      const denied = await call('POST', '/api/v1/pages', {
        token: userToken,
        payload: { slug: 'mine2', content: 'x' },
      })
      expect(denied.statusCode).toBe(403)
      expect(denied.json()).toEqual({ error: 'forbidden', needed: 'pages:write', reason: 'role' })
      expect(denied.headers['www-authenticate']).toBeUndefined()
    })

    it('a read-only token gets a 403 insufficient_scope challenge on writes', async () => {
      const readOnly = await grantToken(oauth, PUBLIC, {
        surface: 'api',
        clientId: 'wnc_reader',
        role: 'viewer',
        scopes: ['pages:read'],
      })
      const res = await call('POST', '/api/v1/pages', {
        token: readOnly,
        payload: { slug: 'x', content: 'x' },
      })
      expect(res.statusCode).toBe(403)
      expect(res.headers['www-authenticate']).toBe(
        `Bearer error="insufficient_scope", error_description="this operation needs pages:write", scope="pages:write", resource_metadata="${METADATA}"`,
      )
    })
  })

  it('creates, reads, updates, edits and deletes with content-hash preconditions', async () => {
    const created = await call('POST', '/api/v1/pages', {
      token,
      payload: { slug: 'lore/gods', content: '# Gods\n\nOld ones.' },
    })
    expect(created.statusCode).toBe(201)
    const hash1 = contentHash('# Gods\n\nOld ones.')
    expect(created.headers.etag).toBe(`"${hash1}"`)
    expect(created.headers['cache-control']).toBe('no-store')
    expect(created.json()).toMatchObject({
      slug: 'lore/gods',
      title: 'Gods',
      hash: hash1,
      updatedBy: 'client:wnc_bot',
    })

    const got = await call('GET', '/api/v1/pages/lore/gods', { token })
    expect(got.headers.etag).toBe(`"${hash1}"`)

    const noMatch = await call('PUT', '/api/v1/pages/lore/gods', {
      token,
      payload: { content: 'x' },
    })
    expect(noMatch.statusCode).toBe(428)
    expect(noMatch.json()).toEqual({ error: 'precondition_required' })

    const updated = await call('PUT', '/api/v1/pages/lore/gods', {
      token,
      payload: { content: '# Gods\n\nNew ones.' },
      headers: { 'if-match': `"${hash1}"` },
    })
    expect(updated.statusCode).toBe(200)
    const hash2 = contentHash('# Gods\n\nNew ones.')
    expect(updated.headers.etag).toBe(`"${hash2}"`)

    const stale = await call('PATCH', '/api/v1/pages/lore/gods', {
      token,
      payload: { op: 'append', text: 'lost' },
      headers: { 'if-match': `"${hash1}"` },
    })
    expect(stale.statusCode).toBe(409)
    expect(stale.headers.etag).toBe(`"${hash2}"`)
    expect(stale.json()).toMatchObject({ error: 'conflict', current: { hash: hash2, version: 2 } })

    const edited = await call('PATCH', '/api/v1/pages/lore/gods', {
      token,
      payload: { op: 'replace', find: 'New', replace: 'Young' },
      headers: { 'if-match': hash2 },
    })
    expect(edited.json().content).toBe('# Gods\n\nYoung ones.')

    const ambiguous = await call('PATCH', '/api/v1/pages/lore/gods', {
      token,
      payload: { op: 'replace', find: 'n', replace: 'N' },
      headers: { 'if-match': `"${edited.json().hash}"` },
    })
    expect(ambiguous.statusCode).toBe(422)
    expect(ambiguous.json()).toEqual({
      error: 'edit_not_applicable',
      reason: 'ambiguous',
      count: 2,
    })

    expect(
      (
        await call('DELETE', '/api/v1/pages/lore/gods', {
          token,
          headers: { 'if-match': `"${hash2}"` },
        })
      ).statusCode,
    ).toBe(409)
    const deleted = await call('DELETE', '/api/v1/pages/lore/gods', {
      token,
      headers: { 'if-match': `"${edited.json().hash}"` },
    })
    expect(deleted.statusCode).toBe(204)
    expect((await call('GET', '/api/v1/pages/lore/gods', { token })).statusCode).toBe(404)
    // Every write invalidated caches and notified live readers.
    expect(writes.filter((s) => s === 'lore/gods')).toHaveLength(4)
  })

  it('lists, searches, follows links and moves', async () => {
    await pages.put('w/a', { title: 'Alpha', content: 'see [[/w/b]]', links: ['w/b'] })
    await pages.put('w/b', { title: 'Beta', content: 'dragons live here' })
    const list = await call('GET', '/api/v1/pages?prefix=w&limit=1', { token })
    expect(list.json()).toEqual({
      pages: [{ slug: 'w/a', title: 'Alpha', updatedAt: expect.any(Number) }],
      nextCursor: 'w/a',
    })
    expect((await call('GET', '/api/v1/pages?limit=abc', { token })).statusCode).toBe(400)

    const search = await call('GET', '/api/v1/search?q=dragonz', { token })
    expect(search.json().results[0]).toMatchObject({ slug: 'w/b', snippet: 'dragons live here' })
    expect((await call('GET', '/api/v1/search?q=a&q=b', { token })).statusCode).toBe(400)

    const links = await call('GET', '/api/v1/links/w/b', { token })
    expect(links.json()).toEqual({
      slug: 'w/b',
      outgoing: [],
      backlinks: [{ slug: 'w/a', title: 'Alpha' }],
    })

    const moved = await call('POST', '/api/v1/moves', {
      token,
      payload: { from: 'w/b', to: 'w/c' },
    })
    expect(moved.json()).toEqual({
      moved: [{ from: 'w/b', to: 'w/c' }],
      rewritten: ['w/a'],
      settings: [],
    })
    const viaAlias = await call('GET', '/api/v1/pages/w/b', { token })
    expect(viaAlias.json()).toMatchObject({ slug: 'w/c', redirectedFrom: 'w/b' })
    const writeAlias = await call('PATCH', '/api/v1/pages/w/b', {
      token,
      payload: { op: 'append', text: 'x' },
      headers: { 'if-match': viaAlias.json().hash },
    })
    expect(writeAlias.statusCode).toBe(409)
    expect(writeAlias.json()).toEqual({ error: 'moved', movedTo: 'w/c' })
  })

  it('answers CORS preflights from any origin', async () => {
    const res = await app.inject({ method: 'OPTIONS', url: '/api/v1/pages/a/b' })
    expect(res.statusCode).toBe(204)
    expect(res.headers['access-control-allow-origin']).toBe('*')
    expect(res.headers['access-control-allow-headers']).toContain('if-match')
    expect(res.headers['access-control-expose-headers']).toContain('etag')
  })
})
