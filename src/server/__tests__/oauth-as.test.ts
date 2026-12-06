// ─── OAuth authorization server (memory stores, injected clock and CIMD) ────

import { describe, it, expect, beforeEach } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { usersFixture } from './helpers/users-fixture'
import { loadConfig, type ServerConfig } from '../config'
import { buildApp } from '../app'
import { createMemoryPagesRepository } from '../db/pages-memory'
import { createMemoryOAuthRepository } from '../db/oauth-memory'
import { seal } from '../auth/session'
import type { OAuthRepository } from '../oauth/repository'
import type { CimdResult } from '../oauth/cimd'
import { hashCredential, newCredential, pkceChallenge } from '../oauth/tokens'
import { redirectAllowed } from '../oauth/redirect-uris'
import { appClient, machineClient } from './helpers/oauth-contract'

const PUBLIC = 'https://wiki.test'
const MCP = `${PUBLIC}/mcp`
const API = `${PUBLIC}/api/v1`
const REDIRECT = 'http://localhost/callback'
const VERIFIER = 'v'.repeat(64)
const CHALLENGE = pkceChallenge(VERIFIER)
const CIMD_ID = 'https://app.example/oauth/client.json'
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

interface Harness {
  app: FastifyInstance
  config: ServerConfig
  oauth: OAuthRepository
  clock: { now: number }
  cimdCalls: string[]
  cimdResults: Map<string, CimdResult>
}

async function harness(env: Record<string, string> = { PUBLIC_URL: PUBLIC }): Promise<Harness> {
  const config = loadConfig({ ...baseEnv, ...env })
  const clock = { now: Date.now() }
  const oauth = createMemoryOAuthRepository(() => clock.now)
  const cimdCalls: string[] = []
  const cimdResults = new Map<string, CimdResult>()
  const app = await buildApp({
    config,
    pages: createMemoryPagesRepository(),
    users: usersFixture({
      users: { 'user-1': 'editor', 'user-2': 'editor', 'viewer-1': 'viewer' },
    }),
    relyingParty: null,
    oauth,
    now: () => clock.now,
    cimd: async (id) => {
      cimdCalls.push(id)
      return cimdResults.get(id) ?? { ok: false, error: 'not found' }
    },
  })
  return { app, config, oauth, clock, cimdCalls, cimdResults }
}

function cookieFor(config: ServerConfig, sub: string): string {
  return (
    'wn_session=' +
    seal(
      { exp: Math.floor(Date.now() / 1000) + 3600, sub, email: `${sub}@x.test`, name: sub },
      config.sessionSecrets,
    )
  )
}

function authorizeUrl(params: Record<string, string | undefined> = {}): string {
  const q = new URLSearchParams()
  const all: Record<string, string | undefined> = {
    response_type: 'code',
    client_id: 'app-1',
    redirect_uri: REDIRECT,
    code_challenge: CHALLENGE,
    code_challenge_method: 'S256',
    state: 'st-1',
    resource: MCP,
    ...params,
  }
  for (const [k, v] of Object.entries(all)) if (v !== undefined) q.set(k, v)
  return `/oauth/authorize?${q}`
}

function form(params: Record<string, string>): string {
  return new URLSearchParams(params).toString()
}

const FORM = { 'content-type': 'application/x-www-form-urlencoded' }

/** The sealed consent request embedded in a consent page. */
function sealedRequest(html: string): string {
  const m = /name="request" value="([^"]+)"/.exec(html)
  if (!m) throw new Error('no consent form in page')
  return m[1]!
}

function location(res: { headers: Record<string, unknown> }): URL {
  return new URL(String(res.headers.location))
}

