// ─── Postgres PagesRepository ────────────────────────────────────────────────

import type { PoolClient } from 'pg'
import type { SqlPool } from './pool'
import type {
  Backlink,
  CreateResult,
  DeleteResult,
  MoveResult,
  OutgoingLink,
  PageListItem,
  PageRecord,
  PageState,
  PageWrite,
  PagesRepository,
  PutResult,
} from './repository'
import { SNIPPET_END, SNIPPET_START } from './repository'
import { computeRowUpdates, moveSuccess, planMove } from './page-move'
import { contentHash } from '../pages/content-hash'

/** Serializes page moves (advisory xact lock key); saves only take row locks. */
const MOVE_LOCK_KEY = 'wnmv'

interface Row {
  slug: string
  title: string
  content: string
  content_hash: string
  version: string | number
  updated_at: Date
  updated_by: string | null
}

const RECORD_COLUMNS = 'slug, title, content, content_hash, version, updated_at, updated_by'

function toRecord(row: Row): PageRecord {
  return {
    slug: row.slug,
    title: row.title,
    content: row.content,
    contentHash: row.content_hash,
    version: Number(row.version),
    updatedAt: row.updated_at.getTime(),
    updatedBy: row.updated_by,
  }
}

interface ListRow {
  slug: string
  title: string
  updated_at_ms: string | number
}

function toListItem(row: ListRow): PageListItem {
  // Whole milliseconds, like Date#getTime on full records (timestamps carry µs).
  return { slug: row.slug, title: row.title, updatedAt: Math.floor(Number(row.updated_at_ms)) }
}

const RESOLVE_ALIAS_SQL = `SELECT p.slug FROM page_aliases a JOIN pages p ON p.id = a.page_id WHERE a.slug = $1`

