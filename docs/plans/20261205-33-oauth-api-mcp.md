---
issue: 33
title: OAuth 2 API and MCP server for pages (parity), with fuzzy weighted search
type: feature
branch: feature/33-oauth-api-mcp
status: filed
created: 2026-12-05
mode: automated
manual_review: local
workspace: in-place
pr: "https://github.com/AlexMason/worldnotes/pull/34"
---

# OAuth 2 API and MCP server for pages (parity), with fuzzy weighted search

Issue: #33 (also closes #22)

## Goal

Scripts, services and AI agents can read and write wiki pages without a browser session. Two programmatic surfaces offer the same page operations with the same semantics:

- **`/api/v1/*`**: an HTTP JSON API for OAuth 2 client-credentials clients.
- **`/mcp`**: an MCP server (protocol 2026-07-28, with a stateless fallback for 2025-era clients) for user-delegated clients (authorization code + PKCE S256) and for machine clients (client credentials).

The worldnotes app is its own authorization server. Users sign in through the existing OIDC session, and opaque tokens are stored hashed in Postgres. Every update, partial edit and delete must name the content hash it was based on, so no write can silently overwrite a concurrent change. Search is fuzzy and ranked, with titles weighted above content, and the site's `/search` and the editor's `/api/pages?q=` use the same ranking. Admins manage OAuth clients and remembered consents in `/admin`.

## Non-goals

- Rate limiting of any endpoint (issue: out of scope). Client secrets are 256-bit random, so guessing them is not a practical attack.
- Media upload or read through the API or MCP.
- Dynamic Client Registration (RFC 7591). It is deprecated in MCP 2026-07-28; CIMD and admin registration cover the clients we need.
- `private_key_jwt` client authentication, DPoP, PAR, token introspection (RFC 7662), and JWT access tokens.
- MCP resources, prompts, sampling and elicitation. The MCP surface is tools only.
- A self-service page where users revoke their own MCP connections (admin UI only, by decision 9).
- Per-page ACLs and admin operations over the API or MCP (settings, users, themes).
- Changing the editor's version-based `If-Match` concurrency or the session API's blank-PUT-deletes behavior. Hash preconditions apply only to `/api/v1` and `/mcp`.
- Fuzzy ranking for the editor's `scope=name` link suggestions. They stay a plain substring match.
- Multi-instance deployment. Token checks, the move lock and the live hub stay single-instance, as documented today.

## Context

Research findings, with paths:

- **Wiring.** `src/server/app.ts` `buildApp` registers route modules as plain `registerX(app, deps)` functions; the SSR catch-all is registered last. `invalidate(slug, change)` (`app.ts:150-168`) is the one post-write hook: it clears the render cache, nav links, live SSE and `deps.onPageWrite`. It is passed only to `registerPageApiRoutes`. The env is a zod `EnvSchema` in `src/server/config.ts`.
- **Session auth.** `src/server/auth/session.ts`:
  - `seal`/`open` use AES-256-GCM, built on `SESSION_SECRETS`.
  - `onRequest` hooks resolve `req.sessionClaims`; `auth/roles.ts` is the single writer of `req.user` (`AuthUser {sub,email?,name?,role}`).
  - Guards: `requireRole`, `requireSameOrigin` (passes when `Origin` is absent) and `requireStrictOrigin`.
  - `AUTH_DISABLED` forces a dev admin `{sub:'dev'}`.
  - `sanitizeReturnTo` (`auth/oidc.ts:44`) accepts app-relative paths that include a query string.
- **Roles.** `src/shared/roles.ts` defines `ROLES = viewer|editor|admin`; `isEditorialRole`. `UsersRepository.get(sub)` returns the current role.
- **Page writes.** `src/server/routes/pages-api.ts`:
  - It derives the title with `pageTitle(content, slug)`, caps content at `MAX_CONTENT_BYTES = 1_000_000`, and refuses blank content on create.
  - Writes to an alias slug answer 409 `{movedTo}`.
  - `putIfMatch` and `deleteIfMatch` are version-based.
  - The page-move flow (`POST /api/page-moves`, lines 314-403) does: `pages.move({validate, rewrite: moveRewriter(homeSlug), title})` → `onWrite(…,'moved')` for every touched slug → `settingsPatchFor` makes the settings follow.
  - `DELETE` is unconditional today.
- **Repository contract.** `src/server/db/repository.ts` (`PagesRepository`) has two implementations: `pages-pg.ts` and `pages-memory.ts`. Pure move helpers live in `db/page-move.ts`. `helpers/move-contract.ts` runs one contract against both implementations; that is the pattern to reuse.
- **Search today.** `list({query, scope})` runs `ILIKE` over slug, title and content, ordered by `updated_at DESC`. Callers: `GET /api/pages`, SSR `/search/*` (`pages-html.ts:456-505`, limit 100, no snippet) and `/all`. Issue #22: `limit=-1` or a repeated `q` gives a 500 (`pages-api.ts:89`, `pages-pg.ts:177`).
- **Links.** `collectLinkSlugs(markdown, plugins, {linkBase})` (`src/core/link-slugs.ts`, DOM-free, cap 500) does a full render and returns the resolved target slugs. Relative links resolve with `wikiLinkBase(pageSlug, homeSlug)` (`src/shared/slug.ts`), so a page's links depend on `homeSlug`. No link index exists.
- **Settings.** `PUT /api/settings` (`routes/settings-api.ts:131`) already reacts to a `homeSlug` change by clearing the cache.
- **Admin UI.** `routes/admin.ts` renders HTML strings; each section uses inline vanilla JS that calls `fetch` on a JSON API guarded by `[requireRole('admin'), requireStrictOrigin]` (model: `users-api.ts`). Users are rendered server-side, with no `GET` API.
- **Migrations.**
  - Files `001`–`007`; the next is `008`. The runner (`db/migrate.ts`) runs each file in one transaction, so no `CONCURRENTLY`.
  - Data migrations in TypeScript follow `db/title-backfill.ts`: an advisory lock plus a marker row in `schema_migrations`, run from `index.ts`.
  - Reserved slug prefixes get an abort guard in the migration, as `004_media.sql` does.
- **Postgres** is version 16 everywhere (compose, CI, dev on port 54432) and connects as a superuser; `pg_trgm` is a trusted extension. Verified on the local PG 16.11:
  - A `STORED` generated column `setweight(to_tsvector('english',title),'A') || setweight(to_tsvector('english',content),'B')` with GIN works.
  - `pg_trgm` `<%` with GIN `gin_trgm_ops` on title, slug and content works.
  - `ts_headline` works.
  - `encode(sha256(convert_to(content,'UTF8')),'hex')` equals Node's `createHash('sha256').update(s,'utf8')`.
  - The query `old godz` found the title "Old Gods" (word_similarity 0.78) and, with the content trigram term, the body text "old gods".
