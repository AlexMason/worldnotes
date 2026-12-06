// ─── Fastify app factory ─────────────────────────────────────────────────────
// Composition root for tests (app.inject) and production listen.

import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify'
import type { ServerConfig } from './config'
import type { PagesRepository } from './db/repository'
import type { SettingsRepository } from './db/settings-repository'
import type { MediaRepository } from './db/media-repository'
import type { UsersRepository } from './db/users-repository'
import type { ThemesRepository } from './db/themes-repository'
import { createMemorySettingsRepository } from './db/settings-memory'
import { createMemoryMediaRepository } from './db/media-memory'
import { createMemoryUsersRepository } from './db/users-memory'
import { createMemoryThemesRepository } from './db/themes-memory'
import { createSettingsService } from './settings'
import { createThemeService } from './themes'
import { registerSessions } from './auth/session'
import { registerRoleResolver } from './auth/roles'
import { registerAuthRoutes } from './auth/routes'
import { registerPageApiRoutes } from './routes/pages-api'
import { createPageService, type PageWriteChange } from './pages/page-service'
import { registerSettingsApiRoutes } from './routes/settings-api'
import { registerThemesApiRoutes } from './routes/themes-api'
import { registerUsersApiRoutes } from './routes/users-api'
import { registerMediaRoutes } from './routes/media'
import { registerAdminRoutes } from './routes/admin'
import { registerPageHtmlRoutes } from './routes/pages-html'
import { registerPwaRoutes } from './routes/pwa'
import { registerEditRoutes } from './routes/edit'
import { createRenderCache, INDEX_CACHE_KEY } from './cache'
import { createLiveHub } from './live'
import { registerPageEventRoutes } from './routes/page-events'
import { createNavLinksService } from './render/nav'
import { createReaderRenderer } from './render/reader'
import { renderLayout } from './render/layout'
import type { OidcRelyingParty } from './auth/oidc'
import fastifyStatic from '@fastify/static'
import fastifyMultipart from '@fastify/multipart'
import { existsSync, readFileSync } from 'node:fs'
import { createHash, randomBytes } from 'node:crypto'
import { join } from 'node:path'
import type { OAuthRepository } from './oauth/repository'
import { createMemoryOAuthRepository } from './db/oauth-memory'
import { createCimdFetcher, type CimdFetcher } from './oauth/cimd'
import { oauthEndpoints } from './oauth/config'
import { registerCors } from './oauth/cors'
import { registerFormBody } from './oauth/form-body'
import { registerOAuthServer } from './routes/oauth-as'
import { registerApiV1Routes } from './routes/api-v1'
import { registerOAuthAdminApiRoutes } from './routes/oauth-admin-api'
import { createPageOperations } from './pages/operations'
import { registerMcpRoutes } from './routes/mcp'

/** The app version (package.json), reported by the MCP server. */
const APP_VERSION = (
  JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as {
    version: string
  }
).version

/**
 * URL of the client entry script, versioned by its CONTENT. The entry keeps a
 * stable filename (`client.js`) and is served `immutable`, so an unversioned
 * URL would keep browsers on the previous build after a deploy. `client.js`
 * only imports the content-hashed `main-<hash>.js`, so its bytes change
 * whenever any client code changes — and so does `?v=`.
 */
export function clientEntrySrc(assetsDir: string | null): string {
  const entry = assetsDir === null ? null : join(assetsDir, 'client.js')
  if (entry === null || !existsSync(entry)) return '/assets/client.js'
  const version = createHash('sha256').update(readFileSync(entry)).digest('hex').slice(0, 12)
  return `/assets/client.js?v=${version}`
}

export interface AppDeps {
  config: ServerConfig
  pages: PagesRepository
  /** Instance settings store; defaults to an in-memory store in tests. */
  settings?: SettingsRepository
  /** Pre-built OIDC relying party (constructed async in the bootstrap; *
   *  tests inject a mock-backed one). Null when auth is disabled. */
  relyingParty?: OidcRelyingParty | null
  /** Notified after any successful write (SSR cache invalidation). */
  onPageWrite?: (slug: string) => void
  /** Directory holding the built client bundle (dist/client); absent in tests. */
  clientAssetsDir?: string | null
  /** Directory holding the bundled default icon set (public/icons). */
  bundledIconsDir?: string | null
  /** Uploaded-media store; defaults to an in-memory store in tests. */
  media?: MediaRepository
  /** Admin theme gallery store; defaults to an in-memory store in tests. */
  themes?: ThemesRepository
  /** Identity/role store. REQUIRED whenever auth is enabled — an
   *  authorization store that silently defaults to memory would make every
   *  promotion per-process and evaporate on restart. */
  users?: UsersRepository | null
  /** Fastify logger; omitted = silent (tests). Bootstrap passes real config. */
  logger?: FastifyServerOptions['logger']
  /** OAuth server store (used when config.publicUrl is set); memory in tests. */
  oauth?: OAuthRepository
  /** CIMD metadata fetcher; tests inject one without network access. */
  cimd?: CimdFetcher
  /** Clock for OAuth expiry decisions; tests inject a controllable one. */
  now?: () => number
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({ logger: deps.logger ?? false })

