// ─── Client ID Metadata Documents (CIMD) ─────────────────────────────────────
// An MCP client may use an https URL as its client_id; the authorization
// server fetches the JSON document there to learn its name and redirect
// URIs (MCP authorization 2026-07-28, draft-ietf-oauth-client-id-metadata-
// document). The URL is attacker-chosen, so the fetch is an SSRF surface:
//
// - https only, no credentials/fragment, a path is required;
// - the host is resolved once (its own 2 s DNS timeout) and EVERY address
//   must be public; the connection is pinned to the checked address (no
//   DNS-rebinding window), while TLS still verifies the certificate for the
//   hostname;
// - no redirects, a 5 s total deadline, at most 5 KiB of body;
// - the document must name exactly this URL as its client_id.

import type { ClientRequest, IncomingMessage } from 'node:http'
import { Resolver } from 'node:dns/promises'
import { request, type RequestOptions } from 'node:https'
import { BlockList, isIP } from 'node:net'
import { MAX_REDIRECT_URIS, isAcceptableRedirectUri } from './redirect-uris'

const TIMEOUT_MS = 5_000
const DNS_TIMEOUT_MS = 2_000
const MAX_BYTES = 5 * 1024
const MIN_CACHE_MS = 5 * 60_000
const MAX_CACHE_MS = 24 * 3_600_000
const MAX_NAME_LENGTH = 100

export interface CimdDocument {
  clientId: string
  name: string
  redirectUris: string[]
  /** How long the document may be cached (Cache-Control max-age, clamped). */
  maxAgeMs: number
}

export type CimdResult = { ok: true; doc: CimdDocument } | { ok: false; error: string }

export interface ResolvedAddress {
  address: string
  family: 4 | 6
}

export interface CimdResponse {
  status: number
  cacheControl: string | undefined
  body: string
}

/** One GET of `url`, connected to `address` (the TLS name stays `url.hostname`). */
export type CimdTransport = (url: URL, to: ResolvedAddress) => Promise<CimdResponse>

export interface CimdDeps {
  resolve?: (hostname: string) => Promise<ResolvedAddress[]>
  transport?: CimdTransport
}

export type CimdFetcher = (clientId: string) => Promise<CimdResult>

// Special-purpose ranges a public client document never lives in
// (RFC 6890 / IANA special-purpose registries).
const NON_PUBLIC = new BlockList()
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  NON_PUBLIC.addSubnet(net, prefix, 'ipv4')
}
for (const [net, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['64:ff9b::', 96],
  ['100::', 64],
  ['2001:db8::', 32],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const) {
  NON_PUBLIC.addSubnet(net, prefix, 'ipv6')
}

export function isPublicAddress({ address, family }: ResolvedAddress): boolean {
  // IPv4-mapped IPv6 (::ffff:a.b.c.d) is judged as the IPv4 it carries.
  const mapped = family === 6 ? /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address) : null
  if (mapped) return !NON_PUBLIC.check(mapped[1]!, 'ipv4')
  return !NON_PUBLIC.check(address, family === 4 ? 'ipv4' : 'ipv6')
}

/**
 * A and AAAA records through c-ares rather than getaddrinfo: the lookup has
 * its own timeout, and a slow name server holds no libuv pool thread (which
 * file and crypto work share).
 */
async function resolveHost(hostname: string): Promise<ResolvedAddress[]> {
  const resolver = new Resolver({ timeout: DNS_TIMEOUT_MS, tries: 1 })
  const [v4, v6] = await Promise.allSettled([
    resolver.resolve4(hostname),
    resolver.resolve6(hostname),
  ])
  const found: ResolvedAddress[] = [
    ...(v4.status === 'fulfilled'
      ? v4.value.map((address) => ({ address, family: 4 as const }))
      : []),
    ...(v6.status === 'fulfilled'
      ? v6.value.map((address) => ({ address, family: 6 as const }))
      : []),
  ]
  if (found.length === 0) throw new Error('no addresses')
  return found
}

/** The `https.request` shape the transport uses (tests pass `http.request`). */
export type Requester = (
  options: RequestOptions,
  callback: (res: IncomingMessage) => void,
) => ClientRequest