describe('OAuth authorization server', () => {
  let h: Harness
  let user: string

  beforeEach(async () => {
    h = await harness()
    user = cookieFor(h.config, 'user-1')
    await h.oauth.createClient(appClient('app-1', { redirectUris: [REDIRECT] }))
  })

  /** Authorize → consent → approve (or straight through on remembered consent); the code redirect. */
  async function approve(params: Record<string, string | undefined> = {}, cookie = user) {
    const consent = await h.app.inject({
      method: 'GET',
      url: authorizeUrl(params),
      headers: { cookie },
    })
    if (consent.statusCode === 302) return consent
    expect(consent.statusCode).toBe(200)
    return h.app.inject({
      method: 'POST',
      url: '/oauth/authorize',
      headers: { cookie, origin: ORIGIN, ...FORM },
      payload: form({ request: sealedRequest(consent.body), decision: 'approve' }),
    })
  }

  async function exchange(code: string, over: Record<string, string> = {}) {
    return h.app.inject({
      method: 'POST',
      url: '/oauth/token',
      headers: FORM,
      payload: form({
        grant_type: 'authorization_code',
        client_id: 'app-1',
        code,
        redirect_uri: REDIRECT,
        code_verifier: VERIFIER,
        ...over,
      }),
    })
  }

  async function tokensViaCode(params: Record<string, string | undefined> = {}) {
    const redirected = await approve(params)
    const code = location(redirected).searchParams.get('code')!
    const res = await exchange(code)
    expect(res.statusCode).toBe(200)
    return {
      code,
      ...(res.json() as { access_token: string; refresh_token: string; scope: string }),
    }
  }

  it('publishes RFC 8414 metadata', async () => {
    const res = await h.app.inject({
      method: 'GET',
      url: '/.well-known/oauth-authorization-server',
    })
    expect(res.json()).toMatchObject({
      issuer: PUBLIC,
      authorization_endpoint: `${PUBLIC}/oauth/authorize`,
      token_endpoint: `${PUBLIC}/oauth/token`,
      revocation_endpoint: `${PUBLIC}/oauth/revoke`,
      code_challenge_methods_supported: ['S256'],
      grant_types_supported: ['authorization_code', 'refresh_token', 'client_credentials'],
      token_endpoint_auth_methods_supported: ['none', 'client_secret_basic', 'client_secret_post'],
      scopes_supported: ['pages:read', 'pages:write'],
      authorization_response_iss_parameter_supported: true,
      client_id_metadata_document_supported: true,
    })
    expect(res.headers['access-control-allow-origin']).toBe('*')
  })

  it('is not served without PUBLIC_URL', async () => {
    const off = await harness({})
    const res = await off.app.inject({
      method: 'GET',
      url: '/.well-known/oauth-authorization-server',
    })
    expect(res.statusCode).toBe(404)
  })

  it('answers CORS preflights on the token endpoint', async () => {
    const res = await h.app.inject({ method: 'OPTIONS', url: '/oauth/token' })
    expect(res.statusCode).toBe(204)
    expect(res.headers['access-control-allow-origin']).toBe('*')
    expect(res.headers['access-control-allow-credentials']).toBeUndefined()
  })

  describe('authorize: errors shown, never redirected', () => {
    it.each([
      ['an unknown client', authorizeUrl({ client_id: 'nope' })],
      ['an unregistered redirect URI', authorizeUrl({ redirect_uri: 'https://evil.example/cb' })],
      ['a missing redirect URI', authorizeUrl({ redirect_uri: undefined })],
      ['a repeated parameter', authorizeUrl() + '&state=again'],
    ])('refuses %s with an error page', async (_label, url) => {
      const res = await h.app.inject({ method: 'GET', url, headers: { cookie: user } })
      expect(res.statusCode).toBe(400)
      expect(res.headers.location).toBeUndefined()
      expect(res.headers['x-frame-options']).toBe('DENY')
      expect(res.body).toContain('Authorization refused')
    })

    it('refuses machine clients at the authorization endpoint', async () => {
      await h.oauth.createClient(machineClient('m-1', { redirectUris: [REDIRECT] }))
      const res = await h.app.inject({
        method: 'GET',
        url: authorizeUrl({ client_id: 'm-1' }),
        headers: { cookie: user },
      })
      expect(res.statusCode).toBe(400)
      expect(res.body).toContain('client credentials only')
    })
  })

  describe('authorize: errors returned to the client', () => {
    it.each([
      ['plain PKCE', { code_challenge_method: 'plain' }, 'invalid_request'],
      [
        'no PKCE',
        { code_challenge: undefined, code_challenge_method: undefined },
        'invalid_request',
      ],
      ['a malformed challenge', { code_challenge: 'short' }, 'invalid_request'],
      ['another response type', { response_type: 'token' }, 'unsupported_response_type'],
      ['the token API as resource', { resource: API }, 'invalid_target'],
      ['an unknown resource', { resource: 'https://other.example/mcp' }, 'invalid_target'],
      ['an unknown scope', { scope: 'pages:admin' }, 'invalid_scope'],
    ])('rejects %s', async (_label, params, error) => {
      const res = await h.app.inject({
        method: 'GET',
        url: authorizeUrl(params),
        headers: { cookie: user },
      })
      expect(res.statusCode).toBe(302)
      const back = location(res)
      expect(back.origin + back.pathname).toBe(REDIRECT)
      expect(back.searchParams.get('error')).toBe(error)
      expect(back.searchParams.get('state')).toBe('st-1')
      expect(back.searchParams.get('iss')).toBe(PUBLIC)
    })
  })

  it('sends a signed-out user to sign in and back', async () => {
    const url = authorizeUrl()
    const res = await h.app.inject({ method: 'GET', url })
    expect(res.statusCode).toBe(302)
    expect(res.headers.location).toBe(`/oidc/login?returnTo=${encodeURIComponent(url)}`)
  })

  it('accepts a loopback redirect on any port, other redirects only exactly', () => {
    expect(redirectAllowed([REDIRECT], 'http://localhost:5555/callback')).toBe(true)
    expect(redirectAllowed(['http://127.0.0.1/cb'], 'http://127.0.0.1:1/cb')).toBe(true)
    expect(redirectAllowed([REDIRECT], 'http://127.0.0.1:5555/callback')).toBe(false)
    expect(redirectAllowed([REDIRECT], 'http://localhost:5555/other')).toBe(false)
    expect(redirectAllowed(['https://app.example/cb'], 'https://app.example/cb')).toBe(true)
    expect(redirectAllowed(['https://app.example/cb'], 'https://app.example:8443/cb')).toBe(false)
    expect(redirectAllowed(['https://app.example/cb'], 'https://app.example/cb#x')).toBe(false)
    expect(redirectAllowed(['https://app.example/cb'], 'not a url')).toBe(false)
  })

  it('shows consent, then issues a code bound to the request', async () => {
    const consent = await h.app.inject({
      method: 'GET',
      url: authorizeUrl({ redirect_uri: 'http://localhost:7777/callback' }),
      headers: { cookie: user },
    })
    expect(consent.statusCode).toBe(200)
    expect(consent.headers['cache-control']).toBe('no-store')
    expect(consent.headers['content-security-policy']).toContain("frame-ancestors 'none'")
    // A browser posting the consent form under `no-referrer` sends `Origin: null`.
    expect(consent.headers['referrer-policy']).toBe('same-origin')
    expect(consent.body).toContain('Connect App app-1?')
    expect(consent.body).toContain('<code>localhost:7777</code>')
    expect(consent.body).toContain('only returns to programs on your own computer')
    expect(consent.body).toContain('Create, edit, move and delete pages')

    const approved = await h.app.inject({
      method: 'POST',
      url: '/oauth/authorize',
      headers: { cookie: user, origin: ORIGIN, ...FORM },
      payload: form({ request: sealedRequest(consent.body), decision: 'approve' }),
    })
    expect(approved.statusCode).toBe(302)
    const back = location(approved)
    expect(back.origin + back.pathname).toBe('http://localhost:7777/callback')
    expect(back.searchParams.get('code')).toMatch(/^wn_ac_/)
    expect(back.searchParams.get('state')).toBe('st-1')
    expect(back.searchParams.get('iss')).toBe(PUBLIC)

    const tokens = await exchange(back.searchParams.get('code')!, {
      redirect_uri: 'http://localhost:7777/callback',
    })
    expect(tokens.statusCode).toBe(200)
    expect(tokens.headers['cache-control']).toBe('no-store')
    expect(tokens.json()).toMatchObject({
      token_type: 'Bearer',
      expires_in: 3600,
      scope: 'pages:read pages:write',
      access_token: expect.stringMatching(/^wn_at_/),
      refresh_token: expect.stringMatching(/^wn_rt_/),
    })
    const stored = await h.oauth.findToken(hashCredential(tokens.json().access_token))
    expect(stored).toMatchObject({ userSub: 'user-1', resource: MCP, clientId: 'app-1' })
  })

  it('tells a viewer that writes will be refused', async () => {
    const res = await h.app.inject({
      method: 'GET',
      url: authorizeUrl(),
      headers: { cookie: cookieFor(h.config, 'viewer-1') },
    })
    expect(res.body).toContain('write requests will be refused')
  })

  it('remembers consent per user and client; wider scopes ask again', async () => {
    await approve({ scope: 'pages:read' })
    const again = await h.app.inject({
      method: 'GET',
      url: authorizeUrl({ scope: 'pages:read' }),
      headers: { cookie: user },
    })
    expect(again.statusCode).toBe(302)
    expect(location(again).searchParams.get('code')).toMatch(/^wn_ac_/)

    const wider = await h.app.inject({
      method: 'GET',
      url: authorizeUrl(),
      headers: { cookie: user },
    })
    expect(wider.statusCode).toBe(200)
    expect(wider.body).toContain('name="request"')

    const otherUser = await h.app.inject({
      method: 'GET',
      url: authorizeUrl({ scope: 'pages:read' }),
      headers: { cookie: cookieFor(h.config, 'user-2') },
    })
    expect(otherUser.statusCode).toBe(200)
  })

  it('a denial returns access_denied', async () => {
    const consent = await h.app.inject({
      method: 'GET',
      url: authorizeUrl(),
      headers: { cookie: user },
    })
    const res = await h.app.inject({
      method: 'POST',
      url: '/oauth/authorize',
      headers: { cookie: user, origin: ORIGIN, ...FORM },
      payload: form({ request: sealedRequest(consent.body), decision: 'deny' }),
    })
    const back = location(res)
    expect(back.searchParams.get('error')).toBe('access_denied')
    expect(back.searchParams.get('iss')).toBe(PUBLIC)
    expect(await h.oauth.getGrant('app-1', 'user-1')).toBeNull()
  })

  it('the consent form only works same-origin, for its own user, before it expires', async () => {
    const consent = await h.app.inject({
      method: 'GET',
      url: authorizeUrl(),
      headers: { cookie: user },
    })
    const request = sealedRequest(consent.body)
    const post = (headers: Record<string, string>) =>
      h.app.inject({
        method: 'POST',
        url: '/oauth/authorize',
        headers: { ...FORM, ...headers },
        payload: form({ request, decision: 'approve' }),
      })

    expect((await post({ cookie: user })).statusCode).toBe(403)
    expect((await post({ cookie: user, origin: 'https://evil.example' })).statusCode).toBe(403)
    const foreign = await post({ cookie: cookieFor(h.config, 'user-2'), origin: ORIGIN })
    expect(foreign.statusCode).toBe(400)
    expect(foreign.headers.location).toBeUndefined()

    h.clock.now += 11 * 60_000
    expect((await post({ cookie: user, origin: ORIGIN })).statusCode).toBe(400)
  })

  it('an approval posted after the app was blocked is refused, not redirected', async () => {
    const consent = await h.app.inject({
      method: 'GET',
      url: authorizeUrl(),
      headers: { cookie: user },
    })
    await h.oauth.setBlocked('app-1', true)
    const res = await h.app.inject({
      method: 'POST',
      url: '/oauth/authorize',
      headers: { cookie: user, origin: ORIGIN, ...FORM },
      payload: form({ request: sealedRequest(consent.body), decision: 'approve' }),
    })
    expect(res.statusCode).toBe(400)
    expect(res.headers.location).toBeUndefined()
    expect(res.body).toContain('no longer allowed to connect')
  })

  describe('authorization_code grant', () => {
    it('a code works once; a replay revokes what it issued', async () => {
      const { code, access_token, refresh_token } = await tokensViaCode()
      const replay = await exchange(code)
      expect(replay.statusCode).toBe(400)
      expect(replay.json().error).toBe('invalid_grant')
      expect(await h.oauth.findToken(hashCredential(access_token))).toBeNull()
      expect(await h.oauth.findToken(hashCredential(refresh_token))).toBeNull()
    })

    it.each([
      ['a wrong verifier', { code_verifier: 'w'.repeat(64) }],
      ['another redirect URI', { redirect_uri: 'http://localhost/other' }],
    ])('refuses %s', async (_label, over) => {
      const code = location(await approve()).searchParams.get('code')!
      const res = await exchange(code, over)
      expect(res.json().error).toBe('invalid_grant')
    })

    it('refuses an expired code, an unknown code and a foreign resource', async () => {
      const code = location(await approve()).searchParams.get('code')!
      h.clock.now += 61_000
      expect((await exchange(code)).json().error).toBe('invalid_grant')
      expect((await exchange('wn_ac_nope')).json().error).toBe('invalid_grant')

      const fresh = location(await approve()).searchParams.get('code')!
      expect((await exchange(fresh, { resource: API })).json().error).toBe('invalid_target')
    })

    it('requires code, redirect_uri and code_verifier', async () => {
      const res = await h.app.inject({
        method: 'POST',
        url: '/oauth/token',
        headers: FORM,
        payload: form({ grant_type: 'authorization_code', client_id: 'app-1' }),
      })
      expect(res.json().error).toBe('invalid_request')
    })

    it('fails once the consent is revoked', async () => {
      const code = location(await approve()).searchParams.get('code')!
      const grant = await h.oauth.getGrant('app-1', 'user-1')
      await h.oauth.deleteGrant(grant!.id)
      expect((await exchange(code)).json().error).toBe('invalid_grant')
    })
  })

  describe('refresh_token grant', () => {
    async function refresh(token: string, over: Record<string, string> = {}) {
      return h.app.inject({
        method: 'POST',
        url: '/oauth/token',
        headers: FORM,
        payload: form({
          grant_type: 'refresh_token',
          client_id: 'app-1',
          refresh_token: token,
          ...over,
        }),
      })
    }

    it('rotates; a replayed refresh token revokes the grant', async () => {
      const first = await tokensViaCode()
      const second = await refresh(first.refresh_token)
      expect(second.statusCode).toBe(200)
      const next = second.json() as { access_token: string; refresh_token: string }
      expect(next.refresh_token).not.toBe(first.refresh_token)

      const replay = await refresh(first.refresh_token)
      expect(replay.json().error).toBe('invalid_grant')
      expect(await h.oauth.getGrant('app-1', 'user-1')).toBeNull()
      expect((await refresh(next.refresh_token)).json().error).toBe('invalid_grant')
      expect(await h.oauth.findToken(hashCredential(next.access_token))).toBeNull()
    })

    it('may narrow scopes, never widen them', async () => {
      const first = await tokensViaCode({ scope: 'pages:read' })
      expect((await refresh(first.refresh_token, { scope: 'pages:write' })).json().error).toBe(
        'invalid_scope',
      )
      const second = await tokensViaCode()
      const narrowed = await refresh(second.refresh_token, { scope: 'pages:read' })
      expect(narrowed.json().scope).toBe('pages:read')
    })

    it('refuses another client’s and expired refresh tokens', async () => {
      await h.oauth.createClient(appClient('app-2', { redirectUris: [REDIRECT] }))
      const first = await tokensViaCode()
      expect((await refresh(first.refresh_token, { client_id: 'app-2' })).json().error).toBe(
        'invalid_grant',
      )
      const second = await tokensViaCode()
      h.clock.now += 31 * 24 * 3_600_000
      expect((await refresh(second.refresh_token)).json().error).toBe('invalid_grant')
    })

    it('refuses a resource other than the MCP endpoint', async () => {
      const first = await tokensViaCode()
      expect((await refresh(first.refresh_token, { resource: API })).json().error).toBe(
        'invalid_target',
      )
    })
  })

  describe('client_credentials grant', () => {
    const secret = newCredential('wn_cs_')
    beforeEach(async () => {
      await h.oauth.createClient(machineClient('m-1', { secretHash: hashCredential(secret) }))
      await h.oauth.createClient(
        machineClient('m-viewer', {
          role: 'viewer',
          surface: 'mcp',
          secretHash: hashCredential(secret),
        }),
      )
    })

    const basic = (id: string, s: string) =>
      'Basic ' +
      Buffer.from(`${encodeURIComponent(id)}:${encodeURIComponent(s)}`).toString('base64')

    async function cc(body: Record<string, string>, authorization?: string) {
      return h.app.inject({
        method: 'POST',
        url: '/oauth/token',
        headers: { ...FORM, ...(authorization ? { authorization } : {}) },
        payload: form({ grant_type: 'client_credentials', ...body }),
      })
    }

    it('issues an access token (no refresh) via Basic or form secrets', async () => {
      const viaBasic = await cc({}, basic('m-1', secret))
      expect(viaBasic.statusCode).toBe(200)
      expect(viaBasic.json()).toMatchObject({
        scope: 'pages:read pages:write',
        token_type: 'Bearer',
      })
      expect(viaBasic.json().refresh_token).toBeUndefined()
      const stored = await h.oauth.findToken(hashCredential(viaBasic.json().access_token))
      expect(stored).toMatchObject({ resource: API, userSub: null, grantId: null })

      const viaPost = await cc({ client_id: 'm-1', client_secret: secret })
      expect(viaPost.statusCode).toBe(200)
      expect((await h.oauth.getClient('m-1'))?.lastUsedAt).toEqual(expect.any(Number))
    })

    it('refuses a wrong secret with 401 (and a Basic challenge when Basic was used)', async () => {
      const res = await cc({}, basic('m-1', 'wrong'))
      expect(res.statusCode).toBe(401)
      expect(res.json().error).toBe('invalid_client')
      expect(res.headers['www-authenticate']).toContain('Basic')
      expect((await cc({ client_id: 'm-1', client_secret: 'wrong' })).statusCode).toBe(401)
      expect((await cc({ client_id: 'm-1' })).statusCode).toBe(401)
      expect((await cc({ client_id: 'ghost', client_secret: secret })).statusCode).toBe(401)
    })

    it('refuses mixed or conflicting client authentication', async () => {
      const both = await cc({ client_secret: secret }, basic('m-1', secret))
      expect(both.json().error).toBe('invalid_request')
      const mismatch = await cc({ client_id: 'other' }, basic('m-1', secret))
      expect(mismatch.json().error).toBe('invalid_request')
    })

    it('answers a malformed %-escape in Basic credentials with invalid_request', async () => {
      const res = await cc({}, `Basic ${Buffer.from('%zz:secret').toString('base64')}`)
      expect(res.statusCode).toBe(400)
      expect(res.json().error).toBe('invalid_request')
    })

    it('pins the token to the client’s surface and its role’s scopes', async () => {
      expect((await cc({ resource: MCP }, basic('m-1', secret))).json().error).toBe(
        'invalid_target',
      )
      const mcp = await cc({}, basic('m-viewer', secret))
      expect(mcp.json().scope).toBe('pages:read')
      expect(await h.oauth.findToken(hashCredential(mcp.json().access_token))).toMatchObject({
        resource: MCP,
      })
      // Asking for more than the role allows grants the allowed part (RFC 6749 §3.3)…
      const partial = await cc({ scope: 'pages:read pages:write' }, basic('m-viewer', secret))
      expect(partial.json().scope).toBe('pages:read')
      // …and nothing grantable is an error.
      expect((await cc({ scope: 'pages:write' }, basic('m-viewer', secret))).json().error).toBe(
        'invalid_scope',
      )
      expect((await cc({ scope: 'pages:admin' }, basic('m-viewer', secret))).json().error).toBe(
        'invalid_scope',
      )
    })

    it('a public client cannot use it', async () => {
      expect((await cc({ client_id: 'app-1' })).json().error).toBe('unauthorized_client')
    })

    it('a public client presenting a secret fails client authentication', async () => {
      const res = await cc({ client_id: 'app-1', client_secret: 'anything' })
      expect(res.statusCode).toBe(401)
      expect(res.json().error).toBe('invalid_client')
    })

    it('a rotated secret stops working at once', async () => {
      const before = await cc({}, basic('m-1', secret))
      await h.oauth.rotateSecret('m-1', hashCredential('wn_cs_new'))
      expect((await cc({}, basic('m-1', secret))).statusCode).toBe(401)
      expect(await h.oauth.findToken(hashCredential(before.json().access_token))).toBeNull()
      expect((await cc({}, basic('m-1', 'wn_cs_new'))).statusCode).toBe(200)
    })
  })

  it('refuses repeated form parameters and unknown grant types', async () => {
    const repeated = await h.app.inject({
      method: 'POST',
      url: '/oauth/token',
      headers: FORM,
      payload: 'grant_type=client_credentials&grant_type=refresh_token&client_id=app-1',
    })
    expect(repeated.json().error).toBe('invalid_request')
    const unknown = await h.app.inject({
      method: 'POST',
      url: '/oauth/token',
      headers: FORM,
      payload: form({ grant_type: 'password', client_id: 'app-1' }),
    })
    expect(unknown.json().error).toBe('unsupported_grant_type')
  })

  it('a machine client cannot redeem authorization codes', async () => {
    const secret = newCredential('wn_cs_')
    await h.oauth.createClient(machineClient('m-1', { secretHash: hashCredential(secret) }))
    const code = location(await approve()).searchParams.get('code')!
    const res = await exchange(code, { client_id: 'm-1', client_secret: secret })
    expect(res.json().error).toBe('unauthorized_client')
  })

  describe('revocation', () => {
    async function revoke(token: string, clientId = 'app-1') {
      return h.app.inject({
        method: 'POST',
        url: '/oauth/revoke',
        headers: FORM,
        payload: form({ token, client_id: clientId }),
      })
    }

    it('revokes an access token; a refresh token takes its grant’s tokens with it', async () => {
      const a = await tokensViaCode()
      expect((await revoke(a.access_token)).statusCode).toBe(200)
      expect(await h.oauth.findToken(hashCredential(a.access_token))).toBeNull()
      expect(await h.oauth.findToken(hashCredential(a.refresh_token))).not.toBeNull()

      const b = await tokensViaCode()
      await revoke(b.refresh_token)
      expect(await h.oauth.findToken(hashCredential(b.access_token))).toBeNull()
      expect(await h.oauth.getGrant('app-1', 'user-1')).not.toBeNull()
    })

    it('answers 200 for unknown or foreign tokens without touching them', async () => {
      await h.oauth.createClient(appClient('app-2', { redirectUris: [REDIRECT] }))
      const a = await tokensViaCode()
      expect((await revoke('wn_at_unknown')).statusCode).toBe(200)
      expect((await revoke(a.access_token, 'app-2')).statusCode).toBe(200)
      expect(await h.oauth.findToken(hashCredential(a.access_token))).not.toBeNull()
      const missing = await h.app.inject({
        method: 'POST',
        url: '/oauth/revoke',
        headers: FORM,
        payload: form({ client_id: 'app-1' }),
      })
      expect(missing.json().error).toBe('invalid_request')
    })
  })

  describe('CIMD clients', () => {
    beforeEach(() => {
      h.cimdResults.set(CIMD_ID, {
        ok: true,
        doc: {
          clientId: CIMD_ID,
          name: 'Example App',
          redirectUris: ['https://app.example/cb'],
          maxAgeMs: 10 * 60_000,
        },
      })
    })

    const cimdUrl = (over: Record<string, string> = {}) =>
      authorizeUrl({ client_id: CIMD_ID, redirect_uri: 'https://app.example/cb', ...over })

    it('fetches the document once per cache lifetime and names the app’s host', async () => {
      const first = await h.app.inject({ method: 'GET', url: cimdUrl(), headers: { cookie: user } })
      expect(first.statusCode).toBe(200)
      expect(first.body).toContain('Connect Example App?')
      expect(first.body).toContain('identified by <code>app.example</code>')
      expect(first.body).not.toContain('only returns to programs on your own computer')
      await h.app.inject({ method: 'GET', url: cimdUrl(), headers: { cookie: user } })
      expect(h.cimdCalls).toEqual([CIMD_ID])

      h.clock.now += 11 * 60_000
      await h.app.inject({ method: 'GET', url: cimdUrl(), headers: { cookie: user } })
      expect(h.cimdCalls).toEqual([CIMD_ID, CIMD_ID])
    })

    it('checks the document for a signed-out visitor but stores the app only once someone signs in', async () => {
      const anonymous = await h.app.inject({ method: 'GET', url: cimdUrl() })
      expect(anonymous.statusCode).toBe(302)
      expect(anonymous.headers.location).toMatch(/^\/oidc\/login\?returnTo=/)
      expect(await h.oauth.getClient(CIMD_ID)).toBeNull()

      await h.app.inject({ method: 'GET', url: cimdUrl(), headers: { cookie: user } })
      expect(await h.oauth.getClient(CIMD_ID)).toMatchObject({ kind: 'cimd', name: 'Example App' })
    })

    it('refuses a document the fetcher rejected, and a blocked client', async () => {
      h.cimdResults.set(CIMD_ID, { ok: false, error: 'client_id host is not a public address' })
      const refused = await h.app.inject({
        method: 'GET',
        url: cimdUrl(),
        headers: { cookie: user },
      })
      expect(refused.statusCode).toBe(400)
      expect(refused.body).toContain('not a public address')

      h.cimdResults.set(CIMD_ID, {
        ok: true,
        doc: {
          clientId: CIMD_ID,
          name: 'X',
          redirectUris: ['https://app.example/cb'],
          maxAgeMs: 300_000,
        },
      })
      await h.app.inject({ method: 'GET', url: cimdUrl(), headers: { cookie: user } })
      await h.oauth.setBlocked(CIMD_ID, true)
      const blocked = await h.app.inject({
        method: 'GET',
        url: cimdUrl(),
        headers: { cookie: user },
      })
      expect(blocked.statusCode).toBe(400)
      expect(blocked.body).toContain('blocked')
    })

    it('completes the flow as a public client', async () => {
      const consent = await h.app.inject({
        method: 'GET',
        url: cimdUrl(),
        headers: { cookie: user },
      })
      const approved = await h.app.inject({
        method: 'POST',
        url: '/oauth/authorize',
        headers: { cookie: user, origin: ORIGIN, ...FORM },
        payload: form({ request: sealedRequest(consent.body), decision: 'approve' }),
      })
      const code = location(approved).searchParams.get('code')!
      const res = await exchange(code, {
        client_id: CIMD_ID,
        redirect_uri: 'https://app.example/cb',
      })
      expect(res.statusCode).toBe(200)
    })
  })
})
