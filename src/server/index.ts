// ─── Server bootstrap ────────────────────────────────────────────────────────
// Wire env → pool → migrations → repository → app → listen.

import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { loadConfig } from './config'
import { buildApp } from './app'
import { createRelyingParty, type OidcRelyingParty } from './auth/oidc'
import { createPool } from './db/pool'
import { runMigrations } from './db/migrate'
import { backfillTitles } from './db/title-backfill'
import { backfillLinks } from './db/link-backfill'
import { createPgPagesRepository } from './db/pages-pg'
import { createPgSettingsRepository } from './db/settings-pg'
import { createPgOAuthRepository } from './db/oauth-pg'
import { createPgMediaRepository } from './db/media-pg'
import { createPgUsersRepository } from './db/users-pg'
import { createPgThemesRepository } from './db/themes-pg'

const here = dirname(fileURLToPath(import.meta.url))

async function main(): Promise<void> {
  const config = loadConfig()
  const pool = createPool(config.env.DATABASE_URL)
  const migrationsDir = process.env.MIGRATIONS_DIR ?? resolve(here, '../../migrations')

  const applied = await runMigrations(pool, migrationsDir)
  if (applied.length) console.warn(`applied migrations: ${applied.join(', ')}`)
  const retitled = await backfillTitles(pool)
  if (retitled) console.warn(`recomputed ${retitled} page title(s) from first H1`)
  const indexed = await backfillLinks(pool)
  if (indexed) console.warn(`indexed links of ${indexed} page(s)`)

  let relyingParty: OidcRelyingParty | null = null
  if (!config.authDisabled && config.oidc) {
    relyingParty = await createRelyingParty(config)
  }

  const app = await buildApp({
    config,
    pages: createPgPagesRepository(pool),
    settings: createPgSettingsRepository(pool),
    media: createPgMediaRepository(pool),
    themes: createPgThemesRepository(pool),
    oauth: createPgOAuthRepository(pool),
    users: createPgUsersRepository(pool, {
      bootstrapAdminSubs: config.bootstrapAdminSubs,
      defaultRole: config.defaultRole,
    }),
    relyingParty,
    clientAssetsDir: resolve(here, '../../dist/client'),
    bundledIconsDir: resolve(here, '../../public/icons'),
    logger: config.env.LOG_LEVEL === 'silent' ? false : { level: config.env.LOG_LEVEL },
  })

  app.log.info(
    `WorldNotes server on http://${config.env.HOST}:${config.env.PORT} (auth ${config.authDisabled ? 'DISABLED' : 'OIDC'})`,
  )
  await app.listen({ host: config.env.HOST, port: config.env.PORT })
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
