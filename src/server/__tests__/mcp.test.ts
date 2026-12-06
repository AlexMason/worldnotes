// ─── MCP server (/mcp): auth gate, tools, scope challenges ──────────────────

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { grantToken } from './helpers/oauth-tokens'
import { mcpClient, startLiveServer, type LiveServer } from './helpers/live-server'

describe('/mcp', () => {
  let s: LiveServer

  beforeAll(async () => {
    s = await startLiveServer()
  })
  afterAll(async () => {
    await s.close()
  })

  const metadata = () => `${s.origin}/.well-known/oauth-protected-resource/mcp`

  it('publishes RFC 9728 metadata pointing at this authorization server', async () => {
    const res = await fetch(metadata())
    expect(await res.json()).toEqual({
      resource: `${s.origin}/mcp`,
      authorization_servers: [s.origin],
      scopes_supported: ['pages:read', 'pages:write'],
      bearer_methods_supported: ['header'],
      resource_name: 'WorldNotes MCP server',
    })
  })

  it('answers 401 with a discovery challenge without a valid token', async () => {
    const none = await fetch(`${s.origin}/mcp`, { method: 'POST', body: '{}' })
    expect(none.status).toBe(401)
    expect(none.headers.get('www-authenticate')).toBe(
      `Bearer scope="pages:read pages:write", resource_metadata="${metadata()}"`,
    )
    const apiToken = await grantToken(s.oauth, s.origin, { surface: 'api' })
    const wrong = await fetch(`${s.origin}/mcp`, {
      method: 'POST',
      headers: { authorization: `Bearer ${apiToken}`, 'content-type': 'application/json' },
      body: '{}',
    })
    expect(wrong.status).toBe(401)
    expect(wrong.headers.get('www-authenticate')).toContain('error="invalid_token"')
  })

  it('lets browser-based clients read successful responses (CORS)', async () => {
    const token = await grantToken(s.oauth, s.origin, { surface: 'mcp', role: 'editor' })
    const res = await fetch(`${s.origin}/mcp`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        origin: 'https://app.example',
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'browser', version: '1' },
        },
      }),
    })
    expect(res.status).toBe(200)
    expect(res.headers.get('access-control-allow-origin')).toBe('*')
    await res.body?.cancel()
  })

  it('serves the page tools and advertises the client-credentials extension', async () => {
    const token = await grantToken(s.oauth, s.origin, { surface: 'mcp', role: 'editor' })
    const client = await mcpClient(s.origin, token)
    try {
      const tools = (await client.listTools()).tools.map((t) => t.name).sort()
      expect(tools).toEqual([
        'create_page',
        'delete_page',
        'edit_page',
        'get_page',
        'get_page_links',
        'list_pages',
        'move_page',
        'search_pages',
        'update_page',
      ])
      expect(client.getServerCapabilities()?.extensions).toEqual({
        'io.modelcontextprotocol/oauth-client-credentials': {},
      })

      const created = await client.callTool({
        name: 'create_page',
        arguments: { slug: 'tool/page', content: '# Tool\n\nmade by a machine' },
      })
      expect(created.isError).toBeFalsy()
      expect(created.structuredContent).toMatchObject({
        slug: 'tool/page',
        title: 'Tool',
        updatedBy: 'client:m-mcp',
      })
      const stale = await client.callTool({
        name: 'update_page',
        arguments: { slug: 'tool/page', content: 'x', baseHash: '0'.repeat(64) },
      })
      expect(stale.isError).toBe(true)
      expect(stale.structuredContent).toMatchObject({ error: 'conflict' })
    } finally {
      await client.close()
    }
  })

  it('a read-only token is refused write tools with a 403 insufficient_scope challenge', async () => {
    const token = await grantToken(s.oauth, s.origin, {
      surface: 'mcp',
      clientId: 'm-reader',
      role: 'viewer',
      scopes: ['pages:read'],
    })
    const client = await mcpClient(s.origin, token)
    try {
      const read = await client.callTool({ name: 'list_pages', arguments: {} })
      expect(read.isError).toBeFalsy()
      await expect(
        client.callTool({ name: 'create_page', arguments: { slug: 'nope', content: 'x' } }),
      ).rejects.toThrow(/insufficient scope: required "pages:write"/i)
    } finally {
      await client.close()
    }
    expect(await s.pages.get('nope')).toBeNull()
  })

  it('a user whose role cannot write gets a tool error, not a scope challenge', async () => {
    const token = await grantToken(s.oauth, s.origin, { surface: 'mcp', userSub: 'viewer-1' })
    const client = await mcpClient(s.origin, token)
    try {
      const res = await client.callTool({
        name: 'create_page',
        arguments: { slug: 'v', content: 'x' },
      })
      expect(res.isError).toBe(true)
      expect(res.structuredContent).toEqual({
        error: 'forbidden',
        needed: 'pages:write',
        reason: 'role',
      })
    } finally {
      await client.close()
    }
  })
})
