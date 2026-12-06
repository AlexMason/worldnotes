// ─── Page operations (token API + MCP) ──────────────────────────────────────
// The ONE definition of what token clients can do to pages. `/api/v1`
// (routes/api-v1.ts) and the MCP server (routes/mcp.ts) are thin adapters
// over these functions, so the two surfaces cannot drift: same inputs (the
// zod schemas below are also the MCP tool input schemas), same results, same
// error codes.
//
// Every operation authorizes first: reads need `pages:read` (implied by
// `pages:write`); writes need `pages:write` AND an editorial role. Updates,
// partial edits and deletes name the content hash they were based on; a page
// whose content changed since answers `conflict` and nothing is written.

import { z } from 'zod'
import type { PageRecord, PageState, PagesRepository } from '../db/repository'
import type { PageService, UpdateOutcome } from './page-service'
import { plainSnippet } from './snippet'
import { SCOPE_READ, SCOPE_WRITE, grantsScope, type Scope } from '../oauth/config'
import { isEditorialRole, type Role } from '../../shared/roles'
import { SLUG_MAX_LENGTH, validateSlug } from '../../shared/slug'

/** Who is calling: a token's user (or machine client), role and scopes. */
export interface Actor {
  /** Stored as `updated_by`: the user's sub, or `client:<id>`. */
  by: string
  role: Role
  scopes: readonly string[]
}

export type OpError =
  | { code: 'invalid'; message: string }
  /** `scope`: the token lacks it (re-authorizing can help); `role`: the account cannot. */
  | { code: 'forbidden'; needed: Scope; reason: 'scope' | 'role' }
  | { code: 'not_found' }
  | { code: 'precondition_required' }
  | { code: 'conflict'; current: { hash: string; version: number; updatedAt: number } }
  | { code: 'moved'; movedTo: string }
  | { code: 'exists' }
  | { code: 'busy' }
  | { code: 'taken'; slug: string }
  | { code: 'edit_not_applicable'; reason: 'not_found' | 'ambiguous'; count?: number }
  | { code: 'too_large' }

export type OpResult<T> = { ok: true; value: T } | { ok: false; error: OpError }

export interface PageView {
  slug: string
  title: string
  content: string
  /** SHA-256 hex of `content`: the `baseHash` for the next write. */
  hash: string
  version: number
  updatedAt: number
  updatedBy: string | null
  /** Set when the request named a former slug of this page. */
  redirectedFrom?: string
}

const slugField = z.string().min(1).max(SLUG_MAX_LENGTH)
const hashField = z
  .string()
  .regex(/^[0-9a-f]{64}$/, 'must be the 64-hex-digit content hash of the page')

export const PAGE_LIST_MAX = 500
export const SEARCH_MAX = 50

export const inputs = {
  getPage: z.object({ slug: slugField.describe('Page slug, e.g. "lore/old-gods"') }),
  listPages: z.object({
    prefix: slugField.optional().describe('Only pages strictly below this slug'),
    depth: z.coerce
      .number()
      .int()
      .min(1)
      .max(32)
      .optional()
      .describe('Levels below the prefix (1 = direct children)'),
    cursor: slugField.optional().describe('nextCursor of the previous page of results'),
    limit: z.coerce.number().int().min(1).max(PAGE_LIST_MAX).default(100),
  }),
  searchPages: z.object({
    query: z.string().trim().min(1).max(200).describe('Words to look for; typos are tolerated'),
    limit: z.coerce.number().int().min(1).max(SEARCH_MAX).default(20),
  }),
  getPageLinks: z.object({ slug: slugField }),
  createPage: z.object({
    slug: slugField,
    content: z.string().describe('Markdown; the title is its first "# " heading'),
  }),
  updatePage: z.object({
    slug: slugField,
    content: z.string().describe('The complete new markdown'),
    baseHash: hashField.optional().describe('hash of the content this update is based on'),
  }),
  editPage: z.object({
    slug: slugField,
    baseHash: hashField.optional().describe('hash of the content this edit is based on'),
    edit: z.discriminatedUnion('op', [
      z.object({
        op: z.literal('append'),
        text: z.string().min(1).describe('Appended on a new line'),
      }),
      z.object({
        op: z.literal('replace'),
        find: z.string().min(1).describe('Exact text that occurs exactly once'),
        replace: z.string().describe('Replacement (may be empty)'),
      }),
    ]),
  }),
  deletePage: z.object({
    slug: slugField,
    baseHash: hashField.optional().describe('hash of the content being deleted'),
  }),
  movePage: z.object({
    from: slugField,
    to: z.string().min(1).max(SLUG_MAX_LENGTH).describe('New address; folds like a wiki link'),
  }),
}

