// ─── MCP server: /mcp ────────────────────────────────────────────────────────
// Streamable HTTP, protocol 2026-07-28 (stateless: one McpServer per
// request) with the SDK's stateless fallback for 2025-era clients. Tools are
// thin wrappers over the shared page operations (pages/operations.ts), the
// same ones /api/v1 serves — identical inputs, results and error codes.
//
// Authorization: OAuth bearer tokens issued for this resource — user-
// delegated (authorization code + PKCE) or machine (client credentials, the
// io.modelcontextprotocol/oauth-client-credentials extension). A tool whose
// scope the token lacks is refused by the SDK with a 403 insufficient_scope
// challenge before it runs.

import type { FastifyInstance } from 'fastify'
import {
  McpServer,
  createMcpHandler,
  type ScopeChallengeHandler,
  type StandardSchemaWithJSON,
} from '@modelcontextprotocol/server'
import { toNodeHandler } from '@modelcontextprotocol/node'
import type { Actor, OpResult, PageOperations } from '../pages/operations'
import { errorBody, inputs } from '../pages/operations'
import {
  protectedResourceMetadata,
  resourceMetadataUrl,
  sendBearerFailure,
  verifyBearer,
  type BearerDeps,
} from '../oauth/bearer'
import { SCOPE_READ, SCOPE_WRITE, grantsScope, type Scope } from '../oauth/config'

export interface McpDeps {
  bearer: BearerDeps
  operations: PageOperations
  /** Reported as the server version. */
  version: string
}

const CLIENT_CREDENTIALS_EXTENSION = 'io.modelcontextprotocol/oauth-client-credentials'

/** Challenge when the token lacks `scope` (`pages:write` implies read). */
function needs(scope: Scope): ScopeChallengeHandler {
  return ({ authInfo }) =>
    authInfo === undefined || grantsScope(authInfo.scopes, scope)
      ? undefined
      : { scopes: [scope], errorDescription: `this operation needs ${scope}` }
}

/**
 * Advertise `schema` to clients but accept any arguments: the operation
 * parses them itself, so bad input fails with the same `{error: "invalid"}`
 * as on /api/v1 (and after the role check, as there) instead of the SDK's
 * plain-text validation error.
 */
function advertised<Input>(
  schema: StandardSchemaWithJSON<Input>,
): StandardSchemaWithJSON<Input, unknown> {
  return { '~standard': { ...schema['~standard'], validate: (value: unknown) => ({ value }) } }
}

/** A tool result: the operation's value, or its error as a tool error. */
function toolResult<T>(result: OpResult<T>) {
  const payload = (result.ok ? result.value : errorBody(result.error)) as Record<string, unknown>
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(payload) }],
    structuredContent: payload,
    ...(result.ok ? {} : { isError: true }),
  }
}

