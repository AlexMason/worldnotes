// ─── Bearer verification: who a token acts as, and when it stops working ────

import { describe, it, expect, beforeEach } from 'vitest'
import { createMemoryOAuthRepository } from '../db/oauth-memory'
import { createMemoryUsersRepository } from '../db/users-memory'
import { verifyBearer, type BearerDeps, type BearerResult } from '../oauth/bearer'
import { oauthEndpoints } from '../oauth/config'
import type { OAuthRepository } from '../oauth/repository'
import { grantToken } from './helpers/oauth-tokens'

const PUBLIC = 'https://wiki.example'

describe('verifyBearer', () => {
  let deps: BearerDeps
  let oauth: OAuthRepository

  beforeEach(async () => {
    oauth = createMemoryOAuthRepository()
    const users = createMemoryUsersRepository({ defaultRole: 'editor' })
    await users.ensure('admin-0') // the first account becomes admin
    await users.ensure('user-1')
    deps = { endpoints: oauthEndpoints(PUBLIC), oauth, users, authDisabled: false, now: Date.now }
  })

  const verify = (token: string, d: BearerDeps = deps) => verifyBearer(d, `Bearer ${token}`, 'mcp')

  /** A failure's challenge, to assert on its error description. */
  function refused(result: BearerResult): string {
    if (result.ok) throw new Error(`expected a refusal, got ${JSON.stringify(result.actor)}`)
    expect(result.error).toBe('invalid_token')
    return result.challenge
  }

  /** `deps` with the token's client as `patch` makes it (a change after issuance). */
  function withClient(patch: { blockedAt?: number; role?: null }): BearerDeps {
    const store: OAuthRepository = {
      ...oauth,
      getClient: async (id) => {
        const client = await oauth.getClient(id)
        return client && { ...client, ...patch }
      },
    }
    return { ...deps, oauth: store }
  }

  it('acts as the delegating user with their current role', async () => {
    const token = await grantToken(oauth, PUBLIC, { surface: 'mcp', userSub: 'user-1' })
    expect(await verify(token)).toMatchObject({
      ok: true,
      actor: { by: 'user-1', role: 'editor', scopes: ['pages:read', 'pages:write'] },
    })
    await deps.users.setRoleGuarded('user-1', 'viewer', 'admin-0')
    expect(await verify(token)).toMatchObject({ ok: true, actor: { role: 'viewer' } })
  })

  it('refuses a user-delegated token whose user no longer exists', async () => {
    const token = await grantToken(oauth, PUBLIC, { surface: 'mcp', userSub: 'gone' })
    expect(refused(await verify(token))).toContain('user no longer exists')
  })

  it('acts as the dev admin while sign-in is disabled', async () => {
    const token = await grantToken(oauth, PUBLIC, { surface: 'mcp', userSub: 'dev' })
    expect(await verify(token, { ...deps, authDisabled: true })).toMatchObject({
      ok: true,
      actor: { by: 'dev', role: 'admin' },
    })
  })

  it('acts as a machine client with the client’s role', async () => {
    const token = await grantToken(oauth, PUBLIC, {
      surface: 'mcp',
      role: 'viewer',
      clientId: 'wnc_bot',
    })
    expect(await verify(token)).toMatchObject({
      ok: true,
      actor: { by: 'client:wnc_bot', role: 'viewer' },
    })
    expect(refused(await verify(token, withClient({ role: null })))).toContain('client has no role')
  })

  it('refuses a token whose client was blocked after it was issued', async () => {
    const token = await grantToken(oauth, PUBLIC, { surface: 'mcp', userSub: 'user-1' })
    expect(refused(await verify(token, withClient({ blockedAt: 1 })))).toContain(
      'client is no longer allowed',
    )
  })
})