export interface PageOperations {
  getPage(actor: Actor, input: unknown): Promise<OpResult<PageView>>
  listPages(
    actor: Actor,
    input: unknown,
  ): Promise<
    OpResult<{
      pages: { slug: string; title: string; updatedAt: number }[]
      nextCursor: string | null
    }>
  >
  searchPages(
    actor: Actor,
    input: unknown,
  ): Promise<
    OpResult<{
      results: { slug: string; title: string; updatedAt: number; score: number; snippet: string }[]
    }>
  >
  getPageLinks(
    actor: Actor,
    input: unknown,
  ): Promise<
    OpResult<{
      slug: string
      outgoing: { slug: string; exists: boolean }[]
      backlinks: { slug: string; title: string }[]
    }>
  >
  createPage(actor: Actor, input: unknown): Promise<OpResult<PageView>>
  updatePage(actor: Actor, input: unknown): Promise<OpResult<PageView>>
  editPage(actor: Actor, input: unknown): Promise<OpResult<PageView>>
  deletePage(actor: Actor, input: unknown): Promise<OpResult<{ deleted: string }>>
  movePage(
    actor: Actor,
    input: unknown,
  ): Promise<
    OpResult<{ moved: { from: string; to: string }[]; rewritten: string[]; settings: string[] }>
  >
}

const fail = <T>(error: OpError): OpResult<T> => ({ ok: false, error })

/** An error as both surfaces send it: `{error: code, …fields}`. */
export function errorBody(error: OpError): Record<string, unknown> {
  const { code, ...fields } = error
  return { error: code, ...fields }
}

function view(record: PageRecord, redirectedFrom?: string): PageView {
  return {
    slug: record.slug,
    title: record.title,
    content: record.content,
    hash: record.contentHash,
    version: record.version,
    updatedAt: record.updatedAt,
    updatedBy: record.updatedBy,
    ...(redirectedFrom !== undefined ? { redirectedFrom } : {}),
  }
}

function conflict(current: PageState): OpError {
  return {
    code: 'conflict',
    current: { hash: current.contentHash, version: current.version, updatedAt: current.updatedAt },
  }
}

/** Authorization: the token's scope, and for writes the account's role. */
function denied(actor: Actor, needed: Scope): OpError | null {
  if (!grantsScope(actor.scopes, needed)) return { code: 'forbidden', needed, reason: 'scope' }
  if (needed === SCOPE_WRITE && !isEditorialRole(actor.role)) {
    return { code: 'forbidden', needed, reason: 'role' }
  }
  return null
}

function parse<S extends z.ZodType>(
  schema: S,
  input: unknown,
): { ok: true; data: z.output<S> } | { ok: false; error: OpError } {
  const parsed = schema.safeParse(input ?? {})
  if (parsed.success) return { ok: true, data: parsed.data }
  const issue = parsed.error.issues[0]
  const where = issue?.path.length ? `${issue.path.join('.')}: ` : ''
  return {
    ok: false,
    error: { code: 'invalid', message: `${where}${issue?.message ?? 'invalid input'}` },
  }
}

/** A validated slug, or the `invalid` error. */
function slugOf(raw: string): { ok: true; slug: string } | { ok: false; error: OpError } {
  const v = validateSlug(raw)
  return v.ok
    ? { ok: true, slug: v.slug }
    : { ok: false, error: { code: 'invalid', message: v.error } }
}

