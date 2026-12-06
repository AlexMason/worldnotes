// ─── OAuth 2 authorization server ────────────────────────────────────────────
// The app is its own authorization server (issuer = PUBLIC_URL); users sign
// in through the existing OIDC session. Endpoints:
//
//   GET  /.well-known/oauth-authorization-server   RFC 8414 metadata
//   GET  /oauth/authorize                           authorization code + PKCE S256
//   POST /oauth/authorize                           the consent form
//   POST /oauth/token                               authorization_code, refresh_token,
//                                                   client_credentials
//   POST /oauth/revoke                              RFC 7009
//
// Invariants (OAuth 2.1 / RFC 9700 / MCP authorization 2026-07-28):
// - an unknown client or unregistered redirect_uri gets an error PAGE, never
//   a redirect (no open redirector); redirect URIs match exactly, loopback
//   ones on any port;
// - PKCE S256 is mandatory (plain is refused); codes are single-use, 60 s,
//   bound to client, redirect URI, challenge, resource, scopes and grant; a
//   replayed code revokes every token issued from it;
// - refresh tokens rotate on every use; a replayed one revokes its grant;
// - every token is bound to one resource (RFC 8707) = the client's surface;
// - authorization responses carry `iss` (RFC 9207);
// - secrets, codes and tokens are stored as SHA-256 hashes only.

