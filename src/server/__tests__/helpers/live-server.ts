// ─── A listening app whose PUBLIC_URL is its own origin (MCP over HTTP) ─────

import { createServer } from 'node:net'
import type { FastifyInstance } from 'fastify'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { usersFixture } from './users-fixture'
import { loadConfig, type ServerConfig } from '../../config'
import { buildApp } from '../../app'
import { createMemoryPagesRepository } from '../../db/pages-memory'
import { createMemoryOAuthRepository } from '../../db/oauth-memory'
import type { OAuthRepository } from '../../oauth/repository'

export interface LiveServer {
  app: FastifyInstance
  config: ServerConfig
  origin: string
  oauth: OAuthRepository
  pages: ReturnType<typeof createMemoryPagesRepository>
  close(): Promise<void>
}

async function freePort(): Promise<number> {
  const probe = createServer()
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve))
  const { port } = probe.address() as { port: number }
  await new Promise<void>((resolve) => probe.close(() => resolve()))
  return port
}

export async function startLiveServer(): Promise<LiveServer> {
  const port = await freePort()
  const origin = `http://127.0.0.1:${port}`
  const config = loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: 'postgres://x/y',
    OIDC_ISSUER: 'https://idp.test',
    OIDC_CLIENT_ID: 'wn',
    OIDC_CLIENT_SECRET: 's3cr3t-value-xxxxxxxxxxxxxxxxxxxxxx',
    OIDC_REDIRECT_URL: 'http://localhost:3000/oidc/callback',
    SESSION_SECRETS: 'a'.repeat(32),
    PUBLIC_URL: origin,
  })
  const oauth = createMemoryOAuthRepository()
  const pages = createMemoryPagesRepository()
  const app = await buildApp({
    config,
    pages,
    users: usersFixture({ users: { 'user-1': 'editor', 'viewer-1': 'viewer' } }),
    relyingParty: null,
    oauth,
  })
  await app.listen({ host: '127.0.0.1', port })
  return { app, config, origin, oauth, pages, close: () => app.close() }
}

/** An MCP client sending a fixed bearer token. */
export async function mcpClient(origin: string, token: string): Promise<Client> {
  const client = new Client({ name: 'worldnotes-test', version: '0' })
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
    }),
  )
  return client
}