- **MCP SDK v2** (verified by installing and running a probe on Fastify 5): `@modelcontextprotocol/server@2.4.0` (`McpServer`, `createMcpHandler(factory)`, `requireScopes`), `@modelcontextprotocol/node@2.1.2` (`toNodeHandler`), `@modelcontextprotocol/client@2.4.0` (`Client`, `StreamableHTTPClientTransport`, `ClientCredentialsProvider`). This pattern works:

  ```ts
  app.all('/mcp', async (req, reply) => {
    reply.hijack()
    await node(Object.assign(req.raw, { auth }), reply.raw, req.body)
  })
  ```

  The factory gets `{authInfo}`, tools read `ctx.http.authInfo`, and `AuthInfo.expiresAt` must be set. The SDK verifies no tokens; its authorization-server helpers are deprecated. It needs zod ≥ 4.2; the repo has 4.6.
- **Spec requirements** (MCP authorization 2026-07-28, ext `io.modelcontextprotocol/oauth-client-credentials`):
  - RFC 9728 protected-resource metadata with `authorization_servers`.
  - A 401 with `WWW-Authenticate: Bearer resource_metadata=…, scope=…`.
  - RFC 8414 metadata including `code_challenge_methods_supported:["S256"]`.
  - CIMD (`client_id_metadata_document_supported`, `"none"` auth method).
  - RFC 8707 `resource` plus an audience check.
  - RFC 9207 `iss`.
  - A 403 `insufficient_scope` step-up.
  - Rotated refresh tokens for public clients.
  - Exact redirect matching, port-agnostic for loopback.
  - No tokens in the query string.
- **Claude as a client:**
  - It uses CIMD only when metadata has both `client_id_metadata_document_supported:true` and `"none"` among the auth methods.
  - It uses only the first `authorization_servers` entry.
  - It does not support `client_credentials`.
  - Its redirect URIs: `https://claude.ai/api/mcp/auth_callback`; Claude Code uses loopback `http://localhost:<port>/callback`.
- **Tests** live in `src/server/__tests__/`, using `buildApp` + `app.inject` with memory repositories and a sealed session cookie (`pages-api.test.ts` pattern). The pg suites are gated on `WN_TEST_PG_URL`. Coverage is 80% (`app.ts` and `index.ts` excluded).

## Decisions

| # | Decision | Alternative considered | Reason |
| - | -------- | ---------------------- | ------ |
| 1 | The authorization server is built into the app (Fastify routes) and issues opaque tokens that are stored as SHA-256 hashes in Postgres | node-oidc-provider (Koa inside Fastify, a hand-written adapter for ~10 models, an interaction bridge, experimental CIMD); delegating to the upstream IdP (needs experimental features and cannot drive the admin UI or the per-surface scoping) | One stack, immediate revocation, and every security requirement is pinned by its own test |
| 2 | User-delegated clients register through **CIMD** or **admin registration** (public client, exact redirect URIs). No DCR | Also supporting DCR | DCR is deprecated and is an open-registration surface; Claude uses CIMD |
| 3 | Access tokens live 1 h. User-delegated grants get a refresh token that rotates on every use, with a 30-day sliding lifetime; reusing an old refresh token revokes the whole grant. Client credentials: 1 h, no refresh token. **Consent is remembered** per (user, client) until revoked; a request for scopes beyond the remembered ones shows consent again | Consent on every authorization | User choice |
| 4 | Blank content on API/MCP update or partial edit is **rejected (400)**. Delete is always an explicit operation | Keep the session API's "blank PUT deletes" | Deletion of an agent's page must be explicit and hash-guarded |
| 5 | Backlinks come from a **`page_links` table** written in the same transaction as every page write and move. It is backfilled once, and the old and new home pages are recomputed when `homeSlug` changes | Scanning and rendering every page per request | O(1) reads; text search cannot resolve relative links or wiki-title folding |
| 6 | **Hybrid search.** Full-text search (stemmed; title weight A, content B) plus `pg_trgm` word similarity on title, slug **and content**. `score = ts_rank_cd + 2·word_similarity(q,title) + word_similarity(q,slug) + 0.5·word_similarity(q,content)`. GIN indexes on the tsvector and the trigram columns | Trigram only (no stemming); full-text only (no typo tolerance); the "trigram content fallback only on zero results" variant first discussed | The probe showed the fallback variant misses a content-only typo when some title also matches, so content trigram matching is always part of the query (deviates from the interview option text, same intent) |
| 7 | Search results carry a plain-text snippet (`ts_headline` with sentinel delimiters). `/search` shows it escaped, with `<mark>`. The editor's `GET /api/pages?q=` uses the same ranking; `scope=name` stays a substring match. `q`/`limit` are validated with zod (fixes #22, closed by this PR) | No snippets; leaving `/api/pages?q=` on ILIKE | User choice |
| 8 | Scopes are `pages:read` and `pages:write` (write implies read). A request passes only if **both** the token's scope **and** the role allow it. User-delegated tokens re-read the user's role on every request. Client-credentials clients are assigned `viewer` or `editor`. `updated_by` is the user's sub, or `client:<client_id>` for client credentials | Scopes alone; a role snapshot at issuance | A demotion takes effect immediately; admin-only operations do not exist on these surfaces |
| 9 | Remembered consents (grants) are listed and revoked **only in the admin UI** | Also a `/account/connections` page | User choice |
| 10 | The token API is new and lives at **`/api/v1/*`** (bearer only; cookies are ignored). MCP is at **`/mcp`**; the authorization server at `/oauth/*` plus `/.well-known/*`. **`PUBLIC_URL`** is the issuer and resource base; without it these routes are not registered. CORS `*` without credentials on the bearer, metadata, token and revoke endpoints. The cookie-based `/api/pages*` is unchanged | Accepting bearer tokens on the existing `/api/pages*` | Avoids mixing two auth models and two precondition types on one route |
| 11 | Every OAuth client is pinned to **one surface** (`api` or `mcp`). The token's `resource` must equal that surface's resource URI (`invalid_target` otherwise). The API accepts **client credentials only**; MCP accepts both grant types. CIMD and admin-registered public clients are always `mcp` | — | Issue requirement |
| 12 | The content hash is **SHA-256 hex of the UTF-8 content**, stored in a new `pages.content_hash` column that the repository computes on every write (migration backfill in SQL). `/api/v1` exposes it as `ETag: "<hash>"` and requires `If-Match: "<hash>"`; MCP tools take `baseHash` | A version-number precondition; a generated column | The issue requires a content hash. `convert_to` is not IMMUTABLE, so it cannot be a generated column. The ETag/If-Match pair is idiomatic HTTP |
| 13 | Hash preconditions are required on update, partial edit and **delete** (decision from the issue). **Move requires none**, matching `/api/page-moves` | A hash on move too | The issue lists update, partial and delete; a move does not depend on content |
| 14 | Partial edits. `append {text}` adds `text`, inserting one `\n` first when the content does not already end in a newline. `replace {find, replace}` requires `find` to occur **exactly once** (0 → `not_found`, >1 → `ambiguous` with the count); `replace` may be empty. The result obeys the blank-content (400) and size (413) rules | Regex replacement; a range/offset patch | Exact spans are deterministic for agents and cannot partially apply |
| 15 | Reads of a former slug **resolve transparently** and report `redirectedFrom`. Writes to a former slug answer 409 `{movedTo}` (same as the session API) | A 301 for HTTP and an error for MCP | Parity: MCP has no redirect, and agents should get the page |
| 16 | Listing is one operation: `list_pages {prefix?, depth?, cursor?, limit?}`, in slug order with keyset cursors (limit 1–500, default 100). `prefix` gives the subtree; `depth=1` gives direct children only | Separate list and children operations | A single shape on both surfaces; stable paging under concurrent writes |
| 17 | One shared **operations layer** (`src/server/pages/operations.ts`): zod input schemas plus typed result unions. `/api/v1` and `/mcp` are thin adapters over it, and a parity test runs the same scenario table on both | Separate implementations per surface | Parity by construction |
| 18 | All page writes (session API, v1, MCP, moves) go through one **`PageService`** (`src/server/pages/page-service.ts`) that owns title derivation, link extraction, size/blank rules and the `onWrite` invalidation. The session routes are migrated to it with no change in behavior | Duplicating the write logic in the new adapters | Keeps the cache, SSE and link index consistent whichever surface writes |
| 19 | Reserve `oauth` and `mcp` as first slug segments. The migration aborts when pages or aliases already use them (pattern of `004_media.sql`) | — | These routes would otherwise shadow existing pages |
| 20 | CIMD fetch rules: HTTPS only; DNS-resolve and refuse loopback, private, link-local, ULA and unspecified addresses, then connect to the resolved IP (no rebinding); no redirects; 5 s timeout; ≤ 5 KiB; `client_id` must equal the URL exactly; cached per `Cache-Control`, clamped to 5 min–24 h. The consent page shows the redirect host and warns when only loopback redirects are registered. Admins can **block** a CIMD client (persisted; authorize refuses it) | An allowlist of hosts | Spec MUSTs and SHOULDs; open registration is safe behind remembered user consent plus admin blocking |
| 21 | The client-secret format is `wn_cs_` + 32 random bytes (base64url), shown once and stored as SHA-256. Rotating invalidates the old secret and that client's live tokens immediately. Token formats are `wn_at_`/`wn_rt_` | A grace period on rotation | Boring and safe; the prefixes help secret scanning |
| 22 | The token endpoint accepts `client_secret_basic` and `client_secret_post` for confidential clients, and `none` for public and CIMD clients. Form bodies are parsed by a small `application/x-www-form-urlencoded` parser that rejects duplicate parameters | Adding `@fastify/formbody` | RFC 6749 forbids repeated parameters; a few lines replace a dependency |
| 23 | New runtime dependencies: `@modelcontextprotocol/server`, `@modelcontextprotocol/node`. Dev dependency: `@modelcontextprotocol/client` (e2e) | The v1 monolithic `@modelcontextprotocol/sdk` | v2 is the stable line for 2026-07-28 |

