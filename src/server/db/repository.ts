// ─── Pages Repository ────────────────────────────────────────────────────────
// Storage-agnostic contract for page persistence. Postgres implements it in
// production; the in-memory variant powers tests and dev.

export interface PageRecord {
  slug: string
  title: string
  content: string
  /** SHA-256 hex of `content` (see pages/content-hash.ts). */
  contentHash: string
  version: number
  updatedAt: number // epoch ms
  updatedBy: string | null
}

/** A page's current state, reported on a failed conditional write. */
export interface PageState {
  version: number
  updatedAt: number
  contentHash: string
}

export interface PageListItem {
  slug: string
  title: string
  updatedAt: number
}

/** Highlight delimiters inside a search snippet; plain-text callers strip them. */
export const SNIPPET_START = '\u0001'
export const SNIPPET_END = '\u0002'

export interface SearchHit extends PageListItem {
  /** Relevance (higher first); comparable within one result list only. */
  score: number
  /** A short excerpt of the content, matches wrapped in SNIPPET_START/END. */
  snippet: string
}

export interface ListOptions {
  /** Only pages strictly below this slug (`lore` → `lore/…`). */
  prefix?: string
  /** With `prefix`: levels below it (1 = direct children). */
  depth?: number
  /** Keyset cursor: only slugs sorting after this one. */
  after?: string
  limit: number
}

export type PutResult =
  | { ok: true; record: PageRecord }
  | { ok: false; reason: 'conflict'; current: PageState }
  | { ok: false; reason: 'missing' }

export type CreateResult =
  | { ok: true; record: PageRecord }
  | { ok: false; reason: 'exists'; current: { version: number } }

export type DeleteResult =
  | { ok: true }
  | { ok: false; reason: 'conflict'; current: PageState }
  | { ok: false; reason: 'missing' }

/**
 * A page write. `links` are the page's resolved outgoing internal link slugs
 * (core `collectLinkSlugs`), stored in the link index in the same
 * transaction as the row; absent means none.
 */
export interface PageWrite {
  title: string
  content: string
  by?: string | null
  links?: readonly string[]
}

export interface OutgoingLink {
  slug: string
  /** A page or an alias lives at `slug`. */
  exists: boolean
}

export interface Backlink {
  slug: string
  title: string
}

/** One page row handed to the move's rewrite callback. */
export interface MovePageRow {
  /** Slug before the move. */
  slug: string
  /** Slug after the move (=== slug for pages outside the moved subtree). */
  newSlug: string
  content: string
}

export interface MoveInput {
  from: string
  to: string
  by?: string | null
  /** Error message when a relocated slug is invalid (slug policy), else null. */
  validate(slug: string): string | null
  /**
   * Rewrite one page's links for the move (`moved`: old → new slug of every
   * moved page). Return the new content, or null when it is unchanged. Must be
   * pure and synchronous — it runs inside the move transaction.
   */
  rewrite(row: MovePageRow, moved: ReadonlyMap<string, string>): string | null
  /** Title to store for a row the move writes (its slug after the move). */
  title(slug: string, content: string): string
  /**
   * Outgoing link slugs of a row the move writes (its slug and content after
   * the move). Called after `rewrite` has seen every row.
   */
  links(slug: string, content: string): string[]
}

export type MoveResult =
  /** `rewritten`: NEW slugs of pages whose content changed. */
  | { ok: true; moved: { from: string; to: string }[]; rewritten: string[] }
  | { ok: false; reason: 'missing' }
  | { ok: false; reason: 'moved'; to: string }
  | { ok: false; reason: 'taken'; slug: string }
  | { ok: false; reason: 'invalid'; slug: string; error: string }
  /** Another move is running (moves never queue; the caller retries). */
  | { ok: false; reason: 'busy' }

export interface PagesRepository {
  /** Exact-match fetch. */
  get(slug: string): Promise<PageRecord | null>
  /**
   * Which of `slugs` exist (exact match on a page slug OR an alias — an alias
   * redirects, so a link to it works). One round trip for any size input;
   * empty input answers without touching the store. Backs link-state styling
   * (existing vs missing page) — never fetches page content.
   */
  existing(slugs: readonly string[]): Promise<Set<string>>
  /**
   * Stored titles of the pages among `slugs` (exact page slugs only — an
   * alias has no title of its own). One round trip; empty input answers
   * without touching the store. Backs breadcrumb labels.
   */
  titles(slugs: readonly string[]): Promise<Map<string, string>>
  /** Current slug of the page `slug` is a former slug (alias) of, or null. */
  resolveAlias(slug: string): Promise<string | null>
  /**
   * Move page `from` and its whole subtree to `to`, rewrite every page's links
   * to moved pages, and leave an alias at every old slug — atomically, all or
   * nothing. `version` increments only for rows whose content changed.
   */
  move(input: MoveInput): Promise<MoveResult>
  /** Pages in slug order (codepoint order, `COLLATE "C"` in SQL). */
  list(opts: ListOptions): Promise<PageListItem[]>
  /**
   * Ranked fuzzy search: full-text (title weighted above content) plus
   * trigram word similarity on title, slug and content. Best first.
   */
  search(opts: { query: string; limit: number }): Promise<SearchHit[]>
  /**
   * Pages NAMED like `query` (case-insensitive substring of slug or title),
   * newest first — the editor's link-field suggestions.
   */
  suggest(opts: { query: string; limit: number }): Promise<PageListItem[]>
  /** Insert-or-update with optimistic concurrency. */
  put(slug: string, data: PageWrite): Promise<PageRecord>
  /** Update only if the page already exists AND version matches `ifMatch`. */
  putIfMatch(slug: string, data: PageWrite, ifMatch: number): Promise<PutResult>
  /**
   * Update only if the page already exists AND its content hash is `hash`
   * (token API / MCP writes: the caller proves which content it edited).
   */
  putIfHash(slug: string, data: PageWrite, hash: string): Promise<PutResult>
  /** Insert only; conflict when the slug is taken. */
  create(slug: string, data: PageWrite): Promise<CreateResult>
  /**
   * Delete only if the page exists AND its version matches `ifMatch`.
   * Guards the blank-save delete path: a stale client must never destroy
   * content written after its snapshot. Unrelated to the unconditional
   * {@link delete} used by the manual DELETE route.
   */
  deleteIfMatch(slug: string, ifMatch: number): Promise<DeleteResult>
  /** Delete only if the page exists AND its content hash is `hash`. */
  deleteIfHash(slug: string, hash: string): Promise<DeleteResult>
  /** Unconditional removal (manual delete route). @returns true when a row was deleted. */
  delete(slug: string): Promise<boolean>
  /** Outgoing internal links of page `slug` (exact slug), ordered by slug. */
  outgoingLinks(slug: string): Promise<OutgoingLink[]>
  /**
   * Pages linking to page `slug` — to its slug or to any former slug (alias)
   * of it — ordered by slug.
   */
  backlinks(slug: string): Promise<Backlink[]>
  /** Replace the stored links of existing pages (missing slugs are skipped). */
  relinkPages(entries: readonly { slug: string; links: readonly string[] }[]): Promise<void>
  destroy(): Promise<void>
}
