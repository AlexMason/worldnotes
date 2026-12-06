// ─── OAuth repository contract ───────────────────────────────────────────────
// Storage for the built-in authorization server. Secrets, codes and tokens
// arrive here already hashed (oauth/tokens.ts); nothing in the store can be
// replayed as a credential. Timestamps are epoch ms; expiry is judged by the
// caller's clock (injectable in tests), except `purgeExpired`'s cutoff.

export type ClientKind = 'confidential' | 'public' | 'cimd'
export type Surface = 'api' | 'mcp'
export type ClientRole = 'viewer' | 'editor'

export interface OAuthClient {
  /** `wnc_…` (admin-registered) or the CIMD document URL. */
  id: string
  kind: ClientKind
  surface: Surface
  name: string
  /** Confidential (client-credentials) clients only. */
  role: ClientRole | null
  /** Confidential clients only. */
  secretHash: string | null
  redirectUris: string[]
  /** CIMD: when the cached metadata document must be fetched again. */
  metadataExpiresAt: number | null
  blockedAt: number | null
  createdAt: number
  createdBy: string | null
  secretRotatedAt: number | null
  lastUsedAt: number | null
}

export interface NewClient {
  id: string
  kind: ClientKind
  surface: Surface
  name: string
  role: ClientRole | null
  secretHash: string | null
  redirectUris: string[]
  createdBy: string | null
}

/** Remembered consent of one user for one client (also the refresh family). */
export interface OAuthGrant {
  id: number
  clientId: string
  userSub: string
  scopes: string[]
  createdAt: number
  lastUsedAt: number | null
}

export interface OAuthCode {
  codeHash: string
  clientId: string
  grantId: number
  redirectUri: string
  codeChallenge: string
  resource: string
  scopes: string[]
  expiresAt: number
}

export interface OAuthToken {
  tokenHash: string
  kind: 'access' | 'refresh'
  clientId: string
  /** Null for client-credentials tokens. */
  grantId: number | null
  /** The authorization code this token chain started from. */
  codeHash: string | null
  userSub: string | null
  scopes: string[]
  resource: string
  expiresAt: number
}

/** A one-shot credential's redemption: first use, a replay, or unknown. */
export type Redemption<T> =
  | { status: 'ok'; value: T }
  | { status: 'reused'; value: T }
  | { status: 'missing' }

export interface OAuthRepository {
  // ── Clients ──
  createClient(client: NewClient): Promise<OAuthClient>
  getClient(id: string): Promise<OAuthClient | null>
  /** Every client, newest first. */
  listClients(): Promise<OAuthClient[]>
  /**
   * Insert or refresh a CIMD client's cached metadata. Never clears
   * `blocked_at`, never touches grants.
   */
  upsertCimdClient(client: {
    id: string
    name: string
    redirectUris: string[]
    metadataExpiresAt: number
  }): Promise<OAuthClient>
  /** Replace a confidential client's secret and revoke all its tokens. */
  rotateSecret(id: string, secretHash: string): Promise<boolean>
  /** Delete a client with its grants, codes and tokens. */
  deleteClient(id: string): Promise<boolean>
  /** Block (also deleting grants, codes and tokens) or unblock a client. */
  setBlocked(id: string, blocked: boolean): Promise<boolean>
  touchClient(id: string): Promise<void>

  // ── Grants ──
  getGrant(clientId: string, userSub: string): Promise<OAuthGrant | null>
  getGrantById(id: number): Promise<OAuthGrant | null>
  /** Create the grant or widen it to the union of its scopes and `scopes`. */
  upsertGrant(clientId: string, userSub: string, scopes: readonly string[]): Promise<OAuthGrant>
  /** Every grant with its client's name, newest first. */
  listGrants(): Promise<(OAuthGrant & { clientName: string })[]>
  /** Delete a grant with its codes and tokens. */
  deleteGrant(id: number): Promise<boolean>
  touchGrant(id: number): Promise<void>

  // ── Codes ──
  createCode(code: OAuthCode): Promise<void>
  /** Mark the code used; a second redemption reports `reused`. */
  consumeCode(codeHash: string): Promise<Redemption<OAuthCode>>

  // ── Tokens ──
  createTokens(tokens: readonly OAuthToken[]): Promise<void>
  /** An unconsumed token by hash (consumed refresh tokens are not returned). */
  findToken(tokenHash: string): Promise<OAuthToken | null>
  /** Mark a refresh token used; a second redemption reports `reused`. */
  consumeRefreshToken(tokenHash: string): Promise<Redemption<OAuthToken>>
  deleteToken(tokenHash: string): Promise<boolean>
  /** Revoke every token of a grant (the grant — remembered consent — stays). */
  deleteGrantTokens(grantId: number): Promise<void>
  /** Revoke every token issued from an authorization code (code replay). */
  deleteCodeTokens(codeHash: string): Promise<void>
  /** Drop codes and tokens that expired before `before` (epoch ms). */
  purgeExpired(before: number): Promise<void>
}