## Design

### Module layout

```
src/server/pages/
  content-hash.ts      contentHash(content): sha256 hex (node:crypto)
  page-service.ts      createPageService({pages, getSettings, updateSettings, onWrite})
  operations.ts        zod schemas + operations used by /api/v1 and /mcp
src/server/oauth/
  config.ts            resource URIs, scopes, TTLs derived from PUBLIC_URL
  tokens.ts            random token/secret generation, sha256, constant-time compare
  repository.ts        OAuthRepository interface (+ oauth-pg.ts, oauth-memory.ts in db/)
  cimd.ts              CIMD fetcher (SSRF-guarded, injectable resolver/fetch)
  bearer.ts            verifyBearer → PageActor; challenge builders; requireBearer(surface, scope)
  cors.ts              CORS hook for bearer/metadata endpoints
  form-body.ts         urlencoded parser (rejects duplicate params)
src/server/routes/
  oauth-as.ts          /.well-known/oauth-authorization-server, /oauth/authorize (GET+POST consent), /oauth/token, /oauth/revoke
  oauth-admin-api.ts   admin JSON APIs for clients and grants
  api-v1.ts            /api/v1 adapter + /.well-known/oauth-protected-resource/api/v1
  mcp.ts               /mcp adapter + /.well-known/oauth-protected-resource/mcp
src/server/db/
  link-backfill.ts     one-shot page_links backfill (title-backfill pattern)
migrations/
  008_content_hash.sql
  009_page_links.sql
  010_search.sql
  011_oauth.sql
```

### Data

```sql
-- 008
ALTER TABLE pages ADD COLUMN content_hash TEXT;
UPDATE pages SET content_hash = encode(sha256(convert_to(content,'UTF8')),'hex');
ALTER TABLE pages ALTER COLUMN content_hash SET NOT NULL;

-- 009
CREATE TABLE page_links (
  source_id   BIGINT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  target_slug TEXT   NOT NULL,           -- resolved slug; may not exist (yet)
  PRIMARY KEY (source_id, target_slug)
);
CREATE INDEX page_links_target_idx ON page_links (target_slug);

-- 010
CREATE EXTENSION IF NOT EXISTS pg_trgm;
ALTER TABLE pages ADD COLUMN search tsvector GENERATED ALWAYS AS
  (setweight(to_tsvector('english', title), 'A') || setweight(to_tsvector('english', content), 'B')) STORED;
CREATE INDEX pages_search_idx        ON pages USING gin (search);
CREATE INDEX pages_title_trgm_idx    ON pages USING gin (title gin_trgm_ops);
CREATE INDEX pages_slug_trgm_idx     ON pages USING gin (slug gin_trgm_ops);
CREATE INDEX pages_content_trgm_idx  ON pages USING gin (content gin_trgm_ops);

-- 011 (abort guard first: pages/aliases under oauth/ or mcp/)
CREATE TABLE oauth_clients (
  id            TEXT PRIMARY KEY,         -- 'wnc_…' (admin) or the CIMD URL
  kind          TEXT NOT NULL CHECK (kind IN ('confidential','public','cimd')),
  surface       TEXT NOT NULL CHECK (surface IN ('api','mcp')),
  name          TEXT NOT NULL,
  role          TEXT CHECK (role IN ('viewer','editor')),           -- confidential only
  secret_hash   TEXT,                                               -- confidential only
  redirect_uris TEXT[] NOT NULL DEFAULT '{}',
  metadata_expires_at TIMESTAMPTZ,                                  -- cimd cache
  blocked_at    TIMESTAMPTZ,                                        -- cimd block
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(), created_by TEXT,
  secret_rotated_at TIMESTAMPTZ, last_used_at TIMESTAMPTZ,
  CHECK ((kind = 'confidential') = (secret_hash IS NOT NULL AND role IS NOT NULL)),
  CHECK (kind = 'confidential' OR surface = 'mcp')
);
CREATE TABLE oauth_grants (               -- remembered consent + refresh family
  id         BIGSERIAL PRIMARY KEY,
  client_id  TEXT NOT NULL REFERENCES oauth_clients(id) ON DELETE CASCADE,
  user_sub   TEXT NOT NULL,
  scopes     TEXT[] NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), last_used_at TIMESTAMPTZ,
  UNIQUE (client_id, user_sub)
);
CREATE TABLE oauth_codes (
  code_hash TEXT PRIMARY KEY, client_id TEXT NOT NULL REFERENCES oauth_clients(id) ON DELETE CASCADE,
  grant_id BIGINT NOT NULL REFERENCES oauth_grants(id) ON DELETE CASCADE,
  redirect_uri TEXT NOT NULL, code_challenge TEXT NOT NULL, resource TEXT NOT NULL,
  scopes TEXT[] NOT NULL, expires_at TIMESTAMPTZ NOT NULL, consumed_at TIMESTAMPTZ
);
CREATE TABLE oauth_tokens (
  token_hash TEXT PRIMARY KEY,
  kind       TEXT NOT NULL CHECK (kind IN ('access','refresh')),
  client_id  TEXT NOT NULL REFERENCES oauth_clients(id) ON DELETE CASCADE,
  grant_id   BIGINT REFERENCES oauth_grants(id) ON DELETE CASCADE,   -- null = client credentials
  code_hash  TEXT,                                                    -- issuing code (reuse → revoke)
  user_sub   TEXT, scopes TEXT[] NOT NULL, resource TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL, consumed_at TIMESTAMPTZ,           -- refresh rotation
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX oauth_tokens_expires_idx ON oauth_tokens (expires_at);
CREATE INDEX oauth_tokens_grant_idx   ON oauth_tokens (grant_id);
```

