// ─── Admin settings pages ────────────────────────────────────────────────────
// Server-rendered tabs (admins only): /admin (General) and /admin/<tab>, one
// page per tab, each loading only its own data; markup lives in
// render/admin-page.ts, inline scripts in render/admin-scripts.ts. Note: the
// header/footer bands are deliberately NOT rendered on any admin tab —
// broken or defaced branding must never bury the form used to recover it
// (site name still decorates the title/breadcrumb, which is escaped chrome).
// The same rule covers theme CSS: admin tabs never receive `themeCss`, so a
// broken theme can never bury the Themes gallery used to fix or deactivate it.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { renderLayout } from '../render/layout'
import { forbiddenBodyHtml, statusDocument, type StatusDeps } from '../render/status-page'
import type { AppSettings, SettingsService } from '../settings'
import type { NavLinksService } from '../render/nav'
import type { NavLink } from '../../shared/dto'
import type { ThemeService } from '../themes'
import type { MediaRepository } from '../db/media-repository'
import type { UsersRepository } from '../db/users-repository'
import type { OAuthRepository } from '../oauth/repository'
import type { PagesRepository } from '../db/repository'
import type { ReaderRenderer } from '../render/reader'
import type { RenderCache } from '../cache'
import type { ServerConfig } from '../config'
import {
  DIRTY_SCRIPT,
  ICON_SCRIPT,
  OAUTH_SCRIPT,
  SETTINGS_SCRIPT,
  THEMES_SCRIPT,
  USERS_SCRIPT,
} from '../render/admin-scripts'
import {
  ADMIN_TABS,
  accessBody,
  adminTabsNav,
  appearanceBody,
  generalBody,
  integrationsBody,
  usersBody,
  type AdminTab,
} from '../render/admin-page'

export interface AdminDeps {
  config: ServerConfig
  settings: SettingsService
  media: MediaRepository
  users: UsersRepository
  nav: NavLinksService
  /** Status-document seam (custom forbidden page): reader deps for the 403. */
  pages: PagesRepository
  cache: RenderCache
  render: ReaderRenderer
  /** Theme gallery store (listing only — writes go through /api/themes). */
  themes: ThemeService
  /** OAuth store when PUBLIC_URL enables the OAuth server; null otherwise. */
  oauth: OAuthRepository | null
}

/**
 * HTML-aware admin guard: anonymous gets the conventional 401 JSON (the
 * page is a known operator route, not a public surface); an authenticated
 * viewer/editor gets a readable 403 document (custom forbidden page when
 * designated), never a raw JSON blob. No sign-in link on this variant — the
 * caller is already authenticated.
 */
function requireAdminHtml(deps: AdminDeps) {
  return async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
    if (!req.user) {
      await reply.code(401).send({ error: 'unauthorized' })
      return
    }
    if (req.user.role === 'admin') return
    const s = deps.settings.get()
    const navLinks = await deps.nav.links()
    const statusDeps: StatusDeps = {
      layout: renderLayout,
      render: deps.render,
      pages: deps.pages,
      cache: deps.cache,
    }
    const html = await statusDocument(statusDeps, {
      kind: '403',
      title: 'Forbidden',
      fallbackHtml: forbiddenBodyHtml(),
      trail: [
        { href: '/', label: 'Home' },
        { href: '/admin', label: 'Admin settings' },
      ],
      customSlug: s.forbiddenSlug,
      chrome: chromeFor(req.user, s, navLinks, deps),
    })
    await reply
      .code(403)
      .header('content-type', 'text/html; charset=utf-8')
      .header('cache-control', 'no-store')
      .header('vary', 'Cookie')
      .send(html)
  }
}

function chromeFor(
  user: FastifyRequest['user'],
  s: AppSettings,
  navLinks: NavLink[],
  deps: AdminDeps,
) {
  return {
    user,
    authDisabled: deps.config.authDisabled,
    searchEnabled: s.searchEnabled,
    allPagesEnabled: s.allPagesEnabled,
    siteName: s.siteName,
    // Nav links are escaped chrome (unlike the raw bands omitted here):
    // they can never deface or bury the recovery form.
    navLinks,
    faviconMediaId: s.requireLogin && !user ? null : s.faviconMediaId,
  }
}

export async function registerAdminRoutes(app: FastifyInstance, deps: AdminDeps): Promise<void> {
  const { settings, media, users, nav } = deps

  /** The tab's body and the scripts it needs; only its own data is loaded. */
  async function tabContent(
    tab: AdminTab['id'],
    req: FastifyRequest,
    s: AppSettings,
    navLinks: NavLink[],
  ): Promise<{ body: string; scripts: string }> {
    switch (tab) {
      case 'general':
        return { body: generalBody(s, navLinks), scripts: SETTINGS_SCRIPT }
      case 'appearance':
        return {
          body: appearanceBody(s, await deps.themes.list(), {
            mediaId: s.faviconMediaId,
            row: s.faviconMediaId === null ? null : await media.get(s.faviconMediaId),
          }),
          scripts: SETTINGS_SCRIPT + ICON_SCRIPT + THEMES_SCRIPT,
        }
      case 'access':
        return {
          body: accessBody(s, {
            notFoundMissing: !!s.notFoundSlug && !(await deps.pages.get(s.notFoundSlug)),
            forbiddenMissing: !!s.forbiddenSlug && !(await deps.pages.get(s.forbiddenSlug)),
          }),
          scripts: SETTINGS_SCRIPT,
        }
      case 'users':
        return {
          body: usersBody(req.user, await users.list({ limit: 500 })),
          scripts: USERS_SCRIPT,
        }
      case 'integrations':
        return {
          body: integrationsBody(
            deps.oauth
              ? {
                  clients: await deps.oauth.listClients(),
                  grants: await deps.oauth.listGrants(),
                  users: await users.list({ limit: 500 }),
                }
              : null,
          ),
          scripts: OAUTH_SCRIPT,
        }
    }
  }

  async function renderTab(tab: AdminTab, req: FastifyRequest, reply: FastifyReply) {
    const s = settings.get()
    const navLinks = await nav.links()
    const { body, scripts } = await tabContent(tab.id, req, s, navLinks)
    const general = tab.id === 'general'
    const html = renderLayout({
      title: general ? 'Admin settings' : `${tab.label} — Admin settings`,
      body: `<h1>Admin settings</h1>` + adminTabsNav(tab.id) + body,
      trail: [
        { href: '/', label: 'Home' },
        { href: '/admin', label: 'Admin settings' },
        ...(general ? [] : [{ href: tab.path, label: tab.label }]),
      ],
      ...chromeFor(req.user, s, navLinks, deps),
      scripts: DIRTY_SCRIPT + scripts,
    })
    return reply
      .header('content-type', 'text/html; charset=utf-8')
      .header('cache-control', 'no-store')
      .send(html)
  }

  const guard = { preHandler: [requireAdminHtml(deps)] }
  app.get('/admin', guard, (req, reply) => renderTab(ADMIN_TABS[0], req, reply))
  // General has no /admin/general alias: it answers 404 like any unknown tab.
  app.get<{ Params: { tab: string } }>('/admin/:tab', guard, (req, reply) => {
    const tab = ADMIN_TABS.find((t) => t.id !== 'general' && t.id === req.params.tab)
    return tab ? renderTab(tab, req, reply) : reply.callNotFound()
  })
}
