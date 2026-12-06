// ─── CORS for the bearer-token and OAuth endpoints ──────────────────────────
// Browser-based OAuth/MCP clients call these cross-origin. They carry no
// ambient credential (bearer tokens and client secrets travel in headers or
// bodies the caller sets explicitly), so any origin may call them and
// credentialed CORS is never allowed. Cookie-authenticated routes are not
// listed and keep their same-origin posture.

import type { FastifyInstance } from 'fastify'

const ALLOW_HEADERS =
  'authorization, content-type, if-match, mcp-protocol-version, mcp-session-id, last-event-id'
const EXPOSE_HEADERS = 'etag, www-authenticate, mcp-session-id'

/**
 * `paths`: exact paths, or prefixes ending in `/*`. Preflights get a 204;
 * every response on a listed path is readable from any origin.
 */
export function registerCors(app: FastifyInstance, paths: readonly string[]): void {
  const exact = new Set(paths.filter((p) => !p.endsWith('/*')))
  const prefixes = paths.filter((p) => p.endsWith('/*')).map((p) => p.slice(0, -1))
  const listed = (url: string): boolean => {
    const path = url.split('?', 1)[0]!
    return exact.has(path) || prefixes.some((p) => path.startsWith(p))
  }

  app.addHook('onRequest', async (req, reply) => {
    if (!listed(req.url)) return
    reply.header('access-control-allow-origin', '*')
    reply.header('access-control-expose-headers', EXPOSE_HEADERS)
    if (req.method === 'OPTIONS') {
      return reply
        .code(204)
        .header('access-control-allow-methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS')
        .header('access-control-allow-headers', ALLOW_HEADERS)
        .header('access-control-max-age', '600')
        .send()
    }
  })
}
