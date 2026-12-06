// ─── Credential material ─────────────────────────────────────────────────────
// Every secret the authorization server hands out is 256 bits of CSPRNG
// output, prefixed by its kind (secret scanners and humans can tell them
// apart), and stored only as a SHA-256 hash: a leaked table replays nothing.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

export type CredentialPrefix =
  /** Client secret. */
  | 'wn_cs_'
  /** Access token. */
  | 'wn_at_'
  /** Refresh token. */
  | 'wn_rt_'
  /** Authorization code. */
  | 'wn_ac_'

export function newCredential(prefix: CredentialPrefix): string {
  return prefix + randomBytes(32).toString('base64url')
}

/** Ids of admin-registered clients: not secret, merely unguessable. */
export function newClientId(): string {
  return 'wnc_' + randomBytes(16).toString('base64url')
}

/** The stored form of a secret, code or token. */
export function hashCredential(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

/** Constant-time comparison of a presented secret with a stored hash. */
export function matchesHash(presented: string, storedHash: string): boolean {
  const a = Buffer.from(hashCredential(presented), 'hex')
  const b = Buffer.from(storedHash, 'hex')
  return a.length === b.length && timingSafeEqual(a, b)
}

/** PKCE S256: BASE64URL(SHA256(ASCII(code_verifier))). */
export function pkceChallenge(verifier: string): string {
  return createHash('sha256').update(verifier, 'ascii').digest('base64url')
}