import type { FastifyBaseLogger, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { requireStrictOrigin, open, seal } from '../auth/session'
import { escapeHtml, renderLayout } from '../render/layout'
import type { AppSettings } from '../settings'
import type { OAuthClient, OAuthRepository, OAuthToken } from '../oauth/repository'
import { singleParams } from '../oauth/form-body'
import { isCimdClientId, type CimdFetcher } from '../oauth/cimd'
import { isLoopback, redirectAllowed } from '../oauth/redirect-uris'
import {
  ACCESS_TOKEN_TTL_MS,
  AUTHORIZATION_CODE_TTL_MS,
  PURGE_GRACE_MS,
  REFRESH_TOKEN_TTL_MS,
  SCOPE_READ,
  SCOPE_WRITE,
  SUPPORTED_SCOPES,
  parseScopes,
  roleScopes,
  surfaceOfResource,
  type OAuthEndpoints,
  type Scope,
} from '../oauth/config'
import { hashCredential, matchesHash, newCredential, pkceChallenge } from '../oauth/tokens'

export interface OAuthServerDeps {
  endpoints: OAuthEndpoints
  oauth: OAuthRepository
  cimd: CimdFetcher
  /** Seal the consent form's request (the session secrets). */
  consentSecrets: string[]
  getSettings: () => AppSettings
  authDisabled: boolean
  now: () => number
}

/** What the consent form round-trips, sealed and bound to the signed-in user. */
interface PendingAuthorization {
  exp: number
  sub: string
  clientId: string
  redirectUri: string
  state: string | null
  codeChallenge: string
  resource: string
  scopes: Scope[]
}

const CONSENT_TTL_SECONDS = 600
const SCOPE_LABELS: Record<Scope, string> = {
  [SCOPE_READ]: 'Read pages, search, and list links',
  [SCOPE_WRITE]: 'Create, edit, move and delete pages',
}

/** RFC 6749 §2.3.1 Basic credentials (both parts form-urlencoded); null when malformed. */
function parseBasicCredentials(header: string): { id: string; secret: string } | null {
  const decoded = Buffer.from(header.slice(6).trim(), 'base64').toString('utf8')
  const colon = decoded.indexOf(':')
  if (colon < 0) return null
  const part = (s: string) => decodeURIComponent(s.replace(/\+/g, ' '))
  try {
    return { id: part(decoded.slice(0, colon)), secret: part(decoded.slice(colon + 1)) }
  } catch {
    return null // a malformed %-escape
  }
}

/** Fields of an issued token the grant decides (the rest is minted by `issue`). */
type TokenBase = Omit<OAuthToken, 'tokenHash' | 'kind' | 'expiresAt'>

/** What a grant type decided: tokens to issue, or an RFC 6749 error (400). */
type TokenGrant =
  | { ok: true; base: TokenBase; withRefresh: boolean }
  | { ok: false; error: string; description: string }

type GrantHandler = (
  client: OAuthClient,
  p: Record<string, string>,
  log: FastifyBaseLogger,
) => Promise<TokenGrant>

const refuse = (error: string, description: string): TokenGrant => ({
  ok: false,
  error,
  description,
})

export async function registerOAuthServer(
  app: FastifyInstance,
  deps: OAuthServerDeps,
): Promise<void> {
  const { endpoints, oauth } = deps

  // ── Responses ──────────────────────────────────────────────────────────────

  function page(
    reply: FastifyReply,
    req: FastifyRequest,
    title: string,
    body: string,
    status = 200,
  ) {
    const s = deps.getSettings()
    return (
      reply
        .code(status)
        .header('content-type', 'text/html; charset=utf-8')
        .header('cache-control', 'no-store')
        .header('x-frame-options', 'DENY')
        .header('content-security-policy', "frame-ancestors 'none'")
        // Not `no-referrer`: under it browsers send `Origin: null` on the
        // consent form's POST, which the same-origin check must refuse.
        // `same-origin` still keeps the page URL from the app's redirect target.
        .header('referrer-policy', 'same-origin')
        .send(
          renderLayout({
            title,
            body,
            user: req.user,
            authDisabled: deps.authDisabled,
            searchEnabled: false,
            allPagesEnabled: false,
            siteName: s.siteName,
          }),
        )
    )
  }

  /** The request cannot be answered at the client's redirect URI. */
  function refusePage(reply: FastifyReply, req: FastifyRequest, message: string) {
    return page(
      reply,
      req,
      'Authorization refused',
      `<div class="wn-status"><h1>Authorization refused</h1><p>${escapeHtml(message)}</p></div>`,
      400,
    )
  }

  /** An authorization response at the client's redirect URI (RFC 9207 `iss` always). */
  function redirectBack(
    reply: FastifyReply,
    redirectUri: string,
    state: string | null,
    params: Record<string, string>,
  ) {
    const url = new URL(redirectUri)
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v)
    if (state !== null) url.searchParams.set('state', state)
    url.searchParams.set('iss', endpoints.issuer)
    return reply.header('cache-control', 'no-store').redirect(url.toString(), 302)
  }

  function oauthError(
    reply: FastifyReply,
    status: number,
    error: string,
    description: string,
    basicChallenge = false,
  ) {
    if (basicChallenge) reply.header('www-authenticate', 'Basic realm="oauth"')
    return reply
      .code(status)
      .header('cache-control', 'no-store')
      .header('pragma', 'no-cache')
      .send({ error, error_description: description })
  }

  // ── Clients ────────────────────────────────────────────────────────────────

  /**
   * The client an authorization request names, fetching CIMD metadata as
   * needed. The fetched client is stored only for a signed-in request
   * (`store`); an anonymous one is checked but leaves no row behind.
   */
  async function clientForAuthorization(
    clientId: string,
    store: boolean,
    log: FastifyBaseLogger,
  ): Promise<{ ok: true; client: OAuthClient } | { ok: false; message: string }> {
    let client = await oauth.getClient(clientId)
    if (isCimdClientId(clientId)) {
      if (client?.blockedAt != null) return { ok: false, message: 'This app has been blocked.' }
      if (!client || (client.metadataExpiresAt ?? 0) <= deps.now()) {
        const fetched = await deps.cimd(clientId)
        if (!fetched.ok) {
          log.info({ client: clientId, error: fetched.error }, 'cimd metadata refused')
          return {
            ok: false,
            message: `The app's metadata document was refused: ${fetched.error}.`,
          }
        }
        const metadata = {
          id: clientId,
          name: fetched.doc.name,
          redirectUris: fetched.doc.redirectUris,
          metadataExpiresAt: deps.now() + fetched.doc.maxAgeMs,
        }
        if (store) client = await oauth.upsertCimdClient(metadata)
        else {
          const unsaved: OAuthClient = client ?? {
            id: clientId,
            kind: 'cimd',
            surface: 'mcp',
            name: '',
            role: null,
            secretHash: null,
            redirectUris: [],
            metadataExpiresAt: null,
            blockedAt: null,
            createdAt: deps.now(),
            createdBy: null,
            secretRotatedAt: null,
            lastUsedAt: null,
          }
          client = { ...unsaved, ...metadata }
        }
      }
      return { ok: true, client }
    }
    if (!client) return { ok: false, message: 'Unknown client.' }
    if (client.kind === 'confidential') {
      return { ok: false, message: 'This client signs in with client credentials only.' }
    }
    return { ok: true, client }
  }

  /**
   * Authenticate the client of a token or revocation request:
   * client_secret_basic, client_secret_post, or `none` (public and CIMD).
   */
  async function authenticateClient(
    req: FastifyRequest,
    params: Record<string, string>,
  ): Promise<
    | { ok: true; client: OAuthClient }
    | { ok: false; status: number; error: string; description: string; basic: boolean }
  > {
    let id = params.client_id
    let secret = params.client_secret
    const header = req.headers.authorization
    const basic = typeof header === 'string' && /^basic /i.test(header)
    if (basic) {
      const creds = parseBasicCredentials(header)
      const malformed = (description: string) =>
        ({ ok: false, status: 400, error: 'invalid_request', description, basic }) as const
      if (!creds || secret !== undefined) return malformed('malformed client authentication')
      if (id !== undefined && id !== creds.id) return malformed('client_id mismatch')
      id = creds.id
      secret = creds.secret
    }
    const client = id ? await oauth.getClient(id) : null
    const authenticated =
      client !== null &&
      client.blockedAt === null &&
      (client.kind === 'confidential'
        ? !!secret && client.secretHash !== null && matchesHash(secret, client.secretHash)
        : secret === undefined) // public clients have no secret to present
    if (!authenticated) {
      const method = basic ? 'basic' : secret !== undefined ? 'post' : 'none'
      req.log.info({ client: id ?? null, method }, 'oauth client authentication failed')
      return {
        ok: false,
        status: 401,
        error: 'invalid_client',
        description: 'client authentication failed',
        basic,
      }
    }
    return { ok: true, client }
  }

  // ── Tokens ─────────────────────────────────────────────────────────────────

  async function issue(
    reply: FastifyReply,
    log: FastifyBaseLogger,
    base: TokenBase,
    withRefresh: boolean,
  ) {
    const now = deps.now()
    const access = newCredential('wn_at_')
    const refresh = withRefresh ? newCredential('wn_rt_') : null
    const rows: OAuthToken[] = [
      {
        ...base,
        tokenHash: hashCredential(access),
        kind: 'access',
        expiresAt: now + ACCESS_TOKEN_TTL_MS,
      },
    ]
    if (refresh !== null) {
      rows.push({
        ...base,
        tokenHash: hashCredential(refresh),
        kind: 'refresh',
        expiresAt: now + REFRESH_TOKEN_TTL_MS,
      })
    }
    await oauth.createTokens(rows)
    await oauth.purgeExpired(now - PURGE_GRACE_MS)
    log.info(
      { client: base.clientId, scopes: base.scopes, resource: base.resource, refresh: withRefresh },
      'oauth token issued',
    )
    return reply
      .header('cache-control', 'no-store')
      .header('pragma', 'no-cache')
      .send({
        access_token: access,
        token_type: 'Bearer',
        expires_in: ACCESS_TOKEN_TTL_MS / 1000,
        scope: base.scopes.join(' '),
        ...(refresh !== null ? { refresh_token: refresh } : {}),
      })
  }

  // ── Metadata ───────────────────────────────────────────────────────────────

  app.get('/.well-known/oauth-authorization-server', async (_req, reply) => {
    reply.header('cache-control', 'public, max-age=3600')
    return {
      issuer: endpoints.issuer,
      authorization_endpoint: endpoints.authorizationEndpoint,
      token_endpoint: endpoints.tokenEndpoint,
      revocation_endpoint: endpoints.revocationEndpoint,
      response_types_supported: ['code'],
      response_modes_supported: ['query'],
      grant_types_supported: ['authorization_code', 'refresh_token', 'client_credentials'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none', 'client_secret_basic', 'client_secret_post'],
      revocation_endpoint_auth_methods_supported: [
        'none',
        'client_secret_basic',
        'client_secret_post',
      ],
      scopes_supported: SUPPORTED_SCOPES,
      authorization_response_iss_parameter_supported: true,
      client_id_metadata_document_supported: true,
    }
  })

  // ── Authorization ──────────────────────────────────────────────────────────

  app.get('/oauth/authorize', async (req, reply) => {
    const parsed = singleParams(req.query)
    if (!parsed.ok) return refusePage(reply, req, `The parameter ${parsed.repeated} is repeated.`)
    const q = parsed.params

    // Until the client and redirect URI check out, errors are shown here.
    if (!q.client_id) return refusePage(reply, req, 'The request names no client.')
    const found = await clientForAuthorization(q.client_id, req.user !== null, req.log)
    if (!found.ok) return refusePage(reply, req, found.message)
    const client = found.client
    if (!q.redirect_uri || !redirectAllowed(client.redirectUris, q.redirect_uri)) {
      return refusePage(reply, req, 'The redirect URI is not registered for this client.')
    }
    const state = q.state ?? null
    const back = (error: string, description: string) =>
      redirectBack(reply, q.redirect_uri!, state, { error, error_description: description })

    if (q.response_type !== 'code')
      return back('unsupported_response_type', 'response_type must be code')
    if (!q.code_challenge || q.code_challenge_method !== 'S256') {
      return back('invalid_request', 'PKCE with code_challenge_method=S256 is required')
    }
    if (!/^[A-Za-z0-9_-]{43}$/.test(q.code_challenge)) {
      return back('invalid_request', 'code_challenge must be a base64url SHA-256 digest')
    }
    const surface = q.resource === undefined ? 'mcp' : surfaceOfResource(endpoints, q.resource)
    if (surface === null || surface !== client.surface) {
      return back('invalid_target', 'resource must be this server’s MCP endpoint')
    }
    const scopes = q.scope?.trim() ? parseScopes(q.scope) : [...SUPPORTED_SCOPES]
    if (scopes === null)
      return back('invalid_scope', `supported scopes: ${SUPPORTED_SCOPES.join(' ')}`)

    const user = req.user
    if (!user) {
      return reply.redirect(`/oidc/login?returnTo=${encodeURIComponent(req.url)}`, 302)
    }

    const pending: PendingAuthorization = {
      exp: Math.floor(deps.now() / 1000) + CONSENT_TTL_SECONDS,
      sub: user.sub,
      clientId: client.id,
      redirectUri: q.redirect_uri,
      state,
      codeChallenge: q.code_challenge,
      resource: endpoints.resources.mcp,
      scopes,
    }

    // Remembered consent covering every requested scope: no prompt.
    const grant = await oauth.getGrant(client.id, user.sub)
    if (grant && scopes.every((s) => grant.scopes.includes(s))) {
      return issueCode(reply, pending, grant.id)
    }

    const redirectHost = new URL(q.redirect_uri).host
    const loopbackOnly = client.redirectUris.every((r) => {
      try {
        return isLoopback(new URL(r))
      } catch {
        return false
      }
    })
    const identity = client.kind === 'cimd' ? new URL(client.id).host : null
    const body =
      `<div class="wn-consent">` +
      `<h1>Connect ${escapeHtml(client.name)}?</h1>` +
      `<p><strong>${escapeHtml(client.name)}</strong>` +
      (identity ? ` (identified by <code>${escapeHtml(identity)}</code>)` : '') +
      ` wants to use this wiki as <strong>${escapeHtml(user.name ?? user.email ?? user.sub)}</strong>.</p>` +
      `<p>It will be allowed to:</p><ul>${scopes
        .map((s) => `<li>${escapeHtml(SCOPE_LABELS[s])}</li>`)
        .join('')}</ul>` +
      (scopes.includes(SCOPE_WRITE) && user.role === 'viewer'
        ? `<p>Your account can only read pages, so write requests will be refused.</p>`
        : '') +
      `<p>After you decide, you will be sent to <code>${escapeHtml(redirectHost)}</code>.</p>` +
      (loopbackOnly
        ? `<p class="wn-consent-warning"><strong>Warning:</strong> this app only returns to ` +
          `programs on your own computer. Allow it only if you started the connection yourself.</p>`
        : '') +
      `<form method="post" action="/oauth/authorize">` +
      `<input type="hidden" name="request" value="${escapeHtml(seal(pending, deps.consentSecrets))}">` +
      `<button type="submit" name="decision" value="approve">Allow</button> ` +
      `<button type="submit" name="decision" value="deny">Deny</button>` +
      `</form></div>`
    return page(reply, req, `Connect ${client.name}`, body)
  })

  async function issueCode(reply: FastifyReply, p: PendingAuthorization, grantId: number) {
    const code = newCredential('wn_ac_')
    await oauth.createCode({
      codeHash: hashCredential(code),
      clientId: p.clientId,
      grantId,
      redirectUri: p.redirectUri,
      codeChallenge: p.codeChallenge,
      resource: p.resource,
      scopes: p.scopes,
      expiresAt: deps.now() + AUTHORIZATION_CODE_TTL_MS,
    })
    await oauth.touchGrant(grantId)
    return redirectBack(reply, p.redirectUri, p.state, { code })
  }

  app.post('/oauth/authorize', { preHandler: [requireStrictOrigin] }, async (req, reply) => {
    const parsed = singleParams(req.body)
    if (!parsed.ok) return refusePage(reply, req, `The parameter ${parsed.repeated} is repeated.`)
    const { request, decision } = parsed.params
    const user = req.user
    const pending = request ? open<PendingAuthorization>(request, deps.consentSecrets) : null
    // `open` checks `exp` against the wall clock; the injected clock decides here.
    if (!user || !pending || pending.sub !== user.sub || pending.exp * 1000 <= deps.now()) {
      return refusePage(
        reply,
        req,
        'This approval form expired or belongs to another session. Start again from the app.',
      )
    }
    const client = await oauth.getClient(pending.clientId)
    if (
      !client ||
      client.blockedAt !== null ||
      !redirectAllowed(client.redirectUris, pending.redirectUri)
    ) {
      return refusePage(reply, req, 'This app is no longer allowed to connect.')
    }
    if (decision !== 'approve') {
      return redirectBack(reply, pending.redirectUri, pending.state, {
        error: 'access_denied',
        error_description: 'the user denied the request',
      })
    }
    const grant = await oauth.upsertGrant(client.id, user.sub, pending.scopes)
    req.log.info(
      { client: client.id, sub: user.sub, scopes: pending.scopes },
      'oauth consent granted',
    )
    return issueCode(reply, pending, grant.id)
  })

  // ── Token endpoint ─────────────────────────────────────────────────────────

  /** A `resource` parameter, when present, must name the MCP endpoint. */
  const foreignMcpResource = (resource: string | undefined): TokenGrant | null =>
    resource !== undefined && surfaceOfResource(endpoints, resource) !== 'mcp'
      ? refuse('invalid_target', 'resource must be this server’s MCP endpoint')
      : null

  const redeemCode: GrantHandler = async (client, p, log) => {
    if (client.kind === 'confidential') {
      return refuse('unauthorized_client', 'this client uses client_credentials')
    }
    if (!p.code || !p.redirect_uri || !p.code_verifier) {
      return refuse('invalid_request', 'code, redirect_uri and code_verifier are required')
    }
    const codeHash = hashCredential(p.code)
    const redeemed = await oauth.consumeCode(codeHash)
    if (redeemed.status === 'reused') {
      // A replayed code may be stolen: revoke everything issued from it.
      await oauth.deleteCodeTokens(codeHash)
      log.warn({ client: client.id }, 'authorization code replayed; tokens revoked')
      return refuse('invalid_grant', 'authorization code already used')
    }
    if (redeemed.status === 'missing') return refuse('invalid_grant', 'unknown authorization code')
    const code = redeemed.value
    if (
      code.clientId !== client.id ||
      code.expiresAt <= deps.now() ||
      code.redirectUri !== p.redirect_uri ||
      pkceChallenge(p.code_verifier) !== code.codeChallenge
    ) {
      return refuse('invalid_grant', 'authorization code does not match this request')
    }
    const target = foreignMcpResource(p.resource)
    if (target) return target
    const grant = await oauth.getGrantById(code.grantId)
    if (!grant) return refuse('invalid_grant', 'the consent was revoked')
    await oauth.touchClient(client.id)
    return {
      ok: true,
      withRefresh: true,
      base: {
        clientId: client.id,
        grantId: grant.id,
        codeHash,
        userSub: grant.userSub,
        scopes: code.scopes,
        resource: code.resource,
      },
    }
  }

  const rotateRefresh: GrantHandler = async (client, p, log) => {
    if (!p.refresh_token) return refuse('invalid_request', 'refresh_token is required')
    const redeemed = await oauth.consumeRefreshToken(hashCredential(p.refresh_token))
    if (redeemed.status === 'reused') {
      // Rotation breach: someone holds an old refresh token. Revoke the grant.
      if (redeemed.value.grantId !== null) await oauth.deleteGrant(redeemed.value.grantId)
      log.warn({ client: client.id }, 'refresh token replayed; grant revoked')
      return refuse('invalid_grant', 'refresh token already used')
    }
    if (redeemed.status === 'missing') return refuse('invalid_grant', 'unknown refresh token')
    const old = redeemed.value
    if (old.clientId !== client.id || old.expiresAt <= deps.now() || old.grantId === null) {
      return refuse('invalid_grant', 'refresh token does not match this client')
    }
    const scopes = p.scope?.trim() ? parseScopes(p.scope) : old.scopes
    if (scopes === null || !scopes.every((s) => old.scopes.includes(s))) {
      return refuse('invalid_scope', 'a refresh may narrow scopes, never widen them')
    }
    const target = foreignMcpResource(p.resource)
    if (target) return target
    const grant = await oauth.getGrantById(old.grantId)
    if (!grant) return refuse('invalid_grant', 'the consent was revoked')
    await oauth.touchGrant(grant.id)
    return {
      ok: true,
      withRefresh: true,
      base: {
        clientId: client.id,
        grantId: grant.id,
        codeHash: old.codeHash,
        userSub: grant.userSub,
        scopes,
        resource: old.resource,
      },
    }
  }

  const clientCredentials: GrantHandler = async (client, p) => {
    if (client.kind !== 'confidential' || client.role === null) {
      return refuse('unauthorized_client', 'only machine clients may use client_credentials')
    }
    const surface =
      p.resource === undefined ? client.surface : surfaceOfResource(endpoints, p.resource)
    if (surface !== client.surface) {
      return refuse(
        'invalid_target',
        `this client may only access ${endpoints.resources[client.surface]}`,
      )
    }
    // RFC 6749 §3.3: grant what the client's role allows of what it asked
    // for (clients commonly ask for every advertised scope); the response's
    // `scope` says what was granted. Nothing grantable is an error.
    const allowed = roleScopes(client.role)
    const requested = p.scope?.trim() ? parseScopes(p.scope) : allowed
    const scopes = requested?.filter((s) => allowed.includes(s)) ?? []
    if (scopes.length === 0) {
      return refuse('invalid_scope', `this client may request: ${allowed.join(' ')}`)
    }
    await oauth.touchClient(client.id)
    return {
      ok: true,
      withRefresh: false,
      base: {
        clientId: client.id,
        grantId: null,
        codeHash: null,
        userSub: null,
        scopes,
        resource: endpoints.resources[surface],
      },
    }
  }

  const GRANT_TYPES = new Map<string, GrantHandler>([
    ['authorization_code', redeemCode],
    ['refresh_token', rotateRefresh],
    ['client_credentials', clientCredentials],
  ])

  app.post('/oauth/token', async (req, reply) => {
    const parsed = singleParams(req.body)
    if (!parsed.ok)
      return oauthError(reply, 400, 'invalid_request', `${parsed.repeated} is repeated`)
    const p = parsed.params
    const auth = await authenticateClient(req, p)
    if (!auth.ok) return oauthError(reply, auth.status, auth.error, auth.description, auth.basic)
    const handler = p.grant_type === undefined ? undefined : GRANT_TYPES.get(p.grant_type)
    if (!handler) {
      return oauthError(
        reply,
        400,
        'unsupported_grant_type',
        `supported: ${[...GRANT_TYPES.keys()].join(', ')}`,
      )
    }
    const granted = await handler(auth.client, p, req.log)
    if (!granted.ok) return oauthError(reply, 400, granted.error, granted.description)
    return issue(reply, req.log, granted.base, granted.withRefresh)
  })

  // ── Revocation (RFC 7009) ──────────────────────────────────────────────────

  app.post('/oauth/revoke', async (req, reply) => {
    const parsed = singleParams(req.body)
    if (!parsed.ok)
      return oauthError(reply, 400, 'invalid_request', `${parsed.repeated} is repeated`)
    const auth = await authenticateClient(req, parsed.params)
    if (!auth.ok) return oauthError(reply, auth.status, auth.error, auth.description, auth.basic)
    const raw = parsed.params.token
    if (!raw) return oauthError(reply, 400, 'invalid_request', 'token is required')
    const token = await oauth.findToken(hashCredential(raw))
    // Unknown, foreign or already-invalid tokens: still 200 (RFC 7009 §2.2).
    if (token && token.clientId === auth.client.id) {
      if (token.kind === 'refresh' && token.grantId !== null)
        await oauth.deleteGrantTokens(token.grantId)
      else await oauth.deleteToken(token.tokenHash)
    }
    return reply.header('cache-control', 'no-store').send()
  })
}