function buildServer(ops: PageOperations, actor: Actor, version: string): McpServer {
  const server = new McpServer(
    { name: 'worldnotes', version },
    {
      capabilities: { extensions: { [CLIENT_CREDENTIALS_EXTENSION]: {} } },
      instructions:
        'WorldNotes is a markdown wiki. Pages live at slugs like "lore/old-gods"; a page\'s title is ' +
        'its first "# " heading. Read a page before changing it: update_page, edit_page and ' +
        'delete_page require the page\'s current `hash` as `baseHash`, and fail with "conflict" ' +
        '(nothing written) when the page changed since — read it again and retry.',
    },
  )
  const read = { readOnlyHint: true, openWorldHint: false }

  server.registerTool(
    'list_pages',
    {
      title: 'List pages',
      description:
        'List pages in slug order. With `prefix`, only pages below that slug (`depth: 1` for direct ' +
        'children). Pass `nextCursor` back as `cursor` for the next page of results.',
      inputSchema: advertised(inputs.listPages),
      annotations: read,
      scopeChallenge: needs(SCOPE_READ),
    },
    async (args) => toolResult(await ops.listPages(actor, args)),
  )
  server.registerTool(
    'search_pages',
    {
      title: 'Search pages',
      description:
        'Ranked, typo-tolerant search over titles (weighted higher) and content. Returns slugs, ' +
        'titles and short snippets.',
      inputSchema: advertised(inputs.searchPages),
      annotations: read,
      scopeChallenge: needs(SCOPE_READ),
    },
    async (args) => toolResult(await ops.searchPages(actor, args)),
  )
  server.registerTool(
    'get_page',
    {
      title: 'Read a page',
      description:
        "A page's markdown, title and `hash` (needed to change it). A former slug resolves to the " +
        'page it moved to (`redirectedFrom`).',
      inputSchema: advertised(inputs.getPage),
      annotations: read,
      scopeChallenge: needs(SCOPE_READ),
    },
    async (args) => toolResult(await ops.getPage(actor, args)),
  )
  server.registerTool(
    'get_page_links',
    {
      title: 'Page links',
      description:
        'Internal links of a page (`outgoing`, with whether each target exists) and the pages linking to it (`backlinks`).',
      inputSchema: advertised(inputs.getPageLinks),
      annotations: read,
      scopeChallenge: needs(SCOPE_READ),
    },
    async (args) => toolResult(await ops.getPageLinks(actor, args)),
  )
  server.registerTool(
    'create_page',
    {
      title: 'Create a page',
      description:
        'Create a new page with markdown content (not blank). Fails with "exists" if the slug is taken.',
      inputSchema: advertised(inputs.createPage),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      scopeChallenge: needs(SCOPE_WRITE),
    },
    async (args) => toolResult(await ops.createPage(actor, args)),
  )
  server.registerTool(
    'update_page',
    {
      title: 'Replace a page',
      description:
        "Replace a page's whole content. `baseHash` must be the `hash` you read; prefer edit_page " +
        'for small changes.',
      inputSchema: advertised(inputs.updatePage),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
      scopeChallenge: needs(SCOPE_WRITE),
    },
    async (args) => toolResult(await ops.updatePage(actor, args)),
  )
  server.registerTool(
    'edit_page',
    {
      title: 'Edit part of a page',
      description:
        'Append text (`{op:"append", text}`) or replace one exact passage (`{op:"replace", find, ' +
        'replace}` — `find` must occur exactly once). `baseHash` must be the `hash` you read.',
      inputSchema: advertised(inputs.editPage),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      scopeChallenge: needs(SCOPE_WRITE),
    },
    async (args) => toolResult(await ops.editPage(actor, args)),
  )
  server.registerTool(
    'delete_page',
    {
      title: 'Delete a page',
      description: 'Delete a page. `baseHash` must be the `hash` of the content being deleted.',
      inputSchema: advertised(inputs.deletePage),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
      scopeChallenge: needs(SCOPE_WRITE),
    },
    async (args) => toolResult(await ops.deletePage(actor, args)),
  )
  server.registerTool(
    'move_page',
    {
      title: 'Move a page',
      description:
        'Give a page (and every page below it) a new slug. Links to the moved pages are rewritten ' +
        'everywhere and the old slugs keep redirecting.',
      inputSchema: advertised(inputs.movePage),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      scopeChallenge: needs(SCOPE_WRITE),
    },
    async (args) => toolResult(await ops.movePage(actor, args)),
  )
  return server
}

export async function registerMcpRoutes(app: FastifyInstance, deps: McpDeps): Promise<void> {
  const { endpoints } = deps.bearer
  const metadataUrl = resourceMetadataUrl(endpoints, 'mcp')
  const node = toNodeHandler(
    createMcpHandler(({ authInfo }) => {
      const actor = authInfo?.extra?.actor as Actor | undefined
      // The route below never reaches the handler without a verified bearer.
      if (actor === undefined) throw new Error('MCP request without a verified actor')
      return buildServer(deps.operations, actor, deps.version)
    }),
  )

  app.get('/.well-known/oauth-protected-resource/mcp', async (_req, reply) => {
    reply.header('cache-control', 'public, max-age=3600')
    return protectedResourceMetadata(endpoints, 'mcp')
  })

  app.route({
    method: ['GET', 'POST', 'DELETE'],
    url: '/mcp',
    handler: async (req, reply) => {
      const verified = await verifyBearer(deps.bearer, req.headers.authorization, 'mcp')
      if (!verified.ok) return sendBearerFailure(reply, verified)
      const { token, actor } = verified
      const auth = {
        token: (req.headers.authorization ?? '').replace(/^Bearer +/i, ''),
        clientId: token.clientId,
        scopes: token.scopes,
        expiresAt: Math.floor(token.expiresAt / 1000),
        resource: new URL(endpoints.resources.mcp),
        resourceMetadataUrl: metadataUrl,
        extra: { actor },
      }
      // Headers set through `reply` (CORS) are written only by reply.send;
      // the SDK answers on the raw response, so hand them over first.
      for (const [name, value] of Object.entries(reply.getHeaders())) {
        if (value !== undefined) reply.raw.setHeader(name, value)
      }
      reply.hijack()
      try {
        await node(Object.assign(req.raw, { auth }), reply.raw, req.body)
      } catch (err) {
        req.log.error({ err }, 'MCP request failed')
        if (!reply.raw.headersSent) reply.raw.writeHead(500, { 'content-type': 'application/json' })
        reply.raw.end(JSON.stringify({ error: 'internal error' }))
      }
    },
  })
}
