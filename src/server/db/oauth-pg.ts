// ─── Postgres OAuthRepository ────────────────────────────────────────────────

import type { SqlPool } from './pool'
import type {
  ClientKind,
  ClientRole,
  OAuthClient,
  OAuthCode,
  OAuthGrant,
  OAuthRepository,
  OAuthToken,
  Redemption,
  Surface,
} from '../oauth/repository'

interface ClientRow {
  id: string
  kind: ClientKind
  surface: Surface
  name: string
  role: ClientRole | null
  secret_hash: string | null
  redirect_uris: string[]
  metadata_expires_at: Date | null
  blocked_at: Date | null
  created_at: Date
  created_by: string | null
  secret_rotated_at: Date | null
  last_used_at: Date | null
}

interface GrantRow {
  id: string
  client_id: string
  user_sub: string
  scopes: string[]
  created_at: Date
  last_used_at: Date | null
}

interface CodeRow {
  code_hash: string
  client_id: string
  grant_id: string
  redirect_uri: string
  code_challenge: string
  resource: string
  scopes: string[]
  expires_at: Date
  consumed_at: Date | null
}

interface TokenRow {
  token_hash: string
  kind: 'access' | 'refresh'
  client_id: string
  grant_id: string | null
  code_hash: string | null
  user_sub: string | null
  scopes: string[]
  resource: string
  expires_at: Date
  consumed_at: Date | null
}

const ms = (d: Date | null): number | null => (d === null ? null : d.getTime())

function toClient(r: ClientRow): OAuthClient {
  return {
    id: r.id,
    kind: r.kind,
    surface: r.surface,
    name: r.name,
    role: r.role,
    secretHash: r.secret_hash,
    redirectUris: r.redirect_uris,
    metadataExpiresAt: ms(r.metadata_expires_at),
    blockedAt: ms(r.blocked_at),
    createdAt: r.created_at.getTime(),
    createdBy: r.created_by,
    secretRotatedAt: ms(r.secret_rotated_at),
    lastUsedAt: ms(r.last_used_at),
  }
}

function toGrant(r: GrantRow): OAuthGrant {
  return {
    id: Number(r.id),
    clientId: r.client_id,
    userSub: r.user_sub,
    scopes: r.scopes,
    createdAt: r.created_at.getTime(),
    lastUsedAt: ms(r.last_used_at),
  }
}

function toCode(r: CodeRow): OAuthCode {
  return {
    codeHash: r.code_hash,
    clientId: r.client_id,
    grantId: Number(r.grant_id),
    redirectUri: r.redirect_uri,
    codeChallenge: r.code_challenge,
    resource: r.resource,
    scopes: r.scopes,
    expiresAt: r.expires_at.getTime(),
  }
}

function toToken(r: TokenRow): OAuthToken {
  return {
    tokenHash: r.token_hash,
    kind: r.kind,
    clientId: r.client_id,
    grantId: r.grant_id === null ? null : Number(r.grant_id),
    codeHash: r.code_hash,
    userSub: r.user_sub,
    scopes: r.scopes,
    resource: r.resource,
    expiresAt: r.expires_at.getTime(),
  }
}

