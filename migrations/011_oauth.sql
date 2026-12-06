-- OAuth 2 authorization server state (src/server/routes/oauth-as.ts):
-- clients (admin-registered machine/MCP-app clients and CIMD-fetched MCP
-- clients), remembered consents (grants), authorization codes and opaque
-- tokens. Secrets, codes and tokens are stored as SHA-256 hashes only.
--
-- Guard: 'oauth' and 'mcp' become reserved slug prefixes (see
-- src/shared/slug.ts). A page or former slug there would be shadowed by the
-- new routes — fail loudly at migrate time so the operator can rename first.

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pages WHERE split_part(slug, '/', 1) = ANY (ARRAY['oauth', 'mcp'])
    UNION ALL
    SELECT 1 FROM page_aliases WHERE split_part(slug, '/', 1) = ANY (ARRAY['oauth', 'mcp'])
  ) THEN
    RAISE EXCEPTION
      'pages (or former slugs) exist under slug prefixes oauth/ or mcp/, which are now '
      'reserved by the OAuth and MCP servers; move them (e.g. mcp/… -> notes/mcp/…) '
      'before migrating';
  END IF;
END
$$;

CREATE TABLE oauth_clients (
  -- 'wnc_…' for admin-registered clients, the metadata document URL for CIMD.
  id                  TEXT PRIMARY KEY,
  kind                TEXT NOT NULL CHECK (kind IN ('confidential', 'public', 'cimd')),
  surface             TEXT NOT NULL CHECK (surface IN ('api', 'mcp')),
  name                TEXT NOT NULL,
  role                TEXT CHECK (role IN ('viewer', 'editor')),
  secret_hash         TEXT,
  redirect_uris       TEXT[] NOT NULL DEFAULT '{}',
  metadata_expires_at TIMESTAMPTZ,
  blocked_at          TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by          TEXT,
  secret_rotated_at   TIMESTAMPTZ,
  last_used_at        TIMESTAMPTZ,
  -- Only machine (client-credentials) clients hold a secret and a role.
  CHECK ((kind = 'confidential') = (secret_hash IS NOT NULL AND role IS NOT NULL)),
  -- The token API takes client credentials only.
  CHECK (kind = 'confidential' OR surface = 'mcp')
);

-- Remembered consent of one user for one client; also the refresh-token family.
CREATE TABLE oauth_grants (
  id           BIGSERIAL PRIMARY KEY,
  client_id    TEXT NOT NULL REFERENCES oauth_clients(id) ON DELETE CASCADE,
  user_sub     TEXT NOT NULL,
  scopes       TEXT[] NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at TIMESTAMPTZ,
  UNIQUE (client_id, user_sub)
);

CREATE TABLE oauth_codes (
  code_hash      TEXT PRIMARY KEY,
  client_id      TEXT NOT NULL REFERENCES oauth_clients(id) ON DELETE CASCADE,
  grant_id       BIGINT NOT NULL REFERENCES oauth_grants(id) ON DELETE CASCADE,
  redirect_uri   TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  resource       TEXT NOT NULL,
  scopes         TEXT[] NOT NULL,
  expires_at     TIMESTAMPTZ NOT NULL,
  consumed_at    TIMESTAMPTZ
);
CREATE INDEX oauth_codes_expires_idx ON oauth_codes (expires_at);

CREATE TABLE oauth_tokens (
  token_hash  TEXT PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('access', 'refresh')),
  client_id   TEXT NOT NULL REFERENCES oauth_clients(id) ON DELETE CASCADE,
  -- Null for client-credentials tokens.
  grant_id    BIGINT REFERENCES oauth_grants(id) ON DELETE CASCADE,
  -- The authorization code a token chain started from (code reuse revokes it).
  code_hash   TEXT,
  user_sub    TEXT,
  scopes      TEXT[] NOT NULL,
  resource    TEXT NOT NULL,
  expires_at  TIMESTAMPTZ NOT NULL,
  -- Refresh rotation: a consumed refresh token presented again revokes its grant.
  consumed_at TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX oauth_tokens_expires_idx ON oauth_tokens (expires_at);
CREATE INDEX oauth_tokens_grant_idx   ON oauth_tokens (grant_id);
CREATE INDEX oauth_tokens_client_idx  ON oauth_tokens (client_id);
CREATE INDEX oauth_tokens_code_idx    ON oauth_tokens (code_hash);