/**
 * Occurrences of `find` in `text`, overlapping ones included: `aa` occurs
 * twice in `aaa`, so replacing it would be ambiguous.
 */
function countOccurrences(text: string, find: string): number {
  let n = 0
  for (let i = text.indexOf(find); i >= 0; i = text.indexOf(find, i + 1)) n++
  return n
}

export function createPageOperations(deps: {
  pages: PagesRepository
  service: PageService
}): PageOperations {
  const { pages, service } = deps

  /** The page at `slug`, following a former slug; null when neither exists. */
  async function resolve(slug: string): Promise<{ record: PageRecord; from?: string } | null> {
    const record = await pages.get(slug)
    if (record) return { record }
    const current = await pages.resolveAlias(slug)
    if (current === null) return null
    const moved = await pages.get(current)
    return moved ? { record: moved, from: slug } : null
  }

  return {
    async getPage(actor, input) {
      const no = denied(actor, SCOPE_READ)
      if (no) return fail(no)
      const p = parse(inputs.getPage, input)
      if (!p.ok) return p
      const s = slugOf(p.data.slug)
      if (!s.ok) return s
      const found = await resolve(s.slug)
      if (!found) return fail({ code: 'not_found' })
      return { ok: true, value: view(found.record, found.from) }
    },

    async listPages(actor, input) {
      const no = denied(actor, SCOPE_READ)
      if (no) return fail(no)
      const p = parse(inputs.listPages, input)
      if (!p.ok) return p
      const { depth, cursor, limit } = p.data
      let prefix: string | undefined
      if (p.data.prefix !== undefined) {
        const s = slugOf(p.data.prefix)
        if (!s.ok) return s
        prefix = s.slug // `lore/` and `/lore` mean `lore`
      }
      // One extra row tells whether another page of results exists.
      const rows = await pages.list({ prefix, depth, after: cursor, limit: limit + 1 })
      const page = rows.slice(0, limit)
      return {
        ok: true,
        value: {
          pages: page,
          nextCursor: rows.length > limit ? page[page.length - 1]!.slug : null,
        },
      }
    },

    async searchPages(actor, input) {
      const no = denied(actor, SCOPE_READ)
      if (no) return fail(no)
      const p = parse(inputs.searchPages, input)
      if (!p.ok) return p
      const hits = await pages.search({ query: p.data.query, limit: p.data.limit })
      return {
        ok: true,
        value: {
          results: hits.map((h) => ({
            slug: h.slug,
            title: h.title,
            updatedAt: h.updatedAt,
            score: h.score,
            snippet: plainSnippet(h.snippet),
          })),
        },
      }
    },

    async getPageLinks(actor, input) {
      const no = denied(actor, SCOPE_READ)
      if (no) return fail(no)
      const p = parse(inputs.getPageLinks, input)
      if (!p.ok) return p
      const s = slugOf(p.data.slug)
      if (!s.ok) return s
      const found = await resolve(s.slug)
      if (!found) return fail({ code: 'not_found' })
      const slug = found.record.slug
      const [outgoing, backlinks] = await Promise.all([
        pages.outgoingLinks(slug),
        pages.backlinks(slug),
      ])
      return { ok: true, value: { slug, outgoing, backlinks } }
    },

    async createPage(actor, input) {
      const no = denied(actor, SCOPE_WRITE)
      if (no) return fail(no)
      const p = parse(inputs.createPage, input)
      if (!p.ok) return p
      const s = slugOf(p.data.slug)
      if (!s.ok) return s
      const result = await service.create(s.slug, p.data.content, { by: actor.by })
      if (result.ok) return { ok: true, value: view(result.record) }
      switch (result.reason) {
        case 'blank':
          return fail({ code: 'invalid', message: 'content must not be blank' })
        case 'too_large':
          return fail({ code: 'too_large' })
        case 'moved':
          return fail({ code: 'moved', movedTo: result.movedTo })
        case 'exists':
          return fail({ code: 'exists' })
      }
    },

    async updatePage(actor, input) {
      const no = denied(actor, SCOPE_WRITE)
      if (no) return fail(no)
      const p = parse(inputs.updatePage, input)
      if (!p.ok) return p
      const s = slugOf(p.data.slug)
      if (!s.ok) return s
      if (p.data.baseHash === undefined) return fail({ code: 'precondition_required' })
      return replaced(
        await service.updateIfHash(s.slug, p.data.content, p.data.baseHash, { by: actor.by }),
      )
    },

    async editPage(actor, input) {
      const no = denied(actor, SCOPE_WRITE)
      if (no) return fail(no)
      const p = parse(inputs.editPage, input)
      if (!p.ok) return p
      const s = slugOf(p.data.slug)
      if (!s.ok) return s
      const { baseHash, edit } = p.data
      if (baseHash === undefined) return fail({ code: 'precondition_required' })

      const page = await pages.get(s.slug)
      if (!page) {
        const movedTo = await pages.resolveAlias(s.slug)
        return fail(movedTo === null ? { code: 'not_found' } : { code: 'moved', movedTo })
      }
      // Judge the edit against the content it was based on; the guarded write
      // below re-checks atomically, so a save landing in between still loses.
      if (page.contentHash !== baseHash) return fail(conflict(page))

      let content: string
      if (edit.op === 'append') {
        const separator = page.content === '' || page.content.endsWith('\n') ? '' : '\n'
        content = page.content + separator + edit.text
      } else {
        const count = countOccurrences(page.content, edit.find)
        if (count === 0) return fail({ code: 'edit_not_applicable', reason: 'not_found' })
        if (count > 1) return fail({ code: 'edit_not_applicable', reason: 'ambiguous', count })
        const at = page.content.indexOf(edit.find)
        content =
          page.content.slice(0, at) + edit.replace + page.content.slice(at + edit.find.length)
      }
      return replaced(await service.updateIfHash(s.slug, content, baseHash, { by: actor.by }))
    },

    async deletePage(actor, input) {
      const no = denied(actor, SCOPE_WRITE)
      if (no) return fail(no)
      const p = parse(inputs.deletePage, input)
      if (!p.ok) return p
      const s = slugOf(p.data.slug)
      if (!s.ok) return s
      if (p.data.baseHash === undefined) return fail({ code: 'precondition_required' })
      const result = await service.deleteIfHash(s.slug, p.data.baseHash)
      if (result.ok) return { ok: true, value: { deleted: s.slug } }
      switch (result.reason) {
        case 'not_found':
          return fail({ code: 'not_found' })
        case 'moved':
          return fail({ code: 'moved', movedTo: result.movedTo })
        case 'conflict':
          return fail(conflict(result.current))
      }
    },

    async movePage(actor, input) {
      const no = denied(actor, SCOPE_WRITE)
      if (no) return fail(no)
      const p = parse(inputs.movePage, input)
      if (!p.ok) return p
      const result = await service.move(p.data.from, p.data.to, { by: actor.by })
      if (result.ok) {
        return {
          ok: true,
          value: { moved: result.moved, rewritten: result.rewritten, settings: result.settings },
        }
      }
      switch (result.reason) {
        case 'invalid':
          return fail({ code: 'invalid', message: result.error })
        case 'not_found':
          return fail({ code: 'not_found' })
        case 'moved':
          return fail({ code: 'moved', movedTo: result.movedTo })
        case 'taken':
          return fail({ code: 'taken', slug: result.slug })
        case 'busy':
          return fail({ code: 'busy' })
      }
    },
  }
}

/** Map a guarded update's outcome. */
function replaced(result: UpdateOutcome): OpResult<PageView> {
  if (result.ok) return { ok: true, value: view(result.record) }
  switch (result.reason) {
    case 'blank':
      return fail({
        code: 'invalid',
        message: 'content must not be blank; delete the page instead',
      })
    case 'too_large':
      return fail({ code: 'too_large' })
    case 'not_found':
      return fail({ code: 'not_found' })
    case 'moved':
      return fail({ code: 'moved', movedTo: result.movedTo })
    case 'conflict':
      return fail(conflict(result.current))
  }
}
