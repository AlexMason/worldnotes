// ─── End to end: OAuth discovery → token → MCP tool call, over real HTTP ────

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import {
  Client,
  ClientCredentialsProvider,
  StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client'
import { mcpClient, startLiveServer, type LiveServer } from './helpers/live-server'
import { appClient, machineClient } from './helpers/oauth-contract'
import { hashCredential, newCredential, pkceChallenge } from '../oauth/tokens'
import { seal } from '../auth/session'

describe('MCP end to end', () => {
  let s: LiveServer

  beforeAll(async () => {
    s = await startLiveServer()
    await s.pages.put('e2e/dragons', { title: 'Dragons', content: 'fire and scales' })
  })
  afterAll(async () => {
    await s.close()
  })

  it('a machine client discovers the server, gets a token and calls a tool', async () => {
    const secret = newCredential('wn_cs_')
    await s.oauth.createClient(
      machineClient('wnc_agent', {
        surface: 'mcp',
        role: 'viewer',
        secretHash: hashCredential(secret),
      }),
    )
    const client = new Client({ name: 'agent', version: '0' })
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${s.origin}/mcp`), {
        authProvider: new ClientCredentialsProvider({
          clientId: 'wnc_agent',
          clientSecret: secret,
          expectedIssuer: s.origin,
        }),
      }),
    )
    try {
      const res = await client.callTool({ name: 'search_pages', arguments: { query: 'dragonz' } })
      expect(res.isError).toBeFalsy()
      expect(res.structuredContent).toMatchObject({ results: [{ slug: 'e2e/dragons' }] })
    } finally {
      await client.close()
    }
    expect((await s.oauth.getClient('wnc_agent'))?.lastUsedAt).toEqual(expect.any(Number))
  })

  it('a user signs in, consents, and the app calls tools as that user', async () => {
    const redirect = 'http://127.0.0.1:9/callback'
    await s.oauth.createClient(appClient('app-e2e', { redirectUris: [redirect] }))
    const cookie =
      'wn_session=' +
      seal(
        { exp: Math.floor(Date.now() / 1000) + 600, sub: 'user-1', email: 'u@x.test', name: 'U' },
        s.config.sessionSecrets,
      )
    const verifier = newCredential('wn_ac_').slice(6) // 43 base64url chars
    const authorize = new URL(`${s.origin}/oauth/authorize`)
    for (const [k, v] of Object.entries({
      response_type: 'code',
      client_id: 'app-e2e',
      redirect_uri: redirect,
      code_challenge: pkceChallenge(verifier),
      code_challenge_method: 'S256',
      resource: `${s.origin}/mcp`,
      state: 'xyz',
    })) {
      authorize.searchParams.set(k, v)
    }

    const consent = await fetch(authorize, { headers: { cookie }, redirect: 'manual' })
    expect(consent.status).toBe(200)
    const request = /name="request" value="([^"]+)"/.exec(await consent.text())![1]!
    const approved = await fetch(`${s.origin}/oauth/authorize`, {
      method: 'POST',
      redirect: 'manual',
      headers: { cookie, origin: s.origin, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ request, decision: 'approve' }),
    })
    expect(approved.status).toBe(302)
    const back = new URL(approved.headers.get('location')!)
    expect(back.searchParams.get('iss')).toBe(s.origin)
    expect(back.searchParams.get('state')).toBe('xyz')

    const tokenRes = await fetch(`${s.origin}/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: 'app-e2e',
        code: back.searchParams.get('code')!,
        redirect_uri: redirect,
        code_verifier: verifier,
        resource: `${s.origin}/mcp`,
      }),
    })
    expect(tokenRes.status).toBe(200)
    const { access_token } = (await tokenRes.json()) as { access_token: string }

    const client = await mcpClient(s.origin, access_token)
    try {
      const created = await client.callTool({
        name: 'create_page',
        arguments: { slug: 'e2e/by-user', content: '# Mine' },
      })
      expect(created.structuredContent).toMatchObject({ slug: 'e2e/by-user', updatedBy: 'user-1' })
    } finally {
      await client.close()
    }
  })
})
