import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { createServer, request as httpRequest, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import {
  cacheLifetime,
  createCimdFetcher,
  createHttpsTransport,
  isPublicAddress,
  type CimdResponse,
  type ResolvedAddress,
} from '../oauth/cimd'

const ID = 'https://app.example/oauth/client.json'
const PUBLIC_V4: ResolvedAddress = { address: '93.184.216.34', family: 4 }

function doc(over: Record<string, unknown> = {}): string {
  return JSON.stringify({
    client_id: ID,
    client_name: 'Example App',
    redirect_uris: ['https://app.example/cb', 'http://127.0.0.1/callback'],
    token_endpoint_auth_method: 'none',
    ...over,
  })
}

function fetcher(
  response: Partial<CimdResponse> | Error = {},
  addresses: ResolvedAddress[] = [PUBLIC_V4],
) {
  const calls: { url: string; to: ResolvedAddress }[] = []
  const fetch = createCimdFetcher({
    resolve: async () => addresses,
    transport: async (url, to) => {
      calls.push({ url: url.toString(), to })
      if (response instanceof Error) throw response
      return { status: 200, cacheControl: 'max-age=3600', body: doc(), ...response }
    },
  })
  return { fetch, calls }
}

describe('CIMD fetcher', () => {
  it('accepts a valid document, pinned to the resolved public address', async () => {
    const { fetch, calls } = fetcher()
    expect(await fetch(ID)).toEqual({
      ok: true,
      doc: {
        clientId: ID,
        name: 'Example App',
        redirectUris: ['https://app.example/cb', 'http://127.0.0.1/callback'],
        maxAgeMs: 3_600_000,
      },
    })
    expect(calls).toEqual([{ url: ID, to: PUBLIC_V4 }])
  })

  it('falls back to the host name when the document has no client_name', async () => {
    const { fetch } = fetcher({ body: doc({ client_name: undefined }) })
    expect(await fetch(ID)).toMatchObject({ ok: true, doc: { name: 'app.example' } })
  })

  it.each([
    ['plain http', 'http://app.example/client.json'],
    ['a bare origin', 'https://app.example/'],
    ['credentials', 'https://u:p@app.example/client.json'],
    ['a fragment', 'https://app.example/client.json#x'],
    ['an IP literal', 'https://93.184.216.34/client.json'],
    ['garbage', 'not a url'],
  ])('refuses a client_id with %s without fetching', async (_label, id) => {
    const { fetch, calls } = fetcher()
    expect((await fetch(id)).ok).toBe(false)
    expect(calls).toEqual([])
  })

  it.each([
    ['loopback', [{ address: '127.0.0.1', family: 4 }]],
    ['private', [{ address: '10.1.2.3', family: 4 }]],
    ['link-local metadata', [{ address: '169.254.169.254', family: 4 }]],
    ['IPv6 ULA', [{ address: 'fd00::1', family: 6 }]],
    ['IPv4-mapped loopback', [{ address: '::ffff:127.0.0.1', family: 6 }]],
    ['one private among public', [PUBLIC_V4, { address: '192.168.1.1', family: 4 }]],
    ['nothing', []],
  ] as [string, ResolvedAddress[]][])('refuses a host resolving to %s', async (_label, addrs) => {
    const { fetch, calls } = fetcher({}, addrs)
    expect(await fetch(ID)).toMatchObject({
      ok: false,
      error: expect.stringMatching(/public address/),
    })
    expect(calls).toEqual([])
  })

  it('refuses an unresolvable host', async () => {
    const fetch = createCimdFetcher({
      resolve: async () => {
        throw new Error('ENOTFOUND')
      },
      transport: async () => ({ status: 200, cacheControl: undefined, body: doc() }),
    })
    expect(await fetch(ID)).toMatchObject({ ok: false, error: expect.stringMatching(/resolve/) })
  })

  it.each([
    ['a redirect', { status: 302 }, /answered 302/],
    ['a transport failure (timeout, oversize)', new Error('metadata fetch timed out'), /timed out/],
    ['non-JSON', { body: '<html>' }, /not JSON/],
    ['a non-object', { body: '"x"' }, /not an object/],
    [
      'another client_id',
      { body: doc({ client_id: 'https://evil.example/c.json' }) },
      /does not match/,
    ],
    [
      'a confidential auth method',
      { body: doc({ token_endpoint_auth_method: 'private_key_jwt' }) },
      /public clients/,
    ],
    ['no redirect URIs', { body: doc({ redirect_uris: [] }) }, /redirect_uris/],
    [
      'a plain-http remote redirect',
      { body: doc({ redirect_uris: ['http://app.example/cb'] }) },
      /redirect_uris/,
    ],
    [
      'a redirect with a fragment',
      { body: doc({ redirect_uris: ['https://app.example/cb#f'] }) },
      /redirect_uris/,
    ],
  ] as [string, Partial<CimdResponse> | Error, RegExp][])(
    'refuses %s',
    async (_label, response, error) => {
      const { fetch } = fetcher(response)
      expect(await fetch(ID)).toMatchObject({ ok: false, error: expect.stringMatching(error) })
    },
  )

  it('clamps the cache lifetime to 5 minutes – 24 hours', () => {
    expect(cacheLifetime(undefined)).toBe(300_000)
    expect(cacheLifetime('no-store')).toBe(300_000)
    expect(cacheLifetime('public, max-age=60')).toBe(300_000)
    expect(cacheLifetime('max-age=7200')).toBe(7_200_000)
    expect(cacheLifetime('max-age=999999')).toBe(86_400_000)
  })

  it('classifies addresses', () => {
    expect(isPublicAddress(PUBLIC_V4)).toBe(true)
    expect(isPublicAddress({ address: '2606:4700::1111', family: 6 })).toBe(true)
    expect(isPublicAddress({ address: '::1', family: 6 })).toBe(false)
    expect(isPublicAddress({ address: 'fe80::1', family: 6 })).toBe(false)
    expect(isPublicAddress({ address: '::ffff:93.184.216.34', family: 6 })).toBe(true)
    expect(isPublicAddress({ address: '100.64.0.1', family: 4 })).toBe(false)
  })
})

// The real transport over plain HTTP (the `request` function is the only
// difference from production): the deadline, the size cap and the pinning.
describe('CIMD transport', () => {
  let server: Server
  let port: number
  const LOCAL: ResolvedAddress = { address: '127.0.0.1', family: 4 }
  const transport = createHttpsTransport({ request: httpRequest, timeoutMs: 300 })
  // `.invalid` never resolves: reaching the server proves the connection is pinned.
  const url = (path: string) => new URL(`http://metadata.invalid:${port}${path}`)

  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.url === '/big') {
        res.end('x'.repeat(6 * 1024))
      } else if (req.url === '/drip') {
        // Never idle for long, never finished: only a total deadline ends it.
        res.write('{')
        const timer = setInterval(() => res.write(' '), 20)
        res.on('close', () => clearInterval(timer))
      } else {
        res.setHeader('cache-control', 'max-age=600')
        res.end(JSON.stringify({ host: req.headers.host }))
      }
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    port = (server.address() as AddressInfo).port
  })
  afterAll(async () => {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  })

  it('connects to the checked address while naming the requested host', async () => {
    expect(await transport(url('/doc'), LOCAL)).toEqual({
      status: 200,
      cacheControl: 'max-age=600',
      body: JSON.stringify({ host: `metadata.invalid:${port}` }),
    })
  })

  it('gives up on a body over 5 KiB', async () => {
    await expect(transport(url('/big'), LOCAL)).rejects.toThrow('metadata document too large')
  })

  it('gives up at the deadline even while bytes keep arriving', async () => {
    await expect(transport(url('/drip'), LOCAL)).rejects.toThrow('metadata fetch timed out')
  })
})