  app.decorate('worldnotes', deps)

  const cache = createRenderCache({
    maxEntries: deps.config.env.CACHE_MAX_ENTRIES,
    ttlMs: deps.config.env.CACHE_TTL_SECONDS * 1000,
  })

  // Live page events: every page write fans out to open /api/page-events
  // streams; open streams would otherwise hold app.close() forever.
  const live = createLiveHub({
    pages: deps.pages,
    log: (err, slug) => app.log.warn({ err, slug }, 'live page event failed'),
  })
  app.addHook('preClose', (done) => {
    live.closeAll()
    done()
  })

  if (!deps.users && !deps.config.authDisabled) {
    throw new Error('buildApp: deps.users is required when auth is enabled')
  }
  const usersRepo =
    deps.users ??
    createMemoryUsersRepository({
      bootstrapAdminSubs: deps.config.bootstrapAdminSubs,
      defaultRole: deps.config.defaultRole,
    })

  await registerSessions(app, {
    secrets: deps.config.sessionSecrets,
    maxAgeSeconds: deps.config.env.SESSION_MAX_AGE_SECONDS,
    secure: deps.config.isProduction,
    authDisabled: deps.config.authDisabled,
  })

  // Single writer of req.user (claims + role). Must be registered after the
  // session parser hook and before any route guards can run.
  if (!deps.config.authDisabled) {
    await registerRoleResolver(app, { users: usersRepo })
  }

  await registerAuthRoutes(app, {
    config: deps.config,
    relyingParty: deps.relyingParty ?? null,
    users: deps.config.authDisabled ? null : usersRepo,
  })

  const settingsRepo = deps.settings ?? createMemorySettingsRepository()
  const settingsService = await createSettingsService(settingsRepo)
  const mediaRepo = deps.media ?? createMemoryMediaRepository()
  const themeService = createThemeService(
    deps.themes ?? createMemoryThemesRepository(),
    settingsService,
  )

  // Nav-page links: memoized over the shared render cache (a write to the
  // nav page is a chrome write — evicted by the same hook that busts the
  // article cache; a nav_slug change is self-busting via the key + settings
  // revision, which reader ETags already mix in).
  const navLinks = createNavLinksService({
    pages: deps.pages,
    settings: settingsService,
    cache,
  })

  const invalidate = (slug: string, change: PageWriteChange): void => {
    // Reader HTML embeds link state (existing vs missing page), so a page
    // coming into or going out of existence makes EVERY cached page that
    // links to it stale — not just this slug; a retitle does the same to
    // every descendant's cached breadcrumb. Creates/deletes/retitles are
    // rare; clearing the bounded in-process cache is cheaper than a reverse
    // index.
    if (change !== 'updated') cache.clear()
    cache.invalidate(`p:${slug}`)
    cache.invalidate(INDEX_CACHE_KEY)
    // Status-page bodies are cached by their designated slug; evict on any
    // write to that page regardless of which setting names it (cheap, and
    // correct across a concurrent slug change).
    cache.invalidate(`s:404:${slug}`)
    cache.invalidate(`s:403:${slug}`)
    navLinks.onPageWrite(slug)
    live.notify(slug)
    deps.onPageWrite?.(slug)
  }

  // Client bundle assets (present once `vite build` ran; skipped in tests)
  const assetsDir = deps.clientAssetsDir ?? null
  const assetsMounted = assetsDir !== null && existsSync(assetsDir)
  if (assetsMounted) {
    await app.register(fastifyStatic, {
      root: assetsDir,
      prefix: '/assets/',
      immutable: true,
      maxAge: '1h',
    })
  }

  // Bundled default icon set (ships in the image). decorateReply MUST stay
  // false: @fastify/static is skip-override, so a second decorator of
  // reply.sendFile on the root instance would throw FST_ERR_DEC_ALREADY_PRESENT.
  // No immutable — filenames are stable across deploys while bytes change.
  const iconsDir = deps.bundledIconsDir ?? null
  const iconsMounted = iconsDir !== null && existsSync(iconsDir)
  if (iconsMounted) {
    await app.register(fastifyStatic, {
      root: iconsDir,
      prefix: '/icons/',
      immutable: false,
      maxAge: '1h',
      decorateReply: false,
    })
  }

