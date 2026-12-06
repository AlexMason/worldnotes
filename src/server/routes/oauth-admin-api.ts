// ─── OAuth client & consent administration (admin only) ─────────────────────
// Backs the "OAuth clients" and "MCP connections" sections of /admin.
// Strict Origin like the users API: these endpoints mint credentials. Ids
// travel in the body (CIMD client ids are URLs). Secrets are returned once,
// at creation or rotation, and stored only as hashes.

import type { FastifyInstance, FastifyReply } from 'fastify'
import { z } from 'zod'
import { requireRole, requireStrictOrigin } from '../auth/session'
import type { OAuthClient, OAuthRepository } from '../oauth/repository'
import { hashCredential, newClientId, newCredential } from '../oauth/tokens'
import { isAcceptableRedirectUri } from '../oauth/cimd'

export interface OAuthAdminApiDeps {
  oauth: OAuthRepository
}

const MAX_REDIRECT_URIS = 10

const redirectUri = z
  .string()
  .refine(
    isAcceptableRedirectUri,
    'redirect URIs must be https, or http on localhost / 127.0.0.1 / [::1], without a fragment',
  )

const name = z.string().trim().min(1, 'name is required').max(100, 'name is too long')

const CreateBody = z.discriminatedUnion(
  'type',
  [
    z.object({
      type: z.literal('machine'),
      name,
      surface: z.enum(['api', 'mcp'], { error: "surface must be 'api' or 'mcp'" }),
      role: z.enum(['viewer', 'editor'], { error: "role must be 'viewer' or 'editor'" }),
    }),
    z.object({
      type: z.literal('app'),
      name,
      redirectUris: z
        .array(redirectUri)
        .min(1, 'at least one redirect URI is required')
        .max(MAX_REDIRECT_URIS, `at most ${MAX_REDIRECT_URIS} redirect URIs`),
    }),
  ],
  { error: "type must be 'machine' or 'app'" },
)

const IdBody = z.object({ id: z.string().min(1, 'id is required') })
const BlockBody = IdBody.extend({ blocked: z.boolean({ error: 'blocked must be a boolean' }) })
const GrantBody = z.object({ id: z.number({ error: 'id must be a number' }).int().positive() })

/** A client as admins see it: never the secret hash. */
export function clientView(c: OAuthClient) {
  return {
    id: c.id,
    kind: c.kind,
    surface: c.surface,
    name: c.name,
    role: c.role,
    redirectUris: c.redirectUris,
    createdAt: c.createdAt,
    lastUsedAt: c.lastUsedAt,
    blockedAt: c.blockedAt,
    secretRotatedAt: c.secretRotatedAt,
  }
}

function bad(reply: FastifyReply, error: z.ZodError) {
  return reply.code(400).send({ error: error.issues[0]?.message ?? 'invalid request' })
}

export async function registerOAuthAdminApiRoutes(
  app: FastifyInstance,
  deps: OAuthAdminApiDeps,
): Promise<void> {
  const { oauth } = deps
  const guard = { preHandler: [requireRole('admin'), requireStrictOrigin] }

  app.post('/api/oauth-clients', guard, async (req, reply) => {
    const parsed = CreateBody.safeParse(req.body ?? {})
    if (!parsed.success) return bad(reply, parsed.error)
    const body = parsed.data
    const by = req.user?.sub ?? null
    const secret = body.type === 'machine' ? newCredential('wn_cs_') : null
    const client = await oauth.createClient(
      body.type === 'machine'
        ? {
            id: newClientId(),
            kind: 'confidential',
            surface: body.surface,
            name: body.name,
            role: body.role,
            secretHash: hashCredential(secret!),
            redirectUris: [],
            createdBy: by,
          }
        : {
            id: newClientId(),
            kind: 'public',
            surface: 'mcp',
            name: body.name,
            role: null,
            secretHash: null,
            redirectUris: body.redirectUris,
            createdBy: by,
          },
    )
    req.log.warn(
      { by, client: client.id, kind: client.kind, surface: client.surface },
      'oauth client created',
    )
    return reply
      .code(201)
      .header('cache-control', 'no-store')
      .send({ client: clientView(client), ...(secret !== null ? { secret } : {}) })
  })

  app.post('/api/oauth-clients/rotate', guard, async (req, reply) => {
    const parsed = IdBody.safeParse(req.body ?? {})
    if (!parsed.success) return bad(reply, parsed.error)
    const client = await oauth.getClient(parsed.data.id)
    if (!client) return reply.code(404).send({ error: 'unknown client' })
    if (client.kind !== 'confidential') {
      return reply.code(400).send({ error: 'only machine clients have a secret' })
    }
    const secret = newCredential('wn_cs_')
    await oauth.rotateSecret(client.id, hashCredential(secret))
    req.log.warn({ by: req.user?.sub ?? null, client: client.id }, 'oauth client secret rotated')
    return reply.header('cache-control', 'no-store').send({ secret })
  })

  app.post('/api/oauth-clients/delete', guard, async (req, reply) => {
    const parsed = IdBody.safeParse(req.body ?? {})
    if (!parsed.success) return bad(reply, parsed.error)
    if (!(await oauth.deleteClient(parsed.data.id))) {
      return reply.code(404).send({ error: 'unknown client' })
    }
    req.log.warn({ by: req.user?.sub ?? null, client: parsed.data.id }, 'oauth client deleted')
    return reply.code(204).header('cache-control', 'no-store').send()
  })

  app.post('/api/oauth-clients/block', guard, async (req, reply) => {
    const parsed = BlockBody.safeParse(req.body ?? {})
    if (!parsed.success) return bad(reply, parsed.error)
    const { id, blocked } = parsed.data
    if (!(await oauth.setBlocked(id, blocked))) {
      return reply.code(404).send({ error: 'unknown client' })
    }
    req.log.warn({ by: req.user?.sub ?? null, client: id, blocked }, 'oauth client block changed')
    return reply
      .header('cache-control', 'no-store')
      .send({ client: clientView((await oauth.getClient(id))!) })
  })

  app.post('/api/oauth-grants/revoke', guard, async (req, reply) => {
    const parsed = GrantBody.safeParse(req.body ?? {})
    if (!parsed.success) return bad(reply, parsed.error)
    if (!(await oauth.deleteGrant(parsed.data.id))) {
      return reply.code(404).send({ error: 'unknown connection' })
    }
    req.log.warn({ by: req.user?.sub ?? null, grant: parsed.data.id }, 'oauth grant revoked')
    return reply.code(204).header('cache-control', 'no-store').send()
  })
}
