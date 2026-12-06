// ─── One-time link index backfill (data migration) ──────────────────────────
// migrations/009_page_links.sql creates an empty link index; every write from
// then on keeps it current. This indexes the pages that predate it, once,
// with the same rule writes use (render engine + the home page's root base),
// recorded in schema_migrations under a name the SQL runner never matches.

import type { SqlPool } from './pool'
import { LOCK_KEY } from './migrate'
import { pageLinks } from '../pages/page-links'
import { validateSlug } from '../../shared/slug'

export const LINK_BACKFILL_NAME = 'page-links-index'

/** @returns the number of indexed pages (0 when it already ran). */
export async function backfillLinks(pool: SqlPool): Promise<number> {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    try {
      await client.query('SELECT pg_advisory_xact_lock($1)', [LOCK_KEY])
      const done = await client.query('SELECT 1 FROM schema_migrations WHERE name = $1', [
        LINK_BACKFILL_NAME,
      ])
      if (done.rows.length > 0) {
        await client.query('COMMIT')
        return 0
      }
      const home = await client.query(`SELECT value FROM settings WHERE key = 'home_slug'`)
      const rawHome = (home.rows[0] as { value: string } | undefined)?.value ?? ''
      const validHome = validateSlug(rawHome)
      const homeSlug = validHome.ok ? validHome.slug : null

      const rows = (await client.query('SELECT id, slug, content FROM pages FOR UPDATE')).rows as {
        id: string
        slug: string
        content: string
      }[]
      for (const row of rows) {
        const links = pageLinks(row.slug, row.content, homeSlug)
        await client.query('DELETE FROM page_links WHERE source_id = $1', [row.id])
        if (links.length === 0) continue
        await client.query(
          `INSERT INTO page_links (source_id, target_slug)
           SELECT $1, t FROM unnest($2::text[]) AS t ON CONFLICT DO NOTHING`,
          [row.id, links],
        )
      }
      await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [LINK_BACKFILL_NAME])
      await client.query('COMMIT')
      return rows.length
    } catch (e) {
      await client.query('ROLLBACK').catch(() => undefined)
      throw new Error(`data migration ${LINK_BACKFILL_NAME} failed: ${(e as Error).message}`, {
        cause: e,
      })
    }
  } finally {
    client.release()
  }
}
