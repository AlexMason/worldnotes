// ─── Server Configuration ────────────────────────────────────────────────────
// All deployment knobs come from environment variables, validated at boot.

import { z } from 'zod'

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  /** Server log level; 'silent' disables (tests rely on the buildApp default). */
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  PORT: z.coerce.number().int().positive().default(3000),
  HOST: z.string().default('0.0.0.0'),
  DATABASE_URL: z.string().min(1).default('postgres://localhost:5432/worldnotes'),

  // OIDC (generic provider via discovery). Required unless AUTH_DISABLED=1.
  OIDC_ISSUER: z.string().url().optional(),
  OIDC_CLIENT_ID: z.string().min(1).optional(),
  OIDC_CLIENT_SECRET: z.string().min(1).optional(),
  /** Absolute redirect URL registered with the provider, e.g. https://notes.example/oidc/callback */
  OIDC_REDIRECT_URL: z.string().url().optional(),
  /** Comma-separated list; first entry encrypts new cookies, all entries decrypt (rotation). */
  SESSION_SECRETS: z.string().min(32).optional(),
  SESSION_MAX_AGE_SECONDS: z.coerce.number().int().positive().default(28_800),
  /** Seconds of skew tolerated when validating id_token exp/nbf/iat claims. */
  OIDC_CLOCK_TOLERANCE_SECONDS: z.coerce.number().int().min(0).max(120).default(30),
  /** DEV ONLY: bypass OIDC with a fake editor user. Refused in production. */
  AUTH_DISABLED: z
    .string()
    .optional()
    .transform((v) => v === '1' || v === 'true'),

  // Roles
  /** Role granted to provisioned accounts that are neither bootstrap admins
   *  nor the very first login. 'admin' is deliberately not settable here —
   *  admin comes from BOOTSTRAP_ADMIN_SUBS, the empty-table bootstrap, or an
   *  existing admin promoting someone. */
  DEFAULT_ROLE: z.enum(['viewer', 'editor']).default('editor'),
  /** Comma-separated OIDC subs that always provision as admin. The
   *  deterministic upgrade path: set this BEFORE deploying roles onto an
   *  instance with live sessions so admin is not a first-come grant. */
  BOOTSTRAP_ADMIN_SUBS: z
    .string()
    .optional()
    .transform((v) =>
      (v ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ),

  // Read-path render cache
  CACHE_MAX_ENTRIES: z.coerce.number().int().positive().default(200),
  CACHE_TTL_SECONDS: z.coerce.number().int().positive().default(55),

  // Editor client autosave debounce
  AUTOSAVE_DEBOUNCE_MS: z.coerce.number().int().positive().default(1500),

  // Upload media: the only effective body ceiling for multipart requests —
  // Fastify's JSON bodyLimit never sees a streamed upload. MEDIA_MAX_BYTES
  // (default 2 MiB) caps POST /api/media (favicon overrides, stored as
  // received); PHOTO_MAX_BYTES (default 15 MiB) caps POST /api/media/photos,
  // measured on the PNG the browser produced AFTER downscaling/conversion.
  MEDIA_MAX_BYTES: z.coerce.number().int().positive().default(2_097_152),
  PHOTO_MAX_BYTES: z.coerce.number().int().positive().default(15_728_640),

  // OAuth 2 authorization server, token API (/api/v1) and MCP server (/mcp).
  /** Public origin of this instance (scheme://host[:port], no path), e.g.
   *  https://notes.example — the OAuth issuer and the base of the resource
   *  URIs. Unset: those routes are not registered. */
  PUBLIC_URL: z.string().url().optional(),
})

export type Env = z.infer<typeof EnvSchema>

export interface ServerConfig {
  env: Env
  isProduction: boolean
  oidc: {
    issuer: string
    clientId: string
    clientSecret: string
    redirectUrl: string
  } | null
  sessionSecrets: string[]
  authDisabled: boolean
  /** Role for freshly-provisioned non-bootstrap accounts. */
  defaultRole: 'viewer' | 'editor'
  /** Subs that always provision as admin (see BOOTSTRAP_ADMIN_SUBS). */
  bootstrapAdminSubs: string[]
  /** Normalized PUBLIC_URL origin (no trailing slash), or null when the OAuth
   *  server, token API and MCP server are off. */
  publicUrl: string | null
}

export function loadConfig(overrides: Record<string, string | undefined> = {}): ServerConfig {
  const parsed = EnvSchema.safeParse({ ...process.env, ...overrides })
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')
    throw new Error(`Invalid environment configuration — ${details}`)
  }
  const env = parsed.data
  const isProduction = env.NODE_ENV === 'production'

  const authDisabled = env.AUTH_DISABLED && !isProduction ? true : false
  if (env.AUTH_DISABLED && isProduction) {
    throw new Error('AUTH_DISABLED is not permitted when NODE_ENV=production')
  }

  let oidc: ServerConfig['oidc'] = null
  const { OIDC_ISSUER, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET, OIDC_REDIRECT_URL } = env
  if (OIDC_ISSUER && OIDC_CLIENT_ID && OIDC_CLIENT_SECRET && OIDC_REDIRECT_URL) {
    oidc = {
      issuer: OIDC_ISSUER,
      clientId: OIDC_CLIENT_ID,
      clientSecret: OIDC_CLIENT_SECRET,
      redirectUrl: OIDC_REDIRECT_URL,
    }
  } else if (!authDisabled) {
    throw new Error(
      'OIDC_ISSUER, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET and OIDC_REDIRECT_URL are ' +
        'required unless AUTH_DISABLED=1 (development only)',
    )
  }

  const sessionSecrets = (env.SESSION_SECRETS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  if (!authDisabled && sessionSecrets.length === 0) {
    throw new Error('SESSION_SECRETS (comma-separated, >=32 chars each) is required')
  }
  if (!authDisabled && sessionSecrets.some((s) => s.length < 32)) {
    throw new Error('Every SESSION_SECRETS entry must be at least 32 characters')
  }

  return {
    env,
    isProduction,
    oidc,
    sessionSecrets,
    authDisabled,
    defaultRole: env.DEFAULT_ROLE,
    bootstrapAdminSubs: env.BOOTSTRAP_ADMIN_SUBS,
    publicUrl: env.PUBLIC_URL === undefined ? null : parsePublicUrl(env.PUBLIC_URL, isProduction),
  }
}

/** An origin: http(s), no path/query/fragment/credentials; https in production. */
function parsePublicUrl(raw: string, isProduction: boolean): string {
  const url = new URL(raw)
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('PUBLIC_URL must be an http(s) URL')
  }
  if (isProduction && url.protocol !== 'https:') {
    throw new Error('PUBLIC_URL must use https when NODE_ENV=production')
  }
  if (url.pathname !== '/' || url.search || url.hash || url.username || url.password) {
    throw new Error('PUBLIC_URL must be an origin (scheme://host[:port]) without a path')
  }
  return url.origin
}
