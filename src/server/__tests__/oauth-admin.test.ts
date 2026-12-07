// ─── /admin: OAuth clients & MCP connections (API + rendered sections) ──────

import { describe, it, expect, beforeEach } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { usersFixture } from './helpers/users-fixture'
import { grantToken } from './helpers/oauth-tokens'
import { loadConfig, type ServerConfig } from '../config'
import { buildApp } from '../app'
import { createMemoryPagesRepository } from '../db/pages-memory'
import { createMemoryOAuthRepository } from '../db/oauth-memory'
import type { OAuthRepository } from '../oauth/repository'
import { seal } from '../auth/session'
import { hashCredential } from '../oauth/tokens'

const PUBLIC = 'https://wiki.test'
const ORIGIN = 'http://localhost'
const baseEnv = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgres://x/y',
  OIDC_ISSUER: 'https://idp.test',
  OIDC_CLIENT_ID: 'wn',
  OIDC_CLIENT_SECRET: 's3cr3t-value-xxxxxxxxxxxxxxxxxxxxxx',
  OIDC_REDIRECT_URL: 'http://localhost:3000/oidc/callback',
  SESSION_SECRETS: 'a'.repeat(32),
}

function cookieFor(config: ServerConfig, sub: string): string {
  return (
    'wn_session=' +
    seal({ exp: Math.floor(Date.now() / 1000) + 300, sub, name: sub }, config.sessionSecrets)
  )
}

