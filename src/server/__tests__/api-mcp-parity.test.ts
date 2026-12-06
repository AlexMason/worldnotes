// ─── Parity: /api/v1 and /mcp answer the same operations identically ───────
// One scenario script runs through both surfaces (each under its own slug
// prefix); every step's normalized outcome must match.

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type { Client } from '@modelcontextprotocol/client'
import { grantToken } from './helpers/oauth-tokens'
import { mcpClient, startLiveServer, type LiveServer } from './helpers/live-server'

type Outcome =
  | { ok: true; value: unknown }
  | { ok: false; error: string; fields: Record<string, unknown> }

interface Driver {
  prefix: string
  create(slug: string, content: string): Promise<Outcome>
  get(slug: string): Promise<Outcome>
  update(slug: string, content: string, baseHash?: string): Promise<Outcome>
  edit(slug: string, baseHash: string, edit: Record<string, string>): Promise<Outcome>
  remove(slug: string, baseHash: string): Promise<Outcome>
  move(from: string, to: string): Promise<Outcome>
  list(prefix: string, depth?: number): Promise<Outcome>
  search(query: string): Promise<Outcome>
  links(slug: string): Promise<Outcome>
}

function apiDriver(origin: string, token: string, prefix: string): Driver {
  const p = (slug: string) => `${prefix}/${slug}`
  async function call(
    method: string,
    path: string,
    body?: unknown,
    ifMatch?: string,
  ): Promise<Outcome> {
    const res = await fetch(`${origin}/api/v1${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(ifMatch !== undefined ? { 'if-match': `"${ifMatch}"` } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    })
    if (res.status === 204)
      return { ok: true, value: { deleted: decodeURIComponent(path.slice('/pages/'.length)) } }
    const json = (await res.json()) as Record<string, unknown>
    if (res.ok) return { ok: true, value: json }
    const { error, ...fields } = json
    return { ok: false, error: String(error), fields }
  }
  return {
    prefix,
    create: (slug, content) => call('POST', '/pages', { slug: p(slug), content }),
    get: (slug) => call('GET', `/pages/${p(slug)}`),
    update: (slug, content, baseHash) => call('PUT', `/pages/${p(slug)}`, { content }, baseHash),
    edit: (slug, baseHash, edit) => call('PATCH', `/pages/${p(slug)}`, edit, baseHash),
    remove: (slug, baseHash) => call('DELETE', `/pages/${p(slug)}`, undefined, baseHash),
    move: (from, to) => call('POST', '/moves', { from: p(from), to: p(to) }),
    list: (prefix2, depth) =>
      call('GET', `/pages?prefix=${p(prefix2)}${depth === undefined ? '' : `&depth=${depth}`}`),
    search: (query) => call('GET', `/search?q=${encodeURIComponent(query)}`),
    links: (slug) => call('GET', `/links/${p(slug)}`),
  }
}

function mcpDriver(client: Client, prefix: string): Driver {
  const p = (slug: string) => `${prefix}/${slug}`
  async function tool(name: string, args: Record<string, unknown>): Promise<Outcome> {
    const res = await client.callTool({ name, arguments: args })
    const content = res.structuredContent as Record<string, unknown>
    if (!res.isError) return { ok: true, value: content }
    const { error, ...fields } = content
    return { ok: false, error: String(error), fields }
  }
  return {
    prefix,
    create: (slug, content) => tool('create_page', { slug: p(slug), content }),
    get: (slug) => tool('get_page', { slug: p(slug) }),
    update: (slug, content, baseHash) =>
      tool('update_page', {
        slug: p(slug),
        content,
        ...(baseHash !== undefined ? { baseHash } : {}),
      }),
    edit: (slug, baseHash, edit) => tool('edit_page', { slug: p(slug), baseHash, edit }),
    remove: (slug, baseHash) => tool('delete_page', { slug: p(slug), baseHash }),
    move: (from, to) => tool('move_page', { from: p(from), to: p(to) }),
    list: (prefix2, depth) =>
      tool('list_pages', { prefix: p(prefix2), ...(depth === undefined ? {} : { depth }) }),
    search: (query) => tool('search_pages', { query }),
    links: (slug) => tool('get_page_links', { slug: p(slug) }),
  }
}

/** Surface-independent view: own prefix stripped, per-client and time fields dropped. */
function normalize(outcome: Outcome, prefix: string): unknown {
  const strip = (v: unknown): unknown => {
    if (typeof v === 'string') return v.split(`${prefix}/`).join('~/')
    if (Array.isArray(v)) {
      return v
        .map(strip)
        .filter(
          (x) =>
            !(
              typeof x === 'object' &&
              x !== null &&
              'slug' in x &&
              !String(x.slug).startsWith('~/')
            ),
        )
    }
    if (typeof v === 'object' && v !== null) {
      return Object.fromEntries(
        Object.entries(v)
          .filter(([k]) => !['updatedAt', 'updatedBy', 'score'].includes(k))
          .map(([k, x]) => [k, strip(x)]),
      )
    }
    return v
  }
  return strip(outcome)
}

async function script(d: Driver): Promise<unknown[]> {
  const steps: Outcome[] = []
  const hashOf = (o: Outcome) => (o.ok ? (o.value as { hash: string }).hash : '')
  const run = async (o: Promise<Outcome>) => {
    const r = await o
    steps.push(r)
    return r
  }

  await run(d.create('doc', '# Doc\n\nalpha parity beta'))
  await run(d.create('doc', 'again'))
  const h1 = hashOf(await run(d.get('doc')))
  await run(d.update('doc', 'no precondition'))
  // A relative link: the stored text (and so its hash) is the same on both surfaces.
  const h2 = hashOf(await run(d.update('doc', '# Doc\n\nalpha parity gamma [[child]]', h1)))
  await run(d.update('doc', 'lost update', h1))
  const h3 = hashOf(await run(d.edit('doc', h2, { op: 'append', text: 'appended' })))
  await run(d.edit('doc', h3, { op: 'replace', find: 'a', replace: 'A' }))
  await run(d.edit('doc', h3, { op: 'replace', find: 'missing', replace: 'x' }))
  await run(d.remove('doc', h1))
  await run(d.create('doc/child', 'the child page'))
  await run(d.list('doc', 1))
  await run(d.links('doc'))
  await run(d.search('parity gamma'))
  await run(d.move('doc', 'moved'))
  const moved = await run(d.get('doc'))
  await run(d.edit('doc', hashOf(moved), { op: 'append', text: 'x' }))
  await run(d.remove('moved', hashOf(moved)))
  await run(d.get('nope'))
  await run(d.create('Bad Slug!', 'x'))
  await run(d.update('moved/child', '', hashOf(await d.get('moved/child'))))
  // Input the advertised schemas reject: the operation's own `invalid`, same message.
  await run(d.search('x'.repeat(201)))
  await run(d.update('moved/child', 'x', 'nothex'))
  return steps.map((s) => normalize(s, d.prefix))
}

describe('API / MCP parity', () => {
  let s: LiveServer
  let client: Client
  let apiToken: string

  beforeAll(async () => {
    s = await startLiveServer()
    apiToken = await grantToken(s.oauth, s.origin, { surface: 'api', clientId: 'p-api' })
    const mcpToken = await grantToken(s.oauth, s.origin, {
      surface: 'mcp',
      role: 'editor',
      clientId: 'p-mcp',
    })
    client = await mcpClient(s.origin, mcpToken)
  })
  afterAll(async () => {
    await client?.close()
    await s.close()
  })

  it('runs the same scenario with identical outcomes on both surfaces', async () => {
    const viaApi = await script(apiDriver(s.origin, apiToken, 'pa'))
    const viaMcp = await script(mcpDriver(client, 'pm'))
    expect(viaMcp).toEqual(viaApi)

    // The scenario exercised what it claims to (not just two equal failures).
    const codes = viaApi.map((o) => (o as Outcome).ok || (o as { error: string }).error)
    expect(codes).toEqual([
      true,
      'exists',
      true,
      'precondition_required',
      true,
      'conflict',
      true,
      'edit_not_applicable',
      'edit_not_applicable',
      'conflict',
      true,
      true,
      true,
      true,
      true,
      true,
      'moved',
      true,
      'not_found',
      'invalid',
      'invalid',
      'invalid',
      'invalid',
    ])
  })
})
