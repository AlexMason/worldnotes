// ─── OAuthRepository contract (memory + Postgres) ───────────────────────────

import { describe, it, expect, beforeEach } from 'vitest'
import type { NewClient, OAuthRepository, OAuthToken } from '../../oauth/repository'

const HOUR = 3_600_000

export function machineClient(id: string, over: Partial<NewClient> = {}): NewClient {
  return {
    id,
    kind: 'confidential',
    surface: 'api',
    name: `Machine ${id}`,
    role: 'editor',
    secretHash: 'a'.repeat(64),
    redirectUris: [],
    createdBy: 'admin-1',
    ...over,
  }
}

export function appClient(id: string, over: Partial<NewClient> = {}): NewClient {
  return {
    id,
    kind: 'public',
    surface: 'mcp',
    name: `App ${id}`,
    role: null,
    secretHash: null,
    redirectUris: ['http://localhost/callback'],
    createdBy: 'admin-1',
    ...over,
  }
}

function token(hash: string, over: Partial<OAuthToken> = {}): OAuthToken {
  return {
    tokenHash: hash,
    kind: 'access',
    clientId: 'c1',
    grantId: null,
    codeHash: null,
    userSub: null,
    scopes: ['pages:read'],
    resource: 'https://wiki.test/api/v1',
    expiresAt: Date.now() + HOUR,
    ...over,
  }
}