describe('OAuth administration', () => {
  let app: FastifyInstance
  let config: ServerConfig
  let oauth: OAuthRepository
  let admin: string

  beforeEach(async () => {
    config = loadConfig({ ...baseEnv, PUBLIC_URL: PUBLIC })
    oauth = createMemoryOAuthRepository()
    app = await buildApp({
      config,
      pages: createMemoryPagesRepository(),
      users: usersFixture({ users: { 'admin-1': 'admin', 'editor-1': 'editor' } }),
      relyingParty: null,
      oauth,
    })
    admin = cookieFor(config, 'admin-1')
  })

  const post = (url: string, payload: unknown, headers: Record<string, string> = {}) =>
    app.inject({
      method: 'POST',
      url,
      headers: { cookie: admin, origin: ORIGIN, ...headers },
      payload: payload as object,
    })

  async function token(clientId: string, secret: string) {
    return app.inject({
      method: 'POST',
      url: '/oauth/token',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: clientId,
        client_secret: secret,
      }).toString(),
    })
  }

  it('creates a machine client whose secret is shown once and works', async () => {
    const res = await post('/api/oauth-clients', {
      type: 'machine',
      name: 'Nightly import',
      surface: 'api',
      role: 'editor',
    })
    expect(res.statusCode).toBe(201)
    expect(res.headers['cache-control']).toBe('no-store')
    const { client, secret } = res.json() as { client: { id: string }; secret: string }
    expect(client).toMatchObject({
      kind: 'confidential',
      surface: 'api',
      role: 'editor',
      name: 'Nightly import',
    })
    expect(client).not.toHaveProperty('secretHash')
    expect(client.id).toMatch(/^wnc_/)
    expect(secret).toMatch(/^wn_cs_/)
    expect((await token(client.id, secret)).statusCode).toBe(200)
    expect((await oauth.getClient(client.id))?.createdBy).toBe('admin-1')
  })

  it('creates an MCP app with validated redirect URIs', async () => {
    const ok = await post('/api/oauth-clients', {
      type: 'app',
      name: 'Inspector',
      redirectUris: ['http://localhost:6274/oauth/callback', 'https://app.example/cb'],
    })
    expect(ok.statusCode).toBe(201)
    expect(ok.json().secret).toBeUndefined()
    expect(ok.json().client).toMatchObject({ kind: 'public', surface: 'mcp', role: null })

    for (const bad of [
      { type: 'app', name: 'X', redirectUris: ['http://evil.example/cb'] },
      { type: 'app', name: 'X', redirectUris: [] },
      { type: 'machine', name: 'X', surface: 'web', role: 'editor' },
      { type: 'machine', name: 'X', surface: 'api', role: 'admin' },
      { type: 'machine', name: ' ', surface: 'api', role: 'editor' },
      { type: 'other', name: 'X' },
    ]) {
      const res = await post('/api/oauth-clients', bad)
      expect(res.statusCode, JSON.stringify(bad)).toBe(400)
      expect(res.json().error).toEqual(expect.any(String))
    }
  })

  it('rotates a machine secret: the old one stops working at once', async () => {
    const created = (
      await post('/api/oauth-clients', {
        type: 'machine',
        name: 'M',
        surface: 'mcp',
        role: 'viewer',
      })
    ).json()
    const rotated = await post('/api/oauth-clients/rotate', { id: created.client.id })
    expect(rotated.statusCode).toBe(200)
    expect((await token(created.client.id, created.secret)).statusCode).toBe(401)
    expect((await token(created.client.id, rotated.json().secret)).statusCode).toBe(200)

    const app2 = (
      await post('/api/oauth-clients', {
        type: 'app',
        name: 'A',
        redirectUris: ['https://a.example/cb'],
      })
    ).json()
    expect((await post('/api/oauth-clients/rotate', { id: app2.client.id })).statusCode).toBe(400)
    expect((await post('/api/oauth-clients/rotate', { id: 'nope' })).statusCode).toBe(404)
  })

  it('deleting a client ends its tokens', async () => {
    const raw = await grantToken(oauth, PUBLIC, { surface: 'api', clientId: 'wnc_gone' })
    expect((await post('/api/oauth-clients/delete', { id: 'wnc_gone' })).statusCode).toBe(204)
    expect(await oauth.findToken(hashCredential(raw))).toBeNull()
    expect((await post('/api/oauth-clients/delete', { id: 'wnc_gone' })).statusCode).toBe(404)
  })

  it('blocks and unblocks a self-registered app; blocking ends its connections', async () => {
    const id = 'https://app.example/client.json'
    await oauth.upsertCimdClient({
      id,
      name: 'App',
      redirectUris: ['https://app.example/cb'],
      metadataExpiresAt: Date.now() + 60_000,
    })
    const raw = await grantToken(oauth, PUBLIC, {
      surface: 'mcp',
      clientId: id,
      userSub: 'editor-1',
    })
    const blocked = await post('/api/oauth-clients/block', { id, blocked: true })
    expect(blocked.json().client.blockedAt).toEqual(expect.any(Number))
    expect(await oauth.findToken(hashCredential(raw))).toBeNull()
    expect(await oauth.listGrants()).toEqual([])
    expect(
      (await post('/api/oauth-clients/block', { id, blocked: false })).json().client.blockedAt,
    ).toBeNull()
    expect((await post('/api/oauth-clients/block', { id, blocked: 'yes' })).statusCode).toBe(400)
    expect((await post('/api/oauth-clients/block', { id: 'nope', blocked: true })).statusCode).toBe(
      404,
    )
  })

  it('revokes a user’s connection', async () => {
    const raw = await grantToken(oauth, PUBLIC, { surface: 'mcp', userSub: 'editor-1' })
    const [grant] = await oauth.listGrants()
    expect((await post('/api/oauth-grants/revoke', { id: grant!.id })).statusCode).toBe(204)
    expect(await oauth.findToken(hashCredential(raw))).toBeNull()
    expect((await post('/api/oauth-grants/revoke', { id: grant!.id })).statusCode).toBe(404)
    expect((await post('/api/oauth-grants/revoke', { id: 'x' })).statusCode).toBe(400)
  })

  it('is admin-only and same-origin only', async () => {
    const body = { type: 'machine', name: 'X', surface: 'api', role: 'editor' }
    const anon = await app.inject({
      method: 'POST',
      url: '/api/oauth-clients',
      headers: { origin: ORIGIN },
      payload: body,
    })
    expect(anon.statusCode).toBe(401)
    const editor = await post('/api/oauth-clients', body, { cookie: cookieFor(config, 'editor-1') })
    expect(editor.statusCode).toBe(403)
    const noOrigin = await app.inject({
      method: 'POST',
      url: '/api/oauth-clients',
      headers: { cookie: admin },
      payload: body,
    })
    expect(noOrigin.statusCode).toBe(403)
    expect(await oauth.listClients()).toEqual([])
  })

  it('lists clients and connections on /admin/integrations, escaping remote names', async () => {
    await oauth.upsertCimdClient({
      id: 'https://evil.example/c.json',
      name: '<img src=x onerror=alert(1)>',
      redirectUris: ['https://evil.example/cb'],
      metadataExpiresAt: Date.now() + 60_000,
    })
    await grantToken(oauth, PUBLIC, {
      surface: 'mcp',
      clientId: 'https://evil.example/c.json',
      userSub: 'editor-1',
    })
    await grantToken(oauth, PUBLIC, { surface: 'api', clientId: 'wnc_m' })
    const res = await app.inject({
      method: 'GET',
      url: '/admin/integrations',
      headers: { cookie: admin },
    })
    expect(res.statusCode).toBe(200)
    expect(res.body).toContain('<h2>OAuth clients</h2>')
    expect(res.body).toContain('<h2>MCP connections</h2>')
    expect(res.body).toContain('&lt;img src=x onerror=alert(1)&gt;')
    expect(res.body).not.toContain('<img src=x')
    expect(res.body).toContain('data-action="block"')
    expect(res.body).toContain('data-action="rotate"')
    expect(res.body).toMatch(/<tr data-grant-id="\d+"><td>editor-1/)
  })

  it('explains how to enable OAuth when PUBLIC_URL is unset', async () => {
    const off = await buildApp({
      config: loadConfig(baseEnv),
      pages: createMemoryPagesRepository(),
      users: usersFixture({ users: { 'admin-1': 'admin' } }),
      relyingParty: null,
    })
    const res = await off.inject({
      method: 'GET',
      url: '/admin/integrations',
      headers: { cookie: admin },
    })
    expect(res.body).toContain('Set <code>PUBLIC_URL</code>')
    expect(
      (
        await off.inject({
          method: 'POST',
          url: '/api/oauth-clients',
          headers: { cookie: admin, origin: ORIGIN },
          payload: {},
        })
      ).statusCode,
    ).toBe(404)
  })
})