  // Multipart upload parsing; per-request ceilings enforced here (the route
  // maps violations to 413/400). Guards run at onRequest, so an unauthenticated
  // caller never reaches this parser.
  await app.register(fastifyMultipart, {
    limits: {
      fileSize: deps.config.env.MEDIA_MAX_BYTES,
      files: 1,
      fields: 0,
      parts: 1,
      headerPairs: 20,
    },
  })

  const pageService = createPageService({
    pages: deps.pages,
    getSettings: () => settingsService.get(),
    updateSettings: (patch, by) => settingsService.update(patch, by),
    onWrite: invalidate,
    log: app.log,
  })

  await registerSettingsApiRoutes(app, {
    settings: settingsService,
    media: mediaRepo,
    themes: themeService,
    cache,
    reindexHome: (previous, next) => pageService.reindexHome(previous, next),
  })
  await registerThemesApiRoutes(app, { themes: themeService, settings: settingsService })
  await registerUsersApiRoutes(app, { users: usersRepo })
  const readerRender = createReaderRenderer(deps.pages, () => settingsService.get().homeSlug)
  // OAuth (authorization server, token API, MCP server, admin of its clients):
  // only with a configured public origin.
  const publicUrl = deps.config.publicUrl
  const oauthRepo = publicUrl === null ? null : (deps.oauth ?? createMemoryOAuthRepository())
  await registerAdminRoutes(app, {
    config: deps.config,
    settings: settingsService,
    media: mediaRepo,
    users: usersRepo,
    nav: navLinks,
    pages: deps.pages,
    cache,
    render: readerRender,
    themes: themeService,
    oauth: oauthRepo,
  })
  await registerMediaRoutes(app, {
    media: mediaRepo,
    settings: settingsService,
    iconsDir: iconsMounted ? iconsDir : null,
    photoMaxBytes: deps.config.env.PHOTO_MAX_BYTES,
  })
  await registerPwaRoutes(app, { settings: settingsService })

  if (publicUrl !== null && oauthRepo !== null) {
    const endpoints = oauthEndpoints(publicUrl)
    const oauth = oauthRepo
    const now = deps.now ?? Date.now
    registerFormBody(app)
    registerCors(app, [
      '/.well-known/oauth-authorization-server',
      '/.well-known/oauth-protected-resource/*',
      '/oauth/token',
      '/oauth/revoke',
      '/api/v1/*',
      '/mcp',
    ])
    await registerOAuthServer(app, {
      endpoints,
      oauth,
      cimd: deps.cimd ?? createCimdFetcher(),
      // Consent forms are sealed like sessions; auth-disabled dev mode may run
      // without session secrets, so it gets a per-process one.
      consentSecrets:
        deps.config.sessionSecrets.length > 0
          ? deps.config.sessionSecrets
          : [randomBytes(32).toString('hex')],
      getSettings: () => settingsService.get(),
      authDisabled: deps.config.authDisabled,
      now,
    })
    const bearer = {
      endpoints,
      oauth,
      users: usersRepo,
      authDisabled: deps.config.authDisabled,
      now,
    }
    const operations = createPageOperations({ pages: deps.pages, service: pageService })
    await registerApiV1Routes(app, { bearer, operations })
    await registerMcpRoutes(app, { bearer, operations, version: APP_VERSION })
    await registerOAuthAdminApiRoutes(app, { oauth })
  }

  await registerPageApiRoutes(app, {
    pages: deps.pages,
    service: pageService,
    getSettings: () => settingsService.get(),
  })
  await registerPageEventRoutes(app, { hub: live, getSettings: () => settingsService.get() })

  await registerEditRoutes(app)

  // SSR catch-all registers LAST (after static/api/auth/edit).
  await registerPageHtmlRoutes(app, {
    config: deps.config,
    pages: deps.pages,
    cache,
    render: readerRender,
    layout: renderLayout,
    clientScriptSrc: clientEntrySrc(assetsMounted ? assetsDir : null),
    autosaveMs: deps.config.env.AUTOSAVE_DEBOUNCE_MS,
    getSettings: () => settingsService.get(),
    getSettingsRevision: () => settingsService.getRevision(),
    themes: themeService,
    getNavLinks: () => navLinks.links(),
  })

  app.get('/healthz', async () => ({ ok: true }))

  return app
}

declare module 'fastify' {
  interface FastifyInstance {
    worldnotes: AppDeps
  }
}