export function createPgOAuthRepository(pool: SqlPool): OAuthRepository {
  /** Atomically mark a one-shot row used; a replay reports `reused`. */
  async function redeem<R, T>(
    table: 'oauth_codes' | 'oauth_tokens',
    key: 'code_hash' | 'token_hash',
    value: string,
    extra: string,
    map: (row: R) => T,
  ): Promise<Redemption<T>> {
    const used = await pool.query(
      `UPDATE ${table} SET consumed_at = now()
        WHERE ${key} = $1 AND consumed_at IS NULL ${extra} RETURNING *`,
      [value],
    )
    if (used.rows[0]) return { status: 'ok', value: map(used.rows[0] as R) }
    const seen = await pool.query(`SELECT * FROM ${table} WHERE ${key} = $1 ${extra}`, [value])
    return seen.rows[0]
      ? { status: 'reused', value: map(seen.rows[0] as R) }
      : { status: 'missing' }
  }

  return {
    async createClient(c) {
      const res = await pool.query(
        `INSERT INTO oauth_clients (id, kind, surface, name, role, secret_hash, redirect_uris, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
        [c.id, c.kind, c.surface, c.name, c.role, c.secretHash, c.redirectUris, c.createdBy],
      )
      return toClient(res.rows[0] as ClientRow)
    },

    async getClient(id) {
      const res = await pool.query('SELECT * FROM oauth_clients WHERE id = $1', [id])
      return res.rows[0] ? toClient(res.rows[0] as ClientRow) : null
    },

    async listClients() {
      const res = await pool.query(
        'SELECT * FROM oauth_clients ORDER BY created_at DESC, id COLLATE "C"',
      )
      return (res.rows as ClientRow[]).map(toClient)
    },

    async upsertCimdClient({ id, name, redirectUris, metadataExpiresAt }) {
      const res = await pool.query(
        `INSERT INTO oauth_clients (id, kind, surface, name, redirect_uris, metadata_expires_at)
         VALUES ($1, 'cimd', 'mcp', $2, $3, $4)
         ON CONFLICT (id) DO UPDATE
            SET name = EXCLUDED.name,
                redirect_uris = EXCLUDED.redirect_uris,
                metadata_expires_at = EXCLUDED.metadata_expires_at
         RETURNING *`,
        [id, name, redirectUris, new Date(metadataExpiresAt)],
      )
      return toClient(res.rows[0] as ClientRow)
    },

    async rotateSecret(id, secretHash) {
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        const res = await client.query(
          `UPDATE oauth_clients SET secret_hash = $2, secret_rotated_at = now()
            WHERE id = $1 AND kind = 'confidential'`,
          [id, secretHash],
        )
        await client.query('DELETE FROM oauth_tokens WHERE client_id = $1', [id])
        await client.query('COMMIT')
        return (res.rowCount ?? 0) > 0
      } catch (e) {
        await client.query('ROLLBACK').catch(() => undefined)
        throw e
      } finally {
        client.release()
      }
    },

    async deleteClient(id) {
      const res = await pool.query('DELETE FROM oauth_clients WHERE id = $1', [id])
      return (res.rowCount ?? 0) > 0
    },

    async setBlocked(id, blocked) {
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        const res = await client.query(
          `UPDATE oauth_clients
              SET blocked_at = CASE WHEN $2 THEN COALESCE(blocked_at, now()) ELSE NULL END
            WHERE id = $1`,
          [id, blocked],
        )
        if (blocked) {
          // Grants cascade to their codes and tokens.
          await client.query('DELETE FROM oauth_grants WHERE client_id = $1', [id])
          await client.query('DELETE FROM oauth_codes WHERE client_id = $1', [id])
          await client.query('DELETE FROM oauth_tokens WHERE client_id = $1', [id])
        }
        await client.query('COMMIT')
        return (res.rowCount ?? 0) > 0
      } catch (e) {
        await client.query('ROLLBACK').catch(() => undefined)
        throw e
      } finally {
        client.release()
      }
    },

    async touchClient(id) {
      await pool.query('UPDATE oauth_clients SET last_used_at = now() WHERE id = $1', [id])
    },

    async getGrant(clientId, userSub) {
      const res = await pool.query(
        'SELECT * FROM oauth_grants WHERE client_id = $1 AND user_sub = $2',
        [clientId, userSub],
      )
      return res.rows[0] ? toGrant(res.rows[0] as GrantRow) : null
    },

    async getGrantById(id) {
      const res = await pool.query('SELECT * FROM oauth_grants WHERE id = $1', [id])
      return res.rows[0] ? toGrant(res.rows[0] as GrantRow) : null
    },

    async upsertGrant(clientId, userSub, scopes) {
      const res = await pool.query(
        `INSERT INTO oauth_grants (client_id, user_sub, scopes)
         VALUES ($1, $2, ARRAY(SELECT DISTINCT s FROM unnest($3::text[]) AS s ORDER BY 1))
         ON CONFLICT (client_id, user_sub) DO UPDATE
            SET scopes = ARRAY(SELECT DISTINCT s
                                 FROM unnest(oauth_grants.scopes || EXCLUDED.scopes) AS s
                                ORDER BY 1)
         RETURNING *`,
        [clientId, userSub, [...scopes]],
      )
      return toGrant(res.rows[0] as GrantRow)
    },

    async listGrants() {
      const res = await pool.query(
        `SELECT g.*, c.name AS client_name
           FROM oauth_grants g JOIN oauth_clients c ON c.id = g.client_id
          ORDER BY g.created_at DESC, g.id DESC`,
      )
      return (res.rows as (GrantRow & { client_name: string })[]).map((r) => ({
        ...toGrant(r),
        clientName: r.client_name,
      }))
    },

    async deleteGrant(id) {
      const res = await pool.query('DELETE FROM oauth_grants WHERE id = $1', [id])
      return (res.rowCount ?? 0) > 0
    },

    async touchGrant(id) {
      await pool.query('UPDATE oauth_grants SET last_used_at = now() WHERE id = $1', [id])
    },

    async createCode(c) {
      await pool.query(
        `INSERT INTO oauth_codes
           (code_hash, client_id, grant_id, redirect_uri, code_challenge, resource, scopes, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          c.codeHash,
          c.clientId,
          c.grantId,
          c.redirectUri,
          c.codeChallenge,
          c.resource,
          c.scopes,
          new Date(c.expiresAt),
        ],
      )
    },

    consumeCode: (codeHash) => redeem('oauth_codes', 'code_hash', codeHash, '', toCode),

    async createTokens(list) {
      for (const t of list) {
        await pool.query(
          `INSERT INTO oauth_tokens
             (token_hash, kind, client_id, grant_id, code_hash, user_sub, scopes, resource, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [
            t.tokenHash,
            t.kind,
            t.clientId,
            t.grantId,
            t.codeHash,
            t.userSub,
            t.scopes,
            t.resource,
            new Date(t.expiresAt),
          ],
        )
      }
    },

    async findToken(tokenHash) {
      const res = await pool.query(
        'SELECT * FROM oauth_tokens WHERE token_hash = $1 AND consumed_at IS NULL',
        [tokenHash],
      )
      return res.rows[0] ? toToken(res.rows[0] as TokenRow) : null
    },

    consumeRefreshToken: (tokenHash) =>
      redeem('oauth_tokens', 'token_hash', tokenHash, `AND kind = 'refresh'`, toToken),

    async deleteToken(tokenHash) {
      const res = await pool.query('DELETE FROM oauth_tokens WHERE token_hash = $1', [tokenHash])
      return (res.rowCount ?? 0) > 0
    },

    async deleteGrantTokens(grantId) {
      await pool.query('DELETE FROM oauth_tokens WHERE grant_id = $1', [grantId])
    },

    async deleteCodeTokens(codeHash) {
      await pool.query('DELETE FROM oauth_tokens WHERE code_hash = $1', [codeHash])
    },

    async purgeExpired(before) {
      const cutoff = new Date(before)
      await pool.query('DELETE FROM oauth_codes WHERE expires_at < $1', [cutoff])
      await pool.query('DELETE FROM oauth_tokens WHERE expires_at < $1', [cutoff])
    },
  }
}
