// ─── Content hash ────────────────────────────────────────────────────────────
// SHA-256 hex of a page's UTF-8 content: the precondition token API and MCP
// writes name to prove which content they were based on. Matches the SQL
// backfill in migrations/008_content_hash.sql
// (`encode(sha256(convert_to(content, 'UTF8')), 'hex')`).

import { createHash } from 'node:crypto'

export function contentHash(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex')
}
