// ─── Issue access tokens straight into an OAuth store (route tests) ─────────

import type { ClientRole, OAuthRepository, Surface } from '../../oauth/repository'
import { hashCredential, newCredential } from '../../oauth/tokens'

export interface TokenOptions {
  clientId?: string
  surface: Surface
  /** Machine client role; omit for a user-delegated (public client) token. */
  role?: ClientRole
  userSub?: string
  scopes?: string[]
  resource?: string
  expiresAt?: number
}

/** A raw bearer token for a (created-on-demand) client; returns the token. */
export async function grantToken(
  oauth: OAuthRepository,
  publicUrl: string,
  opts: TokenOptions,
): Promise<string> {
  const machine = opts.userSub === undefined
  const clientId = opts.clientId ?? (machine ? `m-${opts.surface}` : `app-${opts.surface}`)
  if (!(await oauth.getClient(clientId))) {
    await oauth.createClient({
      id: clientId,
      kind: machine ? 'confidential' : 'public',
      surface: machine ? opts.surface : 'mcp',
      name: clientId,
      role: machine ? (opts.role ?? 'editor') : null,
      secretHash: machine ? hashCredential('secret') : null,
      redirectUris: machine ? [] : ['http://localhost/callback'],
      createdBy: 'admin',
    })
  }
  const grant = machine
    ? null
    : await oauth.upsertGrant(clientId, opts.userSub!, ['pages:read', 'pages:write'])
  const token = newCredential('wn_at_')
  await oauth.createTokens([
    {
      tokenHash: hashCredential(token),
      kind: 'access',
      clientId,
      grantId: grant?.id ?? null,
      codeHash: null,
      userSub: opts.userSub ?? null,
      scopes: opts.scopes ?? ['pages:read', 'pages:write'],
      resource: opts.resource ?? `${publicUrl}${opts.surface === 'api' ? '/api/v1' : '/mcp'}`,
      expiresAt: opts.expiresAt ?? Date.now() + 3_600_000,
    },
  ])
  return token
}