export function describeOAuthContract(
  name: string,
  repo: () => OAuthRepository,
  reset: () => Promise<void> = async () => undefined,
): void {
  describe(`${name}: OAuthRepository`, () => {
    beforeEach(reset)

    it('creates, reads and lists clients', async () => {
      const r = repo()
      const created = await r.createClient(machineClient('c1'))
      expect(created).toMatchObject({
        id: 'c1',
        kind: 'confidential',
        surface: 'api',
        role: 'editor',
        blockedAt: null,
        lastUsedAt: null,
        createdBy: 'admin-1',
      })
      await r.createClient(appClient('c2'))
      expect(await r.getClient('c2')).toMatchObject({
        kind: 'public',
        redirectUris: ['http://localhost/callback'],
      })
      expect(await r.getClient('nope')).toBeNull()
      expect((await r.listClients()).map((c) => c.id).sort()).toEqual(['c1', 'c2'])

      await r.touchClient('c1')
      expect((await r.getClient('c1'))?.lastUsedAt).toEqual(expect.any(Number))
    })

    it('refreshes CIMD metadata without unblocking or touching grants', async () => {
      const r = repo()
      const url = 'https://app.example/client.json'
      const first = await r.upsertCimdClient({
        id: url,
        name: 'App',
        redirectUris: ['https://app.example/cb'],
        metadataExpiresAt: Date.now() + HOUR,
      })
      expect(first).toMatchObject({ kind: 'cimd', surface: 'mcp', role: null, secretHash: null })
      await r.upsertGrant(url, 'user-1', ['pages:read'])
      await r.setBlocked(url, true)
      expect(await r.getGrant(url, 'user-1')).toBeNull()

      const again = await r.upsertCimdClient({
        id: url,
        name: 'App 2',
        redirectUris: ['https://app.example/cb2'],
        metadataExpiresAt: Date.now() + 2 * HOUR,
      })
      expect(again.name).toBe('App 2')
      expect(again.redirectUris).toEqual(['https://app.example/cb2'])
      expect(again.blockedAt).toEqual(expect.any(Number))

      expect(await r.setBlocked(url, false)).toBe(true)
      expect((await r.getClient(url))?.blockedAt).toBeNull()
      expect(await r.setBlocked('https://other.example/x', true)).toBe(false)
    })

    it('rotating a secret revokes the client’s tokens', async () => {
      const r = repo()
      await r.createClient(machineClient('c1'))
      await r.createTokens([token('t1')])
      expect(await r.rotateSecret('c1', 'b'.repeat(64))).toBe(true)
      expect(await r.findToken('t1')).toBeNull()
      expect(await r.getClient('c1')).toMatchObject({
        secretHash: 'b'.repeat(64),
        secretRotatedAt: expect.any(Number),
      })
      await r.createClient(appClient('c2'))
      expect(await r.rotateSecret('c2', 'c'.repeat(64))).toBe(false)
    })

    it('grants widen to the union of scopes and list with their client name', async () => {
      const r = repo()
      await r.createClient(appClient('c2'))
      const g = await r.upsertGrant('c2', 'user-1', ['pages:write'])
      const widened = await r.upsertGrant('c2', 'user-1', ['pages:read', 'pages:write'])
      expect(widened.id).toBe(g.id)
      expect(await r.getGrantById(g.id)).toMatchObject({ clientId: 'c2', userSub: 'user-1' })
      expect(await r.getGrantById(g.id + 1000)).toBeNull()
      expect(widened.scopes).toEqual(['pages:read', 'pages:write'])
      expect(await r.getGrant('c2', 'user-1')).toMatchObject({
        scopes: ['pages:read', 'pages:write'],
      })
      expect(await r.listGrants()).toEqual([
        expect.objectContaining({ id: g.id, userSub: 'user-1', clientName: 'App c2' }),
      ])
      await r.touchGrant(g.id)
      expect((await r.getGrant('c2', 'user-1'))?.lastUsedAt).toEqual(expect.any(Number))
    })

    it('codes redeem once; a replay reports reused', async () => {
      const r = repo()
      await r.createClient(appClient('c2'))
      const g = await r.upsertGrant('c2', 'user-1', ['pages:read'])
      const code = {
        codeHash: 'code-1',
        clientId: 'c2',
        grantId: g.id,
        redirectUri: 'http://localhost/callback',
        codeChallenge: 'chal',
        resource: 'https://wiki.test/mcp',
        scopes: ['pages:read'],
        expiresAt: Date.now() + 60_000,
      }
      await r.createCode(code)
      expect(await r.consumeCode('code-1')).toEqual({ status: 'ok', value: code })
      expect(await r.consumeCode('code-1')).toEqual({ status: 'reused', value: code })
      expect(await r.consumeCode('code-2')).toEqual({ status: 'missing' })
    })

    it('refresh tokens redeem once; consumed and access tokens are not redeemable', async () => {
      const r = repo()
      await r.createClient(appClient('c2'))
      const g = await r.upsertGrant('c2', 'user-1', ['pages:read'])
      const refresh = token('rt', {
        kind: 'refresh',
        clientId: 'c2',
        grantId: g.id,
        userSub: 'user-1',
      })
      await r.createTokens([token('at', { clientId: 'c2', grantId: g.id }), refresh])

      expect(await r.consumeRefreshToken('at')).toEqual({ status: 'missing' })
      expect(await r.consumeRefreshToken('rt')).toMatchObject({
        status: 'ok',
        value: { tokenHash: 'rt' },
      })
      expect(await r.findToken('rt')).toBeNull()
      expect(await r.consumeRefreshToken('rt')).toMatchObject({ status: 'reused' })
      expect(await r.findToken('at')).toMatchObject({ grantId: g.id, kind: 'access' })
    })

    it('revokes by token, grant, code; deleting a grant or client cascades', async () => {
      const r = repo()
      await r.createClient(appClient('c2'))
      const g = await r.upsertGrant('c2', 'user-1', ['pages:read'])
      await r.createTokens([
        token('a1', { clientId: 'c2', grantId: g.id, codeHash: 'k1' }),
        token('a2', { clientId: 'c2', grantId: g.id }),
        token('a3', { clientId: 'c2', grantId: g.id }),
      ])
      expect(await r.deleteToken('a3')).toBe(true)
      expect(await r.deleteToken('a3')).toBe(false)
      await r.deleteCodeTokens('k1')
      expect(await r.findToken('a1')).toBeNull()
      expect(await r.findToken('a2')).not.toBeNull()
      await r.deleteGrantTokens(g.id)
      expect(await r.findToken('a2')).toBeNull()
      expect(await r.getGrant('c2', 'user-1')).not.toBeNull()

      await r.createTokens([token('a4', { clientId: 'c2', grantId: g.id })])
      expect(await r.deleteGrant(g.id)).toBe(true)
      expect(await r.findToken('a4')).toBeNull()
      expect(await r.deleteGrant(g.id)).toBe(false)

      await r.upsertGrant('c2', 'user-2', ['pages:read'])
      await r.createTokens([token('a5', { clientId: 'c2' })])
      expect(await r.deleteClient('c2')).toBe(true)
      expect(await r.findToken('a5')).toBeNull()
      expect(await r.listGrants()).toEqual([])
      expect(await r.deleteClient('c2')).toBe(false)
    })

    it('purges expired codes and tokens only', async () => {
      const r = repo()
      await r.createClient(machineClient('c1'))
      const now = Date.now()
      await r.createTokens([
        token('old', { expiresAt: now - 2 * HOUR }),
        token('live', { expiresAt: now + HOUR }),
      ])
      await r.purgeExpired(now - HOUR)
      expect(await r.findToken('old')).toBeNull()
      expect(await r.findToken('live')).not.toBeNull()
    })
  })
}
