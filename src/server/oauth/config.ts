// ─── OAuth constants derived from PUBLIC_URL ────────────────────────────────
// One issuer (the app origin) and two protected resources: the token API and
// the MCP server. Every OAuth client is pinned to one of them (its surface).

import type { ClientRole, Surface } from './repository'
import type { Role } from '../../shared/roles'

export const SCOPE_READ = 'pages:read'
export const SCOPE_WRITE = 'pages:write'
export type Scope = typeof SCOPE_READ | typeof SCOPE_WRITE
export const SUPPORTED_SCOPES: readonly Scope[] = [SCOPE_READ, SCOPE_WRITE]

export const ACCESS_TOKEN_TTL_MS = 3_600_000
/** Sliding: every refresh issues a new refresh token valid this long. */
export const REFRESH_TOKEN_TTL_MS = 30 * 24 * 3_600_000
export const AUTHORIZATION_CODE_TTL_MS = 60_000
/** Expired rows are purged this long after they expire. */
export const PURGE_GRACE_MS = 24 * 3_600_000

/** Resource path of each surface (the canonical resource URI is PUBLIC_URL + path). */
export const SURFACE_PATHS: Record<Surface, string> = { api: '/api/v1', mcp: '/mcp' }

export interface OAuthEndpoints {
  issuer: string
  resources: Record<Surface, string>
  authorizationEndpoint: string
  tokenEndpoint: string
  revocationEndpoint: string
}

export function oauthEndpoints(publicUrl: string): OAuthEndpoints {
  return {
    issuer: publicUrl,
    resources: { api: publicUrl + SURFACE_PATHS.api, mcp: publicUrl + SURFACE_PATHS.mcp },
    authorizationEndpoint: `${publicUrl}/oauth/authorize`,
    tokenEndpoint: `${publicUrl}/oauth/token`,
    revocationEndpoint: `${publicUrl}/oauth/revoke`,
  }
}

/** The surface a `resource` parameter names, or null (RFC 8707: invalid_target). */
export function surfaceOfResource(endpoints: OAuthEndpoints, raw: string): Surface | null {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (url.search || url.hash) return null
  // Canonical form: lowercase scheme/host (URL does that), no trailing slash.
  const canonical = url.origin + url.pathname.replace(/\/$/, '')
  for (const surface of ['api', 'mcp'] as const) {
    if (canonical === endpoints.resources[surface]) return surface
  }
  return null
}

/**
 * Parse a non-empty RFC 6749 `scope` (space-delimited); null when a scope is
 * unsupported. Callers treat an absent or blank parameter as their default.
 */
export function parseScopes(raw: string): Scope[] | null {
  const scopes = new Set<Scope>()
  for (const s of raw.trim().split(/ +/)) {
    if (!SUPPORTED_SCOPES.includes(s as Scope)) return null
    scopes.add(s as Scope)
  }
  return [...scopes].sort()
}

/** Scopes a role can make use of: writes need an editorial role. */
export function roleScopes(role: Role | ClientRole): Scope[] {
  return role === 'viewer' ? [SCOPE_READ] : [SCOPE_READ, SCOPE_WRITE]
}

/** `pages:write` implies `pages:read`. */
export function grantsScope(scopes: readonly string[], needed: Scope): boolean {
  return scopes.includes(needed) || (needed === SCOPE_READ && scopes.includes(SCOPE_WRITE))
}
