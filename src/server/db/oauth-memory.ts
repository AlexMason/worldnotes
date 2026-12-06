// ─── In-memory OAuthRepository ───────────────────────────────────────────────
// Mirrors the Postgres semantics (cascades, one-shot redemption, scope union
// on grants) so route tests exercise the real contract.

import type {
  NewClient,
  OAuthClient,
  OAuthCode,
  OAuthGrant,
  OAuthRepository,
  OAuthToken,
  Redemption,
} from '../oauth/repository'

export function createMemoryOAuthRepository(now: () => number = Date.now): OAuthRepository {
  const clients = new Map<string, OAuthClient>()
  const grants = new Map<number, OAuthGrant>()
  const codes = new Map<string, OAuthCode & { consumedAt: number | null }>()
  const tokens = new Map<string, OAuthToken & { consumedAt: number | null }>()
  let nextGrantId = 1

  function dropTokens(match: (t: OAuthToken) => boolean): void {
    for (const [hash, t] of tokens) if (match(t)) tokens.delete(hash)
  }

  function dropGrant(id: number): boolean {
    if (!grants.delete(id)) return false
    for (const [hash, c] of codes) if (c.grantId === id) codes.delete(hash)
    dropTokens((t) => t.grantId === id)
    return true
  }

  function dropClientState(id: string): void {
    for (const g of [...grants.values()]) if (g.clientId === id) dropGrant(g.id)
    for (const [hash, c] of codes) if (c.clientId === id) codes.delete(hash)
    dropTokens((t) => t.clientId === id)
  }

  function redeem<T extends { consumedAt: number | null }>(
    store: Map<string, T>,
    key: string,
  ): Redemption<Omit<T, 'consumedAt'>> {
    const row = store.get(key)
    if (!row) return { status: 'missing' }
    const { consumedAt, ...value } = row
    if (consumedAt !== null) return { status: 'reused', value }
    row.consumedAt = now()
    return { status: 'ok', value }
  }

  return {
    async createClient(c: NewClient) {
      if (clients.has(c.id)) throw new Error(`client ${c.id} exists`)
      const client: OAuthClient = {
        ...c,
        redirectUris: [...c.redirectUris],
        metadataExpiresAt: null,
        blockedAt: null,
        createdAt: now(),
        secretRotatedAt: null,
        lastUsedAt: null,
      }
      clients.set(c.id, client)
      return { ...client }
    },

    async getClient(id) {
      const c = clients.get(id)
      return c ? { ...c, redirectUris: [...c.redirectUris] } : null
    },

    async listClients() {
      return [...clients.values()]
        .sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? -1 : 1))
        .map((c) => ({ ...c, redirectUris: [...c.redirectUris] }))
    },

    async upsertCimdClient({ id, name, redirectUris, metadataExpiresAt }) {
      const prev = clients.get(id)
      const client: OAuthClient = prev
        ? { ...prev, name, redirectUris: [...redirectUris], metadataExpiresAt }
        : {
            id,
            kind: 'cimd',
            surface: 'mcp',
            name,
            role: null,
            secretHash: null,
            redirectUris: [...redirectUris],
            metadataExpiresAt,
            blockedAt: null,
            createdAt: now(),
            createdBy: null,
            secretRotatedAt: null,
            lastUsedAt: null,
          }
      clients.set(id, client)
      return { ...client }
    },

    async rotateSecret(id, secretHash) {
      const c = clients.get(id)
      if (!c || c.kind !== 'confidential') return false
      c.secretHash = secretHash
      c.secretRotatedAt = now()
      dropTokens((t) => t.clientId === id)
      return true
    },

    async deleteClient(id) {
      if (!clients.has(id)) return false
      dropClientState(id)
      clients.delete(id)
      return true
    },

    async setBlocked(id, blocked) {
      const c = clients.get(id)
      if (!c) return false
      c.blockedAt = blocked ? (c.blockedAt ?? now()) : null
      if (blocked) dropClientState(id)
      return true
    },

    async touchClient(id) {
      const c = clients.get(id)
      if (c) c.lastUsedAt = now()
    },

    async getGrant(clientId, userSub) {
      for (const g of grants.values()) {
        if (g.clientId === clientId && g.userSub === userSub) return { ...g, scopes: [...g.scopes] }
      }
      return null
    },

    async getGrantById(id) {
      const g = grants.get(id)
      return g ? { ...g, scopes: [...g.scopes] } : null
    },

    async upsertGrant(clientId, userSub, scopes) {
      for (const g of grants.values()) {
        if (g.clientId === clientId && g.userSub === userSub) {
          g.scopes = [...new Set([...g.scopes, ...scopes])].sort()
          return { ...g, scopes: [...g.scopes] }
        }
      }
      const grant: OAuthGrant = {
        id: nextGrantId++,
        clientId,
        userSub,
        scopes: [...new Set(scopes)].sort(),
        createdAt: now(),
        lastUsedAt: null,
      }
      grants.set(grant.id, grant)
      return { ...grant, scopes: [...grant.scopes] }
    },

    async listGrants() {
      return [...grants.values()]
        .sort((a, b) => b.createdAt - a.createdAt || b.id - a.id)
        .map((g) => ({ ...g, scopes: [...g.scopes], clientName: clients.get(g.clientId)!.name }))
    },

    async deleteGrant(id) {
      return dropGrant(id)
    },

    async touchGrant(id) {
      const g = grants.get(id)
      if (g) g.lastUsedAt = now()
    },

    async createCode(code) {
      codes.set(code.codeHash, { ...code, scopes: [...code.scopes], consumedAt: null })
    },

    async consumeCode(codeHash) {
      return redeem(codes, codeHash)
    },

    async createTokens(list) {
      for (const t of list)
        tokens.set(t.tokenHash, { ...t, scopes: [...t.scopes], consumedAt: null })
    },

    async findToken(tokenHash) {
      const t = tokens.get(tokenHash)
      if (!t || t.consumedAt !== null) return null
      const { consumedAt: _consumed, ...token } = t
      return { ...token, scopes: [...token.scopes] }
    },

    async consumeRefreshToken(tokenHash) {
      const t = tokens.get(tokenHash)
      if (!t || t.kind !== 'refresh') return { status: 'missing' }
      return redeem(tokens, tokenHash)
    },

    async deleteToken(tokenHash) {
      return tokens.delete(tokenHash)
    },

    async deleteGrantTokens(grantId) {
      dropTokens((t) => t.grantId === grantId)
    },

    async deleteCodeTokens(codeHash) {
      dropTokens((t) => t.codeHash === codeHash)
    },

    async purgeExpired(before) {
      for (const [hash, c] of codes) if (c.expiresAt < before) codes.delete(hash)
      dropTokens((t) => t.expiresAt < before)
    },
  }
}