Expired codes and tokens are deleted on every successful token issuance (`DELETE … WHERE expires_at < now() - interval '1 day'`, indexed).

### Repository changes (both implementations, one contract suite)

- `PageRecord.contentHash: string`. Every write computes it with `contentHash()`, including rows rewritten by a move.
- Write inputs gain `links: string[]` (`create`, `put`, `putIfMatch`, `putIfHash`). The repository replaces the page's `page_links` rows in the same transaction (`DELETE` + bulk `INSERT … unnest`).
- New `putIfHash(slug, input, hash): PutResult` and `deleteIfHash(slug, hash): DeleteResult`. Conflict results carry `current: {version, updatedAt, contentHash}`.
- `MoveInput` gains `links(slug, content): string[]`. The move recomputes links for every moved row and every rewritten row (a relative link's target changes with its base, even when the text is unchanged), using the **post-move home slug**, the same base `moveRewriter` uses.
- `search({query, limit}): SearchHit[]`, where `SearchHit = {slug,title,updatedAt,score,snippet}`. The Postgres query:

  ```sql
  WITH q AS (SELECT websearch_to_tsquery('english', $1) AS tsq)
  SELECT slug, title, updated_at, score,
         ts_headline('english', content, q.tsq,
           'StartSel=\x01,StopSel=\x02,MaxFragments=1,MaxWords=24,MinWords=8') AS snippet
    FROM (SELECT p.*, ts_rank_cd(p.search, q.tsq) + 2*word_similarity($1,p.title)
                 + word_similarity($1,p.slug) + 0.5*word_similarity($1,p.content) AS score
            FROM pages p, q
           WHERE p.search @@ q.tsq OR $1 <% p.title OR $1 <% p.slug OR $1 <% p.content
           ORDER BY score DESC, p.updated_at DESC LIMIT $2) p, q
  ```

  `ts_headline` runs only on the limited rows. When the full-text query is empty (stop words only), `ts_headline` falls back to the first words; the snippet is then the first 24 words of the content. The memory implementation is a port of `pg_trgm` word similarity (same 0.6 threshold) plus a case-insensitive word-prefix match standing in for stemming, with the same weights; its snippet is a window around the first hit. The contract suite pins:
  - a title hit outranks a content-only hit;
  - a one-letter typo in a title word matches;
  - a typo in a content word matches;
  - a plural/singular variant matches;
  - no match returns `[]`;
  - `limit` is respected;
  - `%`/`_` are literal.
- `list({prefix?, depth?, after?, limit})` returns slug-ordered results; the keyset is `slug > after`; `prefix` matches `slug = prefix OR slug LIKE prefix || '/%'`, safe because the slug charset has no `%`, `_` or `\`. `depth` counts segments below the prefix. The old `list({query, scope})` keeps only `scope:'name'` as `suggest({query, limit})`, and the index/`/all` callers move to `list({limit})`.
- `outgoingLinks(slug): {slug, exists}[]`. `backlinks(slug): {slug,title}[]` selects sources whose `target_slug` is the slug **or any alias of it**, ordered by slug.
- `relinkPages(slugs, links)`: used by the `homeSlug` change and the backfill.

### PageService (`src/server/pages/page-service.ts`)

Each method takes a `PageActor = {by: string|null}` and returns typed results. The session routes and the operations layer call it; nothing else calls repository write methods.

- `create(slug, content, actor)`: blank → `invalid`, >1 MB → `too_large`, alias → `moved`, exists → `exists`. On success it calls `onWrite(slug,'created')`.
- `updateIfVersion` / `deleteIfVersion` (session) and `updateIfHash` / `deleteIfHash` (v1/MCP). Titles are derived, links collected with `collectLinkSlugs(content, defaultPlugins, {linkBase: wikiLinkBase(slug, homeSlug)})`, and `onWrite` reports `'updated'|'retitled'|'deleted'`.
- `move(from, to, actor)`: the current `/api/page-moves` logic (validation, fold, rewrite, `onWrite` for touched slugs, settings following) moved here unchanged.
- `reindexHome(prevHome, nextHome)`: called by `settings-api.ts` when `homeSlug` changes.

`deleteUnconditional` stays for the session `DELETE /api/pages/*` (behavior unchanged).

### Operations layer (`src/server/pages/operations.ts`)

```ts
type Actor = { by: string; role: Role; scopes: ReadonlySet<'pages:read'|'pages:write'> }
type OpError =
  | { code: 'invalid'; message: string }            // 400
  | { code: 'forbidden'; needed: 'pages:read'|'pages:write' }   // 403 insufficient_scope / role
  | { code: 'not_found' }                           // 404
  | { code: 'precondition_required' }               // 428 (missing hash)
  | { code: 'conflict'; current: { hash: string; version: number; updatedAt: number } } // 409
  | { code: 'moved'; movedTo: string }              // 409
  | { code: 'exists' }                              // 409
  | { code: 'busy' }                                // 409 (move in progress)
  | { code: 'taken'; slug: string }                 // 409
  | { code: 'edit_not_applicable'; reason: 'not_found'|'ambiguous'; count?: number } // 422
  | { code: 'too_large' }                           // 413
```

Operations, all validated by zod:

| Operation | Input | Output |
| --- | --- | --- |
| `getPage` | `{slug}` | `{slug,title,content,hash,version,updatedAt,updatedBy,redirectedFrom?}` |
| `listPages` | `{prefix?,depth?,cursor?,limit?}` | `{pages:[{slug,title,updatedAt}], nextCursor}` |
| `searchPages` | `{query (1–200 chars), limit? 1–50 (20)}` | `{results:[{slug,title,updatedAt,score,snippet}]}` (sentinels stripped) |
| `getPageLinks` | `{slug}` | `{outgoing:[{slug,exists}], backlinks:[{slug,title}]}` |
| `createPage` | `{slug, content}` | the page |
| `updatePage` | `{slug, content, baseHash}` | the page |
| `editPage` | `{slug, baseHash, edit: {op:'append',text} \| {op:'replace',find,replace}}` | the page |
| `deletePage` | `{slug, baseHash}` | `{deleted: slug}` |
| `movePage` | `{from, to}` | `{moved, rewritten, settings}` |

Authorization runs first in each operation. Reads need effective `pages:read`; writes need `pages:write` **and** `isEditorialRole(role)`. Otherwise the result is `forbidden`.

### Authorization server (`routes/oauth-as.ts`)

- **`GET /.well-known/oauth-authorization-server`** returns:
  - `issuer = PUBLIC_URL`;
  - `authorization_endpoint`, `token_endpoint`, `revocation_endpoint`;
  - `response_types_supported:["code"]`;
  - `grant_types_supported:["authorization_code","refresh_token","client_credentials"]`;
  - `code_challenge_methods_supported:["S256"]`;
  - `token_endpoint_auth_methods_supported:["none","client_secret_basic","client_secret_post"]`;
  - `scopes_supported:["pages:read","pages:write"]`;
  - `authorization_response_iss_parameter_supported:true`;
  - `client_id_metadata_document_supported:true`.
- **`GET /oauth/authorize`**. Validation happens in this order:
  1. Resolve the client (CIMD fetch when `client_id` is an https URL).
  2. Exact `redirect_uri` match (loopback: any port).

  An unknown or blocked client or a bad redirect gets an **HTML error page, never a redirect**. After that, these are redirected back as errors with `iss` and `state`:
  - `response_type=code`;
  - `code_challenge_method=S256` with a challenge present (`plain` is refused);
  - `resource` equals the MCP resource (defaults to it when absent);
  - the scope ⊆ supported (default `pages:read pages:write`);
  - the client surface is `mcp`.

  A request with no session redirects to `/oidc/login?returnTo=<this request>`. When `AUTH_DISABLED`, the dev admin is used. If a remembered grant covers the requested scopes, a code is issued immediately. Otherwise a consent page is rendered: client name, redirect host, a loopback-only warning, requested scopes, and a note when the user is a viewer (writes will be refused). The page sends `Cache-Control: no-store`, `X-Frame-Options: DENY` and `Content-Security-Policy: frame-ancestors 'none'`.
- **`POST /oauth/authorize`** (the consent form) requires `requireStrictOrigin` plus a sealed `request` field: `seal({params, sub, exp: now+600})` with the session secrets, bound to the session's sub. Approve upserts the grant (the scope union), issues a code (60 s, single use, bound to client, redirect URI, challenge, resource, scopes and grant), and redirects with `code`, `state` and `iss`. Deny redirects with `error=access_denied`.
- **`POST /oauth/token`** (form body; `Cache-Control: no-store`):
  - **`authorization_code`:** the client is authenticated (public: `none`), the code exists and is unconsumed and unexpired, and `redirect_uri` matches. `S256(code_verifier) == challenge`, and a `code_verifier` without a stored challenge is refused. `resource` must equal the code's. **Reusing a code** revokes every token whose `code_hash` matches and answers `invalid_grant`. Issues an access token plus a refresh token.
  - **`refresh_token`:** the token belongs to the client and is unexpired. If it is already consumed, the **whole grant is revoked** (`invalid_grant`). Otherwise it is marked consumed and a new pair is issued; the refresh expiry slides +30 days. Scopes may narrow, never widen.
  - **`client_credentials`:** confidential clients only. The secret is checked in constant time via the SHA-256 hash. `resource` defaults to the client's surface resource and must equal it (`invalid_target`). Scopes default to what the client's role allows. Issues an access token only.
  - Errors use RFC 6749 JSON (`invalid_request`, `invalid_client` (401 with `WWW-Authenticate: Basic` when Basic auth was used), `invalid_grant`, `unauthorized_client`, `unsupported_grant_type`, `invalid_scope`, `invalid_target`).
- **`POST /oauth/revoke`** (RFC 7009): revokes an access or refresh token belonging to the authenticated client. Revoking a refresh token revokes its grant's tokens (the consent stays). It always returns 200.

### Resource servers

`verifyBearer(req, surface)`:
1. `Authorization: Bearer` only.
2. Look up `sha256(token)` as an access token.
3. Check it is unexpired.
4. Check the client exists and is not blocked.
5. Check `resource === resourceFor(surface)`.
6. Resolve the actor. A user token takes the current `users.get(sub).role` (missing → reject), or the dev admin when auth is disabled. Client credentials: the client's role, `by = client:<id>`.

Failures:
- **401** with `WWW-Authenticate: Bearer resource_metadata="<PUBLIC_URL>/.well-known/oauth-protected-resource/<path>", scope="pages:read pages:write"` and `error="invalid_token"` when a token was presented.
- **403** `insufficient_scope` with the scope needed (from `OpError.forbidden`). For MCP this runs before the SDK through a per-tool `scopeChallenge` that uses the same scope table.

Protected-resource metadata at `/.well-known/oauth-protected-resource/api/v1` and `/.well-known/oauth-protected-resource/mcp` (path-aware): `{resource, authorization_servers:[PUBLIC_URL], scopes_supported, bearer_methods_supported:["header"]}`.

**`/api/v1`** (session cookies are never consulted; the bearer actor is used even if `req.user` is set):

| Verb | Path | Operation | Notes |
| --- | --- | --- | --- |
| GET | `/api/v1/pages?prefix=&depth=&cursor=&limit=` | listPages | |
| GET | `/api/v1/search?q=&limit=` | searchPages | |
| GET | `/api/v1/pages/{slug}` | getPage | `ETag: "<hash>"` |
| GET | `/api/v1/links/{slug}` | getPageLinks | outside the `/pages/*` wildcard |
| POST | `/api/v1/pages` | createPage | 201 + ETag |
| PUT | `/api/v1/pages/{slug}` | updatePage | `If-Match: "<hash>"` |
| PATCH | `/api/v1/pages/{slug}` | editPage | `If-Match`; body is the `edit` object |
| DELETE | `/api/v1/pages/{slug}` | deletePage | `If-Match`; 204 |
| POST | `/api/v1/moves` | movePage | |

Every response has `Cache-Control: no-store`. Error bodies are `{error: <code>, …fields}`, with the status taken from the `OpError` table.

**`/mcp`**: `createMcpHandler(({authInfo}) => buildMcpServer(actorFrom(authInfo)))` mounted with `toNodeHandler` and `reply.hijack()`. Tools:
- `list_pages`, `search_pages`, `get_page`, `get_page_links` (`readOnlyHint`);
- `create_page`, `update_page`, `edit_page`, `move_page`;
- `delete_page` (`destructiveHint`).

Each tool's input schema is the operation's zod schema. Success returns `structuredContent` (plus a JSON text block). An `OpError` returns `isError:true` with `structuredContent: {error: code, …}`, so both surfaces report identical error codes. `AuthInfo.expiresAt` comes from the token row. The server advertises the `io.modelcontextprotocol/oauth-client-credentials` extension. The 2025-era stateless fallback stays on (the default).

**CORS** (`oauth/cors.ts`, an `onRequest` hook) applies to `/api/v1/*`, `/mcp`, `/.well-known/oauth-*`, `/oauth/token` and `/oauth/revoke`. Every response gets `Access-Control-Allow-Origin: *`. Preflight `OPTIONS` returns 204 with `Allow-Methods`, `Allow-Headers: authorization, content-type, if-match, mcp-protocol-version, mcp-session-id, last-event-id` and `Expose-Headers: etag, www-authenticate, mcp-session-id`. No credentials.

### Admin UI (`routes/admin.ts` + `routes/oauth-admin-api.ts`)

`/admin` gains two server-rendered sections after Users:

- **OAuth clients.** A table: name, id, type (Machine / MCP app / MCP app via CIMD), surface, role, created, last used, and actions.
  - The create form: name; type (Machine | MCP app); for Machine, surface (API | MCP) and role (viewer | editor); for MCP app, redirect URIs one per line.
  - Creating a machine client shows its secret **once** in a dismissible panel. Rotate shows the new secret once.
  - Machine and MCP-app clients have Delete (cascades to grants and tokens). CIMD clients have Block/Unblock; block deletes their grants and tokens.
- **MCP connections.** Grants: user (name/email/sub), client, scopes, created, last used, and Revoke (deletes the grant and its tokens).

The JSON APIs are all `[requireRole('admin'), requireStrictOrigin]` and `no-store`. Ids travel in the body because CIMD ids are URLs.
- `POST /api/oauth-clients` with `{name, type, surface?, role?, redirectUris?}` → `{client, secret?}`.
- `POST /api/oauth-clients/rotate` `{id}` → `{secret}`.
- `POST /api/oauth-clients/delete` `{id}`.
- `POST /api/oauth-clients/block` `{id, blocked}`.
- `POST /api/oauth-grants/revoke` `{id}`.

Every change logs at warn.

### Config

`PUBLIC_URL` (optional URL, no trailing slash, no path) enables the AS, `/api/v1` and `/mcp`. It must be `https:` in production (`loadConfig` throws otherwise). The resource URIs are `${PUBLIC_URL}/api/v1` and `${PUBLIC_URL}/mcp`. TTLs are constants (access 3600 s, refresh 30 d, code 60 s), not env.

### Search callers

- `/search/*` uses `search({query, limit: 50})`. It renders the title link plus the snippet: HTML-escaped, then `\x01`/`\x02` become `<mark>`/`</mark>`. A malformed `%` escape in the path answers 400 instead of a 500.
- `GET /api/pages?q=` uses `search`. `scope=name` uses `suggest`. The zod query schema is `q` a single string ≤ 200 chars, `limit` an integer 1–500, `scope` `name`|absent; anything else answers 400.

## Testing

Every case below is an automated test. `npm test` runs the memory-backed suites, and `WN_TEST_PG_URL=… npm test` adds the pg contract and integration suites.

- **Repository contracts** (new `helpers/pages-contract.ts`, run against memory and pg):
  - content hash on every write, including move rewrites;
  - `putIfHash`/`deleteIfHash` conflict and missing;
  - link rows after create, update, delete and move (moved rows, rewritten rows, relative links under a moved subtree, home page links resolving from root);
  - backlinks via aliases;
  - `list` prefix, depth and cursor;
  - the search cases from the Design.
- **Migrations (pg):**
  - `008` backfill hash equals `contentHash()`;
  - `011` aborts with pages under `oauth/` or `mcp/` and with aliases there;
  - the link backfill populates rows once (marker) and resolves relative links with `homeSlug`.
- **PageService / session API regression:** the existing `pages-api.test.ts`, `page-moves-api.test.ts` and `pages-html.test.ts` pass unchanged, except the search assertions the new ranking changes intentionally (updated where the behavior is new). New cases:
  - a `homeSlug` change reindexes the old and new home pages;
  - #22: `limit=-1`, `limit=1.5`, a repeated `q` and a 201-char `q` answer 400, never 500;
  - `/search/%E0` answers 400.
- **Operations** (unit, memory):
  - two `updatePage` calls with the same `baseHash`: the second gets `conflict` carrying the current hash;
  - `editPage` append separator rules;
  - replace with 0 and with 2 occurrences;
  - replace producing blank content → `invalid`;
  - a result over 1 MB → `too_large`;
  - a write to an alias → `moved`; a read of an alias → `redirectedFrom`;
  - scope/role matrix (viewer + write scope → forbidden; editor + read-only scope → forbidden on writes);
  - `updated_by` is `client:<id>` or the user's sub.
- **Authorization server** (inject, memory repositories, fake clock where expiry matters), one test per requirement:
  - metadata fields;
  - an unknown client or bad redirect gets an HTML 400 with no `Location`;
  - loopback port-agnostic matching and exact matching for everything else;
  - `plain` and a missing challenge are refused;
  - a missing session redirects to `/oidc/login` with returnTo;
  - consent rendered, then approved, then a code;
  - a remembered grant skips consent; wider scopes show consent again;
  - consent POST rejected without Origin, with a foreign sub, or with an expired seal;
  - code single use, and reuse revokes the tokens it issued;
  - wrong verifier → `invalid_grant`;
  - resource mismatch → `invalid_target`;
  - a public client attempting `client_credentials` is refused;
  - refresh rotation, and reuse revokes the grant;
  - client credentials: Basic and post, a wrong secret → 401, surface pinning, role-derived default scopes;
  - rotated secret: the old secret and old tokens fail;
  - a blocked CIMD client is refused;
  - revoke endpoint;
  - duplicate form params → `invalid_request`;
  - `iss` on every authorization response.
- **CIMD fetcher** (injected resolver and fetch):
  - non-https, a private/loopback/link-local resolved IP, a redirect, an oversize body, a timeout, or a `client_id` mismatch each reject;
  - cache TTL clamp.
- **Bearer and CORS:**
  - 401 challenge format with and without a token;
  - 403 `insufficient_scope`;
  - an expired, revoked, or wrong-resource token (an API token on `/mcp` and vice versa) → 401;
  - a demoted user loses write access immediately;
  - preflight headers;
  - a cookie alone on `/api/v1` → 401.
- **Parity** (`api-mcp-parity.test.ts`): a scenario table (`create`, `get`, `update` stale/fresh, `edit` append/replace/ambiguous, `delete` stale/fresh, `move`, `list` prefix/depth, `search`, `links`, `forbidden`). Each scenario runs through `/api/v1` (inject) and `/mcp` (an SDK `Client` over a listening app); the test asserts the same success payload or the same error code.
- **End to end** (`mcp-e2e.test.ts`, listening on port 0):
  - an SDK client with `ClientCredentialsProvider` fetches a token from `/oauth/token` and calls `search_pages`;
  - a scripted auth-code flow (session cookie → authorize → consent POST → code → token) followed by a tool call with the bearer.
- **Admin:** clients and grants sections render; create shows the secret once; rotate, delete, block and revoke cascade; non-admin → 403; missing Origin → 403.
- **Coverage** stays at or above 80% (`npm run test:coverage`).

**Manual test (`manual_review: local`)**: `PUBLIC_URL=http://localhost:3000 npm run dev`.
1. In `/admin`, create a Machine client (surface API, role editor) and copy the secret. Then:
   1. `curl -u <id>:<secret> -d grant_type=client_credentials http://localhost:3000/oauth/token` → token.
   2. `curl -H "Authorization: Bearer …" localhost:3000/api/v1/search?q=<typo>` → ranked hits with snippets.
   3. GET a page, `PATCH` it with the ETag → 200. Repeat the PATCH with the old ETag → 409.
   4. Try the API token on `/mcp` → 401.
2. Claude Code: `claude mcp add --transport http worldnotes http://localhost:3000/mcp`, then `/mcp` → authenticate. The consent page shows the client (via CIMD) → approve → ask Claude to search, read, and append to a page. The editor tab of that page updates live, and `/admin` → MCP connections shows the grant. Revoke it → the next tool call asks for re-authentication.
3. `/search/<typo>` on the site shows the same ranking with highlighted snippets.

## Steps

- [x] 1. **PageService extraction.** Add `src/server/pages/page-service.ts`. Move the create, update, delete and move logic out of `routes/pages-api.ts` into it; the session routes become thin callers. No behavior change: the existing tests pass untouched.
- [x] 2. **Content hash.** Add `migrations/008_content_hash.sql` and `pages/content-hash.ts`. `PageRecord.contentHash` is set by both repositories on every write (including moves). Add `putIfHash`/`deleteIfHash` and the `PageService` hash variants. Extract the contract suite `helpers/pages-contract.ts` with the hash cases.
- [x] 3. **Link index.** Add `009_page_links.sql`, link writes in both repositories (create, update, move with the `links` callback), `outgoingLinks`/`backlinks`/`relinkPages`, `db/link-backfill.ts` (run from `index.ts`), and `PageService.reindexHome` wired into `settings-api.ts`. Contract, backfill and home-change tests.
- [x] 4. **Fuzzy search.** Add `010_search.sql`, `search()`/`suggest()`/the new `list()` in both repositories (memory trigram port), and the contract search cases. `/search` gets ranking and snippets; `/api/pages?q=` gets ranking, the zod query validation (#22) and the malformed-escape 400. Update the search-pinning tests where the behavior is intentionally new.
- [x] 5. **OAuth storage and config.** Add `PUBLIC_URL` in `config.ts`; reserve `oauth`/`mcp` in `shared/slug.ts`; `011_oauth.sql` with its abort guard; `OAuthRepository` (pg + memory) with a contract suite; `oauth/tokens.ts`; `oauth/form-body.ts`.
- [x] 6. **Authorization server.** Add `oauth/cimd.ts`, `routes/oauth-as.ts` (metadata, authorize + consent, token with all three grants, revoke), CORS for the token, revoke and metadata endpoints, and registration in `app.ts` when `PUBLIC_URL` is set. Add the AS and CIMD test suites.
- [x] 7. **Operations layer and HTTP API.** Add `pages/operations.ts`, `oauth/bearer.ts` (verify, challenges, protected-resource metadata) and `routes/api-v1.ts`, with CORS extended to `/api/v1`. Operations, bearer and API tests.
- [x] 8. **MCP server.** Add the dependencies (decision 23) and `routes/mcp.ts` (tools over operations, scope challenges, protected-resource metadata, the client-credentials extension advertised). Add the parity test and the MCP e2e test (client credentials + auth code).
- [x] 9. **Admin UI.** Add `routes/oauth-admin-api.ts` and the clients and MCP-connections sections in `routes/admin.ts` with their scripts. Admin tests.
- [x] 10. **Docs.** `docs/api.md` (OAuth/AS endpoints, `/api/v1`, `/mcp` tools, error table, hash preconditions, search semantics, new reserved segments, `PUBLIC_URL` in the env table), `docs/architecture.md` (PageService, operations layer, oauth modules, request flow), and `README`/`.env.example` (`PUBLIC_URL`).

## Risks & open questions

- *Accepted:* The GIN trigram index on `content` costs roughly 2–3× the content size in index space, and every write pays its maintenance. Ranking computes `word_similarity` over the full content of matching candidates only; the cost grows with page size. This is fine at wiki scale and is revisited only if `/search` latency is reported.
- *Accepted:* `collectLinkSlugs` does a full render on every write, about doubling the write CPU of large pages. The reader already pays the same cost per uncached view.
- *Accepted:* The memory search approximates pg's ranking (no real stemming). Only the behaviors in the contract suite are guaranteed identical. Production always runs pg.
- *Accepted:* CIMD clients self-register on first authorize. A malicious client can only obtain a grant if a signed-in user approves it on a consent page that shows the redirect host, and an admin can block it. Without rate limiting, a burst of authorize requests can trigger CIMD fetches (bounded by 5 s, 5 KiB and the cache).
- *Accepted:* The `homeSlug` reindex runs after the settings commit. A crash in between leaves the two home pages' link rows stale until their next save. Only backlinks are affected, never rendering.
- *Accepted:* Changing the existing search behavior (ranking instead of newest-first) is user-visible on `/search` and in `/api/pages?q=` consumers. This is intended (issue).

## Implementation notes

- 2026-12-06 (step 1, minor): the session PUT's version-guarded update and blank-save delete became one `PageService.saveIfVersion` (the editor's "blank save deletes" rule lives in one place) instead of separate update/delete methods.
- 2026-12-06 (step 2, minor): the session API's `POST`/`PUT /api/pages*` response bodies (`{...record}`) now also carry `contentHash`, and its 409 `current` carries `contentHash`; additive fields, documented in step 10.
- 2026-12-06 (step 3, minor): link extraction lives in a small `src/server/pages/page-links.ts` (`pageLinks(slug, content, homeSlug)`), shared by the page service, the move callbacks and `db/link-backfill.ts`. Slug ordering in pg link queries uses `COLLATE "C"` so both repositories sort identically.
- 2026-12-06 (step 4, minor): the Design states the `prefix` filter both as "`slug = prefix OR …`" and as "`depth=1` gives direct children only"; resolved toward the Decision 16 / issue wording — `prefix` lists pages strictly below it (the prefix page itself is read with `get_page`), `depth` counts levels below. The memory scorer lives in `db/search-memory.ts`; snippet rendering (plain / `<mark>`) in `pages/snippet.ts`. A consequence of `list()` becoming slug-ordered: `/all`, the `/` index and an unfiltered `GET /api/pages` now list pages alphabetically by slug instead of newest first.
- 2026-12-06 (steps 5–6, minor): `OAuthRepository` gained `getGrantById` (a code row links to its grant, not to a user) and `consumeCode`/`consumeRefreshToken` return a `reused` redemption for replay detection; authorization codes use a `wn_ac_` prefix (the Design left their format open); OAuth constants and scope helpers live in `oauth/config.ts`. `deleteGrant` on refresh-token replay removes the remembered consent too (Decision 3: "revokes the whole grant").
- 2026-12-06 (step 7, minor): `OpError.forbidden` carries `reason: 'scope' | 'role'`. Only a missing scope answers with the `insufficient_scope` challenge (re-authorizing can fix it); a role that cannot write gets a plain 403 `{error:'forbidden', reason:'role'}`, since a new token cannot help. Replacing text that occurs more than once — overlapping matches included (`aa` in `aaa`) — is `ambiguous`.
- 2026-12-06 (step 8, minor): found by the e2e test — the SDK's `ClientCredentialsProvider` asks for every advertised scope, so the token endpoint now grants client credentials the requested scopes the client's role allows (RFC 6749 §3.3; the response's `scope` names them) and answers `invalid_scope` only when none is grantable, instead of refusing any request beyond the role. MCP tool scope checks use a small handler where `pages:write` implies read (the SDK's `requireScopes` matches exactly); `AuthInfo.resourceMetadataUrl` makes the SDK's 403 challenge name our metadata URL. The app version for the MCP server info is read from `package.json`.
- 2026-12-06 (review, minor): CIMD clients that pass the document check are stored only when a signed-in user reaches the consent step; a signed-out authorize request still fetches and validates the document in the Design's order (client → redirect → … → session) but leaves no row behind, so anonymous visitors cannot fill the client table. The CIMD fetch has a real 5 s total deadline (not a socket idle timeout) and resolves through c-ares with a 2 s timeout. MCP tools advertise the operations' zod schemas but leave validation to the operation, so schema-rejected input is the same `{error:"invalid"}` as on `/api/v1` (and comes after the role check, as there). `PageService` logs moves itself (it gained a `log` dependency), so token-API and MCP moves are logged too. Redirect-URI rules moved to `oauth/redirect-uris.ts`. `/search/{terms}` refuses terms over 200 characters (the APIs' cap) with 400. The consent page uses `Referrer-Policy: same-origin` (under `no-referrer`, browsers post the form with `Origin: null`, which the same-origin check refuses).

## Review

Mode: sub-agents

### Findings (three fresh-context reviewers: A conformance, B quality, C security)

Verified against the code before fixing. Two more bugs were found while checking the UI in a real browser before the reviews arrived.

**Fixed (related):**

| # | Sev. | Finding | Lenses | Commit |
|---|---|---|---|---|
| V1 | blocker | Consent page sent `Referrer-Policy: no-referrer` → browsers post `Origin: null` → every real approval refused (injected tests set `Origin` by hand) | browser check | 84eaeb2 |
| V2 | minor | pg list/search/conflict rows reported fractional `updatedAt` | browser check | e0e7281 |
| R1 | major | Successful `/mcp` responses lost CORS headers (`reply.hijack()` drops `reply.header`) | A, C | fc734a6 |
| R2 | major | CIMD fetch: idle timeout instead of a deadline, no DNS timeout, real transport untested | A, B, C | f089962 |
| R3 | major | `verifyBearer` blocked / user-gone / no-role / dev branches untested; test title overclaimed | B | fc734a6 |
| R4 | minor | Malformed `%` in Basic credentials → 500 | B, C | 21d4300 |
| R5 | minor | `listPages` validated `prefix` but queried the raw value (`lore/` → empty) | B, C | fc734a6 |
| R6 | minor | Moves via `/api/v1` / MCP not logged; settings failure dropped | A, B | 6edaf2a |
| R7 | minor | 185-line token handler; duplicated `invalid_target` check | B | 21d4300 |
| R8 | minor | No logs for CIMD refusals, client-auth failures, token issuance | B | 21d4300 |
| R9 | minor | Three AS refusal branches untested (public client with secret, approval after block, refresh with foreign resource) | B | 21d4300 |
| R10 | minor | Redirect-URI rules duplicated across three modules | B | f089962 |
| R11 | minor | Bearer-failure response and error body built twice | B | fc734a6 |
| R12 | minor | Anonymous visitors could persist CIMD client rows | C | 21d4300 |
| R13 | minor | Backlinks query could not use `page_links_target_idx` | C | 530ee82 |
| R14 | minor | Schema-invalid MCP input returned the SDK's text error, not `{error:"invalid"}` | A | fc734a6 |
| R15 | minor | `/search/{terms}` had no length cap (C's observation: adversarial queries take seconds) | C | 0921373 |

**Deferred (nits):**

- B11: `inTx` is local to `pages-pg.ts`; `oauth-pg.ts` and `link-backfill.ts` still hand-write BEGIN/COMMIT.
- B12: each operation repeats the `denied → parse → slugOf` opening; `editPage` re-implements the service's missing-or-moved lookup.
- B14: `registerOAuthServer` breaks the `register…Routes` naming; some tests compare whole `WWW-Authenticate` strings.
- A5: the parity script has no `forbidden` step (role denial is tested per surface).
- C (optional): in-flight CIMD fetches are not coalesced per `client_id`, and failed fetches are not cached.

B13 (session move log recorded raw input) was resolved by R6: the service logs normalized slugs.

**Unrelated:** none.

**Dismissed:** none.

Checks after the fixes: typecheck, lint, Prettier clean; `test:coverage` with Postgres 98 files / 1685 tests passed, 95.0 % statements, 89.1 % branches.

Update from `main`: none needed (`origin/main` 1fcda47 is already an ancestor of the branch).

Hand-over at: 416d120

Sign-off: user, "file and merge" (2026-12-06). Manual step 2 (Claude Code against the local MCP server) could not be run locally; the authorization-code + PKCE and client-credentials MCP flows are covered end to end by `mcp-e2e.test.ts` with the SDK's own client, and the consent page was approved in a real browser during review.