export function createHttpsTransport(
  opts: { request?: Requester; timeoutMs?: number } = {},
): CimdTransport {
  const send = opts.request ?? request
  const timeoutMs = opts.timeoutMs ?? TIMEOUT_MS
  return (url, to) =>
    // Executor form: the server's TS lib predates Promise.withResolvers.
    new Promise<CimdResponse>((resolve, reject) => {
      const req = send(
        {
          host: url.hostname,
          servername: url.hostname,
          port: url.port || 443,
          path: url.pathname + url.search,
          method: 'GET',
          headers: { accept: 'application/json' },
          // Pin the connection to the address that passed the public-IP check.
          lookup: (_host, options, callback) => {
            if ((options as { all?: boolean }).all) {
              ;(callback as (err: null, addrs: { address: string; family: number }[]) => void)(
                null,
                [{ address: to.address, family: to.family }],
              )
            } else callback(null, to.address, to.family)
          },
        },
        (res) => {
          const chunks: Buffer[] = []
          let size = 0
          res.on('data', (chunk: Buffer) => {
            size += chunk.length
            if (size > MAX_BYTES) fail(new Error('metadata document too large'))
            else chunks.push(chunk)
          })
          res.on('end', () => {
            clearTimeout(deadline)
            resolve({
              status: res.statusCode ?? 0,
              cacheControl: res.headers['cache-control'],
              body: Buffer.concat(chunks).toString('utf8'),
            })
          })
          res.on('error', fail)
        },
      )
      // A deadline for the whole exchange: the socket's idle timeout alone
      // would let a server that drips bytes hold the request for hours.
      const deadline = setTimeout(() => fail(new Error('metadata fetch timed out')), timeoutMs)
      function fail(err: Error) {
        clearTimeout(deadline)
        reject(err) // the first settlement wins; later calls are no-ops
        req.destroy()
      }
      req.on('error', fail)
      req.end()
    })
}

/** Cache lifetime from Cache-Control: max-age clamped to [5 min, 24 h]. */
export function cacheLifetime(cacheControl: string | undefined): number {
  const directives = (cacheControl ?? '').toLowerCase()
  if (/\b(no-store|no-cache)\b/.test(directives)) return MIN_CACHE_MS
  const maxAge = /\bmax-age=(\d+)/.exec(directives)
  const ms = maxAge ? Number(maxAge[1]) * 1000 : MIN_CACHE_MS
  return Math.min(MAX_CACHE_MS, Math.max(MIN_CACHE_MS, ms))
}

/** Is `clientId` a CIMD client_id (as opposed to an admin-registered id)? */
export function isCimdClientId(clientId: string): boolean {
  return clientId.startsWith('https://')
}

export function createCimdFetcher(deps: CimdDeps = {}): CimdFetcher {
  const resolve = deps.resolve ?? resolveHost
  const transport = deps.transport ?? createHttpsTransport()

  return async (clientId) => {
    let url: URL
    try {
      url = new URL(clientId)
    } catch {
      return { ok: false, error: 'client_id is not a URL' }
    }
    if (url.protocol !== 'https:') return { ok: false, error: 'client_id must use https' }
    if (url.hash || url.username || url.password) {
      return { ok: false, error: 'client_id must not carry a fragment or credentials' }
    }
    if (url.pathname === '/') return { ok: false, error: 'client_id must have a path' }
    if (isIP(url.hostname.replace(/^\[|\]$/g, ''))) {
      return { ok: false, error: 'client_id must use a host name' }
    }

    let addresses: ResolvedAddress[]
    try {
      addresses = await resolve(url.hostname)
    } catch {
      return { ok: false, error: 'client_id host does not resolve' }
    }
    if (addresses.length === 0 || !addresses.every(isPublicAddress)) {
      return { ok: false, error: 'client_id host is not a public address' }
    }

    let res: CimdResponse
    try {
      res = await transport(url, addresses[0]!)
    } catch (e) {
      return { ok: false, error: `metadata fetch failed: ${(e as Error).message}` }
    }
    if (res.status !== 200) {
      return { ok: false, error: `metadata document answered ${res.status}` }
    }

    let doc: unknown
    try {
      doc = JSON.parse(res.body)
    } catch {
      return { ok: false, error: 'metadata document is not JSON' }
    }
    if (doc === null || typeof doc !== 'object') {
      return { ok: false, error: 'metadata document is not an object' }
    }
    const meta = doc as Record<string, unknown>
    if (meta.client_id !== clientId) {
      return { ok: false, error: 'metadata client_id does not match its URL' }
    }
    const authMethod = meta.token_endpoint_auth_method
    if (authMethod !== undefined && authMethod !== 'none') {
      return {
        ok: false,
        error: 'only public clients (token_endpoint_auth_method none) are supported',
      }
    }
    const redirects = meta.redirect_uris
    if (
      !Array.isArray(redirects) ||
      redirects.length === 0 ||
      redirects.length > MAX_REDIRECT_URIS ||
      !redirects.every(isAcceptableRedirectUri)
    ) {
      return { ok: false, error: 'metadata redirect_uris must list https or loopback URLs' }
    }
    const rawName = typeof meta.client_name === 'string' ? meta.client_name.trim() : ''
    return {
      ok: true,
      doc: {
        clientId,
        name: (rawName || url.hostname).slice(0, MAX_NAME_LENGTH),
        redirectUris: redirects,
        maxAgeMs: cacheLifetime(res.cacheControl),
      },
    }
  }
}