export function createPgPagesRepository(pool: SqlPool): PagesRepository {
  /** On the pool, or on `client` when the caller already holds a connection. */
  async function resolveAlias(slug: string, client: Pick<SqlPool, 'query'> = pool) {
    const res = await client.query(RESOLVE_ALIAS_SQL, [slug])
    return (res.rows[0] as { slug: string } | undefined)?.slug ?? null
  }

  /** Run `fn` in one transaction on one connection. */
  async function inTx<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      const result = await fn(client)
      await client.query('COMMIT')
      return result
    } catch (e) {
      await client.query('ROLLBACK').catch(() => undefined)
      throw e
    } finally {
      client.release()
    }
  }

  /** Replace page `id`'s rows in the link index. */
  async function replaceLinks(
    client: PoolClient,
    id: string,
    links: readonly string[] = [],
  ): Promise<void> {
    await client.query('DELETE FROM page_links WHERE source_id = $1', [id])
    if (links.length === 0) return
    await client.query(
      `INSERT INTO page_links (source_id, target_slug)
       SELECT $1, t FROM unnest($2::text[]) AS t ON CONFLICT DO NOTHING`,
      [id, [...new Set(links)]],
    )
  }

  /**
   * One page-row write (`sql` must `RETURNING id, ${RECORD_COLUMNS}`) plus its
   * link rows, atomically. Null when the statement matched no row.
   */
  async function writeRow(
    sql: string,
    params: unknown[],
    links: readonly string[] | undefined,
  ): Promise<PageRecord | null> {
    return inTx(async (client) => {
      const res = await client.query(sql, params)
      const row = res.rows[0] as (Row & { id: string }) | undefined
      if (!row) return null
      await replaceLinks(client, row.id, links)
      return toRecord(row)
    })
  }

  /** The page's current state (for a failed conditional write), or null. */
  async function currentState(slug: string): Promise<PageState | null> {
    const res = await pool.query(
      `SELECT version, content_hash, EXTRACT(EPOCH FROM updated_at) * 1000 AS updated_at_ms
         FROM pages WHERE slug = $1`,
      [slug],
    )
    const row = res.rows[0] as
      | { version: string; content_hash: string; updated_at_ms: string | number }
      | undefined
    if (!row) return null
    return {
      version: Number(row.version),
      updatedAt: Math.floor(Number(row.updated_at_ms)),
      contentHash: row.content_hash,
    }
  }

  /** UPDATE guarded by `column = guard` (version or content hash). */
  async function putWhere(
    slug: string,
    { title, content, by = null, links }: PageWrite,
    column: 'version' | 'content_hash',
    guard: number | string,
  ): Promise<PutResult> {
    const record = await writeRow(
      `UPDATE pages
          SET title = $2, content = $3, content_hash = $4, version = version + 1,
              updated_at = now(), updated_by = $5
        WHERE slug = $1 AND ${column} = $6
        RETURNING id, ${RECORD_COLUMNS}`,
      [slug, title, content, contentHash(content), by, guard],
      links,
    )
    if (record !== null) return { ok: true, record }
    const current = await currentState(slug)
    return current === null
      ? { ok: false, reason: 'missing' }
      : { ok: false, reason: 'conflict', current }
  }

  /** DELETE guarded by `column = guard` (version or content hash). */
  async function deleteWhere(
    slug: string,
    column: 'version' | 'content_hash',
    guard: number | string,
  ): Promise<DeleteResult> {
    const removed = await pool.query(
      `DELETE FROM pages WHERE slug = $1 AND ${column} = $2 RETURNING slug`,
      [slug, guard],
    )
    if ((removed.rowCount ?? 0) > 0) return { ok: true }
    const current = await currentState(slug)
    return current === null
      ? { ok: false, reason: 'missing' }
      : { ok: false, reason: 'conflict', current }
  }

  return {
    async get(slug) {
      const res = await pool.query(`SELECT ${RECORD_COLUMNS} FROM pages WHERE slug = $1`, [slug])
      return res.rows[0] ? toRecord(res.rows[0]) : null
    },

    async existing(slugs) {
      if (slugs.length === 0) return new Set<string>()
      const res = await pool.query(
        `SELECT slug FROM pages WHERE slug = ANY($1::text[])
         UNION SELECT slug FROM page_aliases WHERE slug = ANY($1::text[])`,
        [[...new Set(slugs)]],
      )
      return new Set<string>(res.rows.map((r: { slug: string }) => r.slug))
    },

    async titles(slugs) {
      if (slugs.length === 0) return new Map<string, string>()
      const res = await pool.query('SELECT slug, title FROM pages WHERE slug = ANY($1::text[])', [
        [...new Set(slugs)],
      ])
      return new Map(res.rows.map((r: { slug: string; title: string }) => [r.slug, r.title]))
    },

    resolveAlias: (slug) => resolveAlias(slug),

    async move({ from, to, by = null, validate, rewrite, title, links }): Promise<MoveResult> {
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        // One move at a time — but never queue: a waiting move would pin a
        // pool connection for as long as the move ahead of it rewrites.
        const locked = await client.query(
          'SELECT pg_try_advisory_xact_lock(hashtext($1)) AS locked',
          [MOVE_LOCK_KEY],
        )
        if (!(locked.rows[0] as { locked: boolean }).locked) {
          await client.query('ROLLBACK')
          return { ok: false, reason: 'busy' }
        }
        // Slug charset has no LIKE metacharacters (`%`, `_`), so the prefix
        // pattern is exact.
        const subtreeRes = await client.query(
          `SELECT id, slug FROM pages WHERE slug = $1 OR slug LIKE $1 || '/%'
            ORDER BY id FOR UPDATE`,
          [from],
        )
        const subtreeRows = subtreeRes.rows as { id: string; slug: string }[]
        if (!subtreeRows.some((r) => r.slug === from)) {
          // On THIS connection: a second pool checkout while holding one can
          // exhaust the pool under concurrent moves.
          const current = await resolveAlias(from, client)
          await client.query('ROLLBACK')
          return current === null
            ? { ok: false, reason: 'missing' }
            : { ok: false, reason: 'moved', to: current }
        }
        const subtree = subtreeRows.map((r) => r.slug).sort()
        const plan = planMove(from, to, subtree, validate)
        if (!plan.ok) {
          await client.query('ROLLBACK')
          return plan
        }
        const movedIds = subtreeRows.map((r) => r.id)
        const targets = [...plan.moved.values()]
        const taken = await client.query(
          `SELECT slug FROM pages WHERE slug = ANY($1::text[]) AND NOT (id = ANY($2::bigint[]))
            LIMIT 1`,
          [targets, movedIds],
        )
        if (taken.rows[0]) {
          await client.query('ROLLBACK')
          return { ok: false, reason: 'taken', slug: (taken.rows[0] as { slug: string }).slug }
        }

        // Every row that could link to a moved page (and the moved rows,
        // whose link base changes) is locked until COMMIT: a concurrent save
        // waits, then fails its If-Match — never a partial move.
        const candidates = await client.query(
          `SELECT id, slug, content FROM pages
            WHERE content LIKE '%[%' OR id = ANY($1::bigint[])
            ORDER BY id FOR UPDATE`,
          [movedIds],
        )
        const rows = candidates.rows as { id: string; slug: string; content: string }[]
        const updates = computeRowUpdates(rows, plan.moved, rewrite, title)
        // Every row the move writes is re-linked: rewritten rows changed
        // content, moved rows changed link base.
        const idOf = new Map(rows.map((r) => [r.slug, r.id]))
        for (const u of updates) {
          await client.query(
            `UPDATE pages
                SET slug = $2, title = $3, content = $4, content_hash = $5,
                    version = version + $6, updated_at = now(), updated_by = $7
              WHERE slug = $1`,
            [
              u.oldSlug,
              u.newSlug,
              u.title,
              u.content,
              contentHash(u.content),
              u.contentChanged ? 1 : 0,
              by,
            ],
          )
          await replaceLinks(client, idOf.get(u.oldSlug)!, links(u.newSlug, u.content))
        }
        await client.query('DELETE FROM page_aliases WHERE slug = ANY($1::text[])', [targets])
        await client.query(
          `INSERT INTO page_aliases (slug, page_id)
           SELECT old_slug, p.id
             FROM unnest($1::text[], $2::text[]) AS m(old_slug, new_slug)
             JOIN pages p ON p.slug = m.new_slug
           ON CONFLICT (slug) DO UPDATE SET page_id = EXCLUDED.page_id`,
          [[...plan.moved.keys()], targets],
        )
        await client.query('COMMIT')
        return moveSuccess(plan.moved, updates)
      } catch (e) {
        await client.query('ROLLBACK').catch(() => undefined)
        // A page created at a target slug after the "taken" check: report it
        // like any taken target rather than a raw unique violation.
        if ((e as { code?: string }).code === '23505')
          return { ok: false, reason: 'taken', slug: to }
        throw e
      } finally {
        client.release()
      }
    },

    async list({ prefix, depth, after, limit }) {
      // Slug charset has no LIKE metacharacters (`%`, `_`, `\`), so the prefix
      // pattern is exact.
      const maxSegments =
        depth === undefined ? null : (prefix ? prefix.split('/').length : 0) + depth
      const res = await pool.query(
        `SELECT slug, title, EXTRACT(EPOCH FROM updated_at) * 1000 AS updated_at_ms
           FROM pages
          WHERE ($1::text IS NULL OR slug LIKE $1 || '/%')
            AND ($2::int IS NULL OR array_length(string_to_array(slug, '/'), 1) <= $2)
            AND ($3::text IS NULL OR slug COLLATE "C" > $3)
          ORDER BY slug COLLATE "C"
          LIMIT $4`,
        [prefix ?? null, maxSegments, after ?? null, limit],
      )
      return res.rows.map(toListItem)
    },

    async search({ query, limit }) {
      // Candidates: a full-text hit, or a trigram word-similarity hit (`<%`,
      // pg_trgm.word_similarity_threshold) on title, slug or content — all
      // GIN-indexed. ts_headline runs on the limited rows only.
      const res = await pool.query(
        `WITH q AS (SELECT websearch_to_tsquery('english', $1) AS tsq)
         SELECT p.slug, p.title, p.updated_at_ms, p.score,
                ts_headline('english', p.content, q.tsq, $3) AS snippet
           FROM (SELECT s.slug, s.title, s.content, s.updated_at,
                        EXTRACT(EPOCH FROM s.updated_at) * 1000 AS updated_at_ms,
                        ts_rank_cd(s.search, q.tsq)
                          + 2 * word_similarity($1, s.title)
                          + word_similarity($1, s.slug)
                          + 0.5 * word_similarity($1, s.content) AS score
                   FROM pages s, q
                  WHERE s.search @@ q.tsq OR $1 <% s.title OR $1 <% s.slug OR $1 <% s.content
                  ORDER BY score DESC, s.updated_at DESC
                  LIMIT $2) p, q
          ORDER BY p.score DESC, p.updated_at DESC`,
        [
          query,
          limit,
          `StartSel=${SNIPPET_START},StopSel=${SNIPPET_END},MaxFragments=1,MaxWords=24,MinWords=8`,
        ],
      )
      return res.rows.map((r: ListRow & { score: string | number; snippet: string }) => ({
        ...toListItem(r),
        score: Number(r.score),
        snippet: r.snippet,
      }))
    },

    async suggest({ query, limit }) {
      // Link suggestions want pages NAMED like the query: the body is left
      // out, so body matches cannot crowd them out of the window.
      const res = await pool.query(
        `SELECT slug, title, EXTRACT(EPOCH FROM updated_at) * 1000 AS updated_at_ms
           FROM pages
          WHERE slug ILIKE $1 OR title ILIKE $1
          ORDER BY updated_at DESC
          LIMIT $2`,
        [`%${query.replace(/[%_\\]/g, '\\$&')}%`, limit],
      )
      return res.rows.map(toListItem)
    },

    async put(slug, { title, content, by = null, links }) {
      const record = await writeRow(
        `INSERT INTO pages (slug, title, content, content_hash, version, updated_by)
         VALUES ($1, $2, $3, $4, 1, $5)
         ON CONFLICT (slug) DO UPDATE
            SET title = EXCLUDED.title,
                content = EXCLUDED.content,
                content_hash = EXCLUDED.content_hash,
                version = pages.version + 1,
                updated_at = now(),
                updated_by = EXCLUDED.updated_by
         RETURNING id, ${RECORD_COLUMNS}`,
        [slug, title, content, contentHash(content), by],
        links,
      )
      return record!
    },

    putIfMatch: (slug, data, ifMatch) => putWhere(slug, data, 'version', ifMatch),

    putIfHash: (slug, data, hash) => putWhere(slug, data, 'content_hash', hash),

    async create(slug, { title, content, by = null, links }): Promise<CreateResult> {
      try {
        const record = await writeRow(
          `INSERT INTO pages (slug, title, content, content_hash, version, updated_by)
           VALUES ($1, $2, $3, $4, 1, $5)
           RETURNING id, ${RECORD_COLUMNS}`,
          [slug, title, content, contentHash(content), by],
          links,
        )
        return { ok: true, record: record! }
      } catch (e) {
        if ((e as { code?: string }).code === '23505') {
          const current = await pool.query('SELECT version FROM pages WHERE slug = $1', [slug])
          return {
            ok: false,
            reason: 'exists',
            current: { version: Number(current.rows[0]?.version ?? 0) },
          }
        }
        throw e
      }
    },

    deleteIfMatch: (slug, ifMatch) => deleteWhere(slug, 'version', ifMatch),

    deleteIfHash: (slug, hash) => deleteWhere(slug, 'content_hash', hash),

    async delete(slug) {
      const res = await pool.query('DELETE FROM pages WHERE slug = $1', [slug])
      return (res.rowCount ?? 0) > 0
    },

    async outgoingLinks(slug): Promise<OutgoingLink[]> {
      const res = await pool.query(
        `SELECT l.target_slug AS slug,
                EXISTS (SELECT 1 FROM pages t WHERE t.slug = l.target_slug)
                  OR EXISTS (SELECT 1 FROM page_aliases a WHERE a.slug = l.target_slug) AS exists
           FROM page_links l JOIN pages p ON p.id = l.source_id
          WHERE p.slug = $1
          ORDER BY l.target_slug COLLATE "C"`,
        [slug],
      )
      return res.rows as OutgoingLink[]
    },

    async backlinks(slug): Promise<Backlink[]> {
      // `= ANY(ARRAY(...))` keeps page_links_target_idx usable; an
      // `= $1 OR IN (subquery)` filter scans the whole link table.
      const res = await pool.query(
        `SELECT s.slug, s.title FROM pages s
          WHERE s.id IN (
                  SELECT l.source_id FROM page_links l
                   WHERE l.target_slug = ANY (ARRAY(
                           SELECT $1::text
                           UNION ALL
                           SELECT a.slug FROM page_aliases a
                             JOIN pages p ON p.id = a.page_id
                            WHERE p.slug = $1)))
          ORDER BY s.slug COLLATE "C"`,
        [slug],
      )
      return res.rows as Backlink[]
    },

    async relinkPages(entries) {
      if (entries.length === 0) return
      await inTx(async (client) => {
        for (const { slug, links } of entries) {
          const res = await client.query('SELECT id FROM pages WHERE slug = $1 FOR UPDATE', [slug])
          const row = res.rows[0] as { id: string } | undefined
          if (row) await replaceLinks(client, row.id, links)
        }
      })
    },

    async destroy() {
      // The pool is owned by the bootstrap; nothing per-instance to release.
      await Promise.resolve()
    },
  }
}
