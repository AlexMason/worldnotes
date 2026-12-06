// ─── OAuth storage on Postgres ───────────────────────────────────────────────
// Skipped unless WN_TEST_PG_URL points at a reachable Postgres.

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { createPool, type SqlPool } from '../db/pool'
import { createPgOAuthRepository } from '../db/oauth-pg'
import type { OAuthRepository } from '../oauth/repository'
import { migrateWithRetry } from './helpers/migrate'
import { describeOAuthContract } from './helpers/oauth-contract'

const url = process.env.WN_TEST_PG_URL
const here = dirname(fileURLToPath(import.meta.url))
const migrationsDir = resolve(here, '../../../migrations')

describe.skipIf(!url)('OAuth on Postgres', () => {
  let pool: SqlPool
  let repo: OAuthRepository

  beforeAll(async () => {
    pool = createPool(url as string)
    await migrateWithRetry(pool, migrationsDir)
    repo = createPgOAuthRepository(pool)
  })

  afterAll(async () => {
    await pool?.end()
  })

  describeOAuthContract(
    'pg',
    () => repo,
    async () => {
      await pool.query('DELETE FROM oauth_clients')
    },
  )

  it('enforces the client-kind invariants in the schema', async () => {
    await pool.query('DELETE FROM oauth_clients')
    // A machine client without a secret, and a public client on the API surface.
    await expect(
      pool.query(
        `INSERT INTO oauth_clients (id, kind, surface, name, role) VALUES ('x', 'confidential', 'api', 'X', 'editor')`,
      ),
    ).rejects.toThrow()
    await expect(
      pool.query(
        `INSERT INTO oauth_clients (id, kind, surface, name) VALUES ('y', 'public', 'api', 'Y')`,
      ),
    ).rejects.toThrow()
  })

  it('011 refuses to run while pages or former slugs live under oauth/ or mcp/', async () => {
    const sql = readFileSync(resolve(migrationsDir, '011_oauth.sql'), 'utf8')
    const guard = sql.slice(sql.indexOf('DO $$'), sql.indexOf('$$;') + 3)
    await pool.query(`DELETE FROM pages WHERE slug LIKE 'mcp/%' OR slug LIKE 'oauth%'`)
    await pool.query(guard) // clean: passes
    await pool.query(
      `INSERT INTO pages (slug, title, content, content_hash) VALUES ('mcp/notes', 'N', '', '')`,
    )
    try {
      await expect(pool.query(guard)).rejects.toThrow(/reserved by the OAuth and MCP servers/)
    } finally {
      await pool.query(`DELETE FROM pages WHERE slug = 'mcp/notes'`)
    }
  })
})
