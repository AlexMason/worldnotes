// ─── Bearer tokens on the protected resources (/api/v1, /mcp) ───────────────
// Opaque tokens are looked up by hash. A token is honored only for the one
// resource it was issued for (RFC 8707 audience), while its client is not
// blocked, and with the CURRENT role of its user (a demotion takes effect on
// the next request). Session cookies play no part here.

import type { FastifyReply } from 'fastify'
import type { UsersRepository } from '../db/users-repository'
import type { Actor } from '../pages/operations'
import type { OAuthRepository, OAuthToken, Surface } from './repository'
import { SUPPORTED_SCOPES, SURFACE_PATHS, type OAuthEndpoints, type Scope } from './config'
import { hashCredential } from './tokens'

export interface BearerDeps {
  endpoints: OAuthEndpoints
  oauth: OAuthRepository
  users: UsersRepository
  /** Dev mode: user-delegated tokens act as the dev admin. */
  authDisabled: boolean
  now: () => number
}

export interface BearerFailure {
  ok: false
  challenge: string
  error: 'invalid_request' | 'invalid_token' | null
}

export type BearerResult = { ok: true; actor: Actor; token: OAuthToken } | BearerFailure

/** Answer a failed bearer check: 400 for a malformed header, else 401; always the challenge. */
export function sendBearerFailure(reply: FastifyReply, failure: BearerFailure): FastifyReply {
  return reply
    .code(failure.error === 'invalid_request' ? 400 : 401)
    .header('www-authenticate', failure.challenge)
    .header('cache-control', 'no-store')
    .send({ error: failure.error ?? 'unauthorized' })
}

/** RFC 9728 metadata URL of a surface (path-aware form). */
export function resourceMetadataUrl(endpoints: OAuthEndpoints, surface: Surface): string {
  return `${endpoints.issuer}/.well-known/oauth-protected-resource${SURFACE_PATHS[surface]}`
}

export function protectedResourceMetadata(endpoints: OAuthEndpoints, surface: Surface) {
  return {
    resource: endpoints.resources[surface],
    authorization_servers: [endpoints.issuer],
    scopes_supported: SUPPORTED_SCOPES,
    bearer_methods_supported: ['header'],
    resource_name: surface === 'mcp' ? 'WorldNotes MCP server' : 'WorldNotes page API',
  }
}

const quote = (v: string) => `"${v.replace(/["\\]/g, '')}"`

/** `WWW-Authenticate` for a 401 (missing/invalid token) or 403 (insufficient scope). */
export function bearerChallenge(
  endpoints: OAuthEndpoints,
  surface: Surface,
  opts: { error?: string; description?: string; scope?: readonly string[] } = {},
): string {
  const parts = [
    ...(opts.error ? [`error=${quote(opts.error)}`] : []),
    ...(opts.description ? [`error_description=${quote(opts.description)}`] : []),
    `scope=${quote((opts.scope ?? SUPPORTED_SCOPES).join(' '))}`,
    `resource_metadata=${quote(resourceMetadataUrl(endpoints, surface))}`,
  ]
  return `Bearer ${parts.join(', ')}`
}

/** 403 challenge naming the scope an operation needs (`write` implies read). */
export function insufficientScope(
  endpoints: OAuthEndpoints,
  surface: Surface,
  needed: Scope,
): string {
  return bearerChallenge(endpoints, surface, {
    error: 'insufficient_scope',
    description: `this operation needs ${needed}`,
    scope: [needed],
  })
}

export async function verifyBearer(
  deps: BearerDeps,
  authorization: string | undefined,
  surface: Surface,
): Promise<BearerResult> {
  const invalid = (description: string): BearerResult => ({
    ok: false,
    error: 'invalid_token',
    challenge: bearerChallenge(deps.endpoints, surface, { error: 'invalid_token', description }),
  })
  if (authorization === undefined) {
    return { ok: false, error: null, challenge: bearerChallenge(deps.endpoints, surface) }
  }
  const m = /^Bearer +([A-Za-z0-9._~+/=-]+) *$/i.exec(authorization)
  if (!m) {
    return {
      ok: false,
      error: 'invalid_request',
      challenge: bearerChallenge(deps.endpoints, surface, {
        error: 'invalid_request',
        description: 'use Authorization: Bearer <token>',
      }),
    }
  }

  const token = await deps.oauth.findToken(hashCredential(m[1]!))
  if (!token || token.kind !== 'access') return invalid('unknown or revoked token')
  if (token.expiresAt <= deps.now()) return invalid('token expired')
  if (token.resource !== deps.endpoints.resources[surface]) {
    return invalid(`token was issued for ${token.resource}`)
  }
  const client = await deps.oauth.getClient(token.clientId)
  if (!client || client.blockedAt !== null) return invalid('client is no longer allowed')

  let actor: Actor
  if (token.userSub !== null) {
    if (deps.authDisabled) {
      actor = { by: token.userSub, role: 'admin', scopes: token.scopes }
    } else {
      const user = await deps.users.get(token.userSub)
      if (!user) return invalid('user no longer exists')
      actor = { by: user.sub, role: user.role, scopes: token.scopes }
    }
  } else {
    if (client.role === null) return invalid('client has no role')
    actor = { by: `client:${client.id}`, role: client.role, scopes: token.scopes }
  }
  return { ok: true, actor, token }
}
