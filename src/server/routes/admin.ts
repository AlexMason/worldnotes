// ─── Admin settings page ─────────────────────────────────────────────────────
// Server-rendered form (any authenticated user) to toggle search, set the
// default home page, and edit site branding (name + raw header/footer HTML).
// The form PUTs /api/settings and reloads on success. Note: the header/footer
// bands are deliberately NOT rendered on /admin itself — broken or defaced
// branding must never bury the form used to recover it (site name still
// decorates the title/breadcrumb, which is escaped chrome). The same rule
// covers theme CSS: /admin never receives `themeCss`, so a broken theme can
// never bury the Themes gallery used to fix or deactivate it.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { renderLayout, escapeHtml } from '../render/layout'
import { forbiddenBodyHtml, statusDocument, type StatusDeps } from '../render/status-page'
import { ROLES } from '../../shared/roles'
import type { SettingsService } from '../settings'
import type { NavLinksService } from '../render/nav'
import type { ThemeService } from '../themes'
import { THEME_CSS_MAX, THEME_DESCRIPTION_MAX, THEME_NAME_MAX } from '../themes'
import type { ThemeRow } from '../db/themes-repository'
import type { MediaRepository } from '../db/media-repository'
import type { UserRecord, UsersRepository } from '../db/users-repository'
import type { OAuthClient, OAuthGrant, OAuthRepository } from '../oauth/repository'
import type { PagesRepository } from '../db/repository'
import type { ReaderRenderer } from '../render/reader'
import type { RenderCache } from '../cache'
import type { ServerConfig } from '../config'
import {
  ICON_SCRIPT,
  OAUTH_SCRIPT,
  SETTINGS_SCRIPT,
  THEMES_SCRIPT,
  USERS_SCRIPT,
} from '../render/admin-scripts'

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
  s: ReturnType<SettingsService['get']>,
  navLinks: Awaited<ReturnType<NavLinksService['links']>>,
  deps: AdminDeps,
) {
  return {
    user,
    authDisabled: deps.config.authDisabled,
    searchEnabled: s.searchEnabled,
    allPagesEnabled: s.allPagesEnabled,
    siteName: s.siteName,
    navLinks,
    faviconMediaId: s.requireLogin && !user ? null : s.faviconMediaId,
  }
}

/** Fields shared by the edit blocks and the create form. The leading newline
 *  in the textarea survives the HTML parser's first-newline strip. */
function themeFields(theme: ThemeRow | null): string {
  return (
    `<label>Name<input type="text" name="themeName" maxlength="${THEME_NAME_MAX}" value="${escapeHtml(
      theme?.name ?? '',
    )}" placeholder="e.g. Midnight"></label>` +
    `<label>Description (optional)<input type="text" name="themeDescription" maxlength="${THEME_DESCRIPTION_MAX}" value="${escapeHtml(
      theme?.description ?? '',
    )}"></label>` +
    `<label>CSS (up to ${THEME_CSS_MAX} characters)<textarea class="wn-theme-css" name="themeCss" rows="12" spellcheck="false">\n${escapeHtml(
      theme?.css ?? '',
    )}</textarea></label>`
  )
}

/**
 * The Themes gallery. Names/descriptions/CSS are admin-authored but still go
 * through escapeHtml — the CSS is shown as text in a textarea, never emitted
 * as markup. NOTE: /admin itself never applies the active theme (anti-lockout
 * — see the file header), so a broken theme cannot bury this form.
 */
function themesSection(themes: ThemeRow[], activeId: number | null): string {
  const active = activeId === null ? null : (themes.find((t) => t.id === activeId) ?? null)
  const status =
    activeId === null
      ? 'No theme is active — readers and editors see the default look.'
      : active
        ? `Active theme: \u201c${escapeHtml(active.name)}\u201d.`
        : `The active theme (#${activeId}) no longer exists — the default look is in use.`
  const blocks = themes
    .map(
      (t) =>
        `<details class="wn-theme" data-theme-id="${t.id}"${t.id === activeId ? ' open' : ''}>` +
        `<summary>${escapeHtml(t.name)}${
          t.id === activeId ? ' <span class="wn-theme-badge">active</span>' : ''
        }${t.description ? ` \u2014 <span class="wn-theme-desc">${escapeHtml(t.description)}</span>` : ''}</summary>` +
        themeFields(t) +
        `<div class="wn-theme-actions">` +
        `<button type="button" class="wn-theme-save">Save theme</button>` +
        (t.id === activeId
          ? `<button type="button" class="wn-theme-deactivate">Deactivate</button>`
          : `<button type="button" class="wn-theme-activate">Activate</button>`) +
        `<a class="wn-theme-preview" href="/?previewTheme=${t.id}" target="_blank" rel="noopener">Preview</a>` +
        `<button type="button" class="wn-theme-delete">Delete</button>` +
        `</div>` +
        `<p class="wn-theme-msg wn-admin-msg" hidden></p>` +
        `</details>`,
    )
    .join('')
  return (
    `<section class="wn-admin-form wn-themes" style="margin-top:2rem">` +
    `<h2>Themes</h2>` +
    `<p class="wn-admin-msg">${status}</p>` +
    `<p class="wn-admin-msg">A theme is a CSS stylesheet appended after the default styles on the reader and the editor
       (never on this page). It is raw, admin-trusted CSS shown to every visitor. Preview opens the site
       with that theme for you only.</p>` +
    (blocks || `<p class="wn-admin-msg">No themes yet \u2014 create one below.</p>`) +
    `<div id="wn-theme-new" class="wn-theme wn-theme-new"><h3>New theme</h3>` +
    themeFields(null) +
    `<div class="wn-theme-actions"><button type="button" class="wn-theme-create">Create theme</button></div>` +
    `<p class="wn-theme-msg wn-admin-msg" hidden></p></div>` +
    `</section>`
  )
}
function formatLogin(ms: number): string {
  return new Date(ms).toISOString().slice(0, 16).replace('T', ' ') + 'Z'
}

/**
 * The Users table (admin-only surface). Every displayed string is
 * IdP-controlled (editable by the account holder) — all of it goes through
 * escapeHtml; this table would otherwise be a stored-XSS-to-admin sink.
 */
function usersSection(user: { sub: string } | null, rows: UserRecord[]): string {
  const trs = rows
    .map(
      (u) =>
        `<tr data-sub="${escapeHtml(u.sub)}">` +
        `<td>${escapeHtml(u.name ?? '\u2014')}</td>` +
        `<td>${escapeHtml(u.email ?? '\u2014')}</td>` +
        `<td><code>${escapeHtml(u.sub)}</code>${
          user && u.sub === user.sub ? ' <em>(you)</em>' : ''
        }</td>` +
        `<td>${formatLogin(u.lastLoginAt)}</td>` +
        `<td><label class="wn-user-role"><span class="wn-visually-hidden">Role for</span>` +
        `<select aria-label="Role for ${escapeHtml(u.sub)}">` +
        ROLES.map(
          (r) => `<option value="${r}"${r === u.role ? ' selected' : ''}>${r}</option>`,
        ).join('') +
        `</select></label>` +
        `<button type="button" class="wn-user-save">Save</button>` +
        `<p class="wn-user-msg wn-admin-msg" hidden></p></td>` +
        `</tr>`,
    )
    .join('')
  return (
    `<section class="wn-admin-form" style="margin-top:2rem">` +
    `<h2>Users</h2>` +
    (trs
      ? `<table class="wn-users-table"><thead><tr><th>Name</th><th>Email</th><th>Subject</th>` +
        `<th>Last login</th><th>Role</th></tr></thead><tbody>${trs}</tbody></table>`
      : `<p class="wn-admin-msg">No one has signed in yet — accounts appear here after their first login.</p>`) +
    `<p class="wn-admin-msg">Revoking access means demoting to “viewer”: deleting the database row does not — the
       account re-provisions at the default role on its next request. The last remaining admin cannot be demoted.</p>` +
    `</section>`
  )
}

const KIND_LABELS: Record<OAuthClient['kind'], string> = {
  confidential: 'Machine',
  public: 'MCP app',
  cimd: 'MCP app (metadata document)',
}

const formatWhen = (ms: number | null): string => (ms === null ? '\u2014' : formatLogin(ms))

/**
 * OAuth clients: create machine (client-credentials) clients and MCP apps,
 * rotate secrets, delete, block self-registered (CIMD) apps. Names and
 * redirect URIs of CIMD apps come from a remote document — escaped like
 * every other string here.
 */
function oauthClientsSection(clients: OAuthClient[]): string {
  const actions = (c: OAuthClient): string => {
    if (c.kind === 'cimd') {
      return c.blockedAt === null
        ? `<button type="button" data-action="block">Block</button>`
        : `<button type="button" data-action="unblock">Unblock</button>`
    }
    return (
      (c.kind === 'confidential'
        ? `<button type="button" data-action="rotate">Rotate secret</button> `
        : '') + `<button type="button" data-action="delete">Delete</button>`
    )
  }
  const trs = clients
    .map(
      (c) =>
        `<tr data-client-id="${escapeHtml(c.id)}">` +
        `<td>${escapeHtml(c.name)}${c.blockedAt !== null ? ' <em>(blocked)</em>' : ''}</td>` +
        `<td><code>${escapeHtml(c.id)}</code></td>` +
        `<td>${KIND_LABELS[c.kind]}</td>` +
        `<td>${c.surface === 'api' ? 'API' : 'MCP'}</td>` +
        `<td>${c.role ?? 'user’s role'}</td>` +
        `<td>${formatWhen(c.createdAt)}</td>` +
        `<td>${formatWhen(c.lastUsedAt)}</td>` +
        `<td>${actions(c)}<p class="wn-oauth-msg wn-admin-msg" hidden></p></td>` +
        `</tr>`,
    )
    .join('')
  return (
    `<section id="wn-oauth-clients" class="wn-admin-form" style="margin-top:2rem">` +
    `<h2>OAuth clients</h2>` +
    (trs
      ? `<table class="wn-users-table"><thead><tr><th>Name</th><th>Client ID</th><th>Type</th>` +
        `<th>Surface</th><th>Role</th><th>Created</th><th>Last used</th><th></th></tr></thead>` +
        `<tbody>${trs}</tbody></table>`
      : `<p class="wn-admin-msg">No clients yet.</p>`) +
    `<fieldset class="wn-admin-fieldset"><legend>New client</legend>` +
    `<label>Name<input type="text" id="wn-oauth-name" maxlength="100"></label>` +
    `<label>Type<select id="wn-oauth-type">` +
    `<option value="machine">Machine (client credentials; scripts, services, agents)</option>` +
    `<option value="app">MCP app (users sign in; redirect URIs below)</option></select></label>` +
    `<label>Surface (machine)<select id="wn-oauth-surface">` +
    `<option value="api">API (/api/v1)</option><option value="mcp">MCP (/mcp)</option></select></label>` +
    `<label>Role (machine)<select id="wn-oauth-role">` +
    `<option value="editor">editor</option><option value="viewer">viewer</option></select></label>` +
    `<label>Redirect URIs (MCP app, one per line)<textarea id="wn-oauth-redirects" rows="3"></textarea></label>` +
    `<button type="button" id="wn-oauth-create">Create client</button>` +
    `<p id="wn-oauth-create-msg" class="wn-admin-msg" hidden></p>` +
    `</fieldset>` +
    `<div id="wn-oauth-secret-panel" hidden><p class="wn-admin-msg"><strong>Copy this client secret now — it is not shown again.</strong></p>` +
    `<p>Client ID <code id="wn-oauth-new-id"></code></p><p>Secret <code id="wn-oauth-secret"></code></p>` +
    `<button type="button" id="wn-oauth-secret-done">Done</button></div>` +
    `<p class="wn-admin-msg">MCP apps that identify with a metadata document (such as Claude) register
       themselves the first time a user connects them; block one to refuse it.</p>` +
    `</section>`
  )
}

/** Remembered consents: which user connected which MCP app. */
function mcpConnectionsSection(
  grants: (OAuthGrant & { clientName: string })[],
  users: ReadonlyMap<string, UserRecord>,
): string {
  const trs = grants
    .map((g) => {
      const u = users.get(g.userSub)
      const who = u?.name ?? u?.email ?? g.userSub
      return (
        `<tr data-grant-id="${g.id}">` +
        `<td>${escapeHtml(who)}${who !== g.userSub ? ` <code>${escapeHtml(g.userSub)}</code>` : ''}</td>` +
        `<td>${escapeHtml(g.clientName)}</td>` +
        `<td>${escapeHtml(g.scopes.join(' '))}</td>` +
        `<td>${formatWhen(g.createdAt)}</td>` +
        `<td>${formatWhen(g.lastUsedAt)}</td>` +
        `<td><button type="button" data-action="revoke">Revoke</button>` +
        `<p class="wn-oauth-msg wn-admin-msg" hidden></p></td>` +
        `</tr>`
      )
    })
    .join('')
  return (
    `<section id="wn-mcp-connections" class="wn-admin-form" style="margin-top:2rem">` +
    `<h2>MCP connections</h2>` +
    (trs
      ? `<table class="wn-users-table"><thead><tr><th>User</th><th>App</th><th>Scopes</th>` +
        `<th>Connected</th><th>Last used</th><th></th></tr></thead><tbody>${trs}</tbody></table>`
      : `<p class="wn-admin-msg">No one has connected an MCP app yet.</p>`) +
    `<p class="wn-admin-msg">Revoking ends the app’s access at once; the user is asked to approve it again
       the next time it connects.</p>` +
    `</section>`
  )
}

/**
 * One settings card: its own form, Save button and status line. The form's
 * named controls are exactly what SETTINGS_SCRIPT sends, so a save never
 * carries another card's fields.
 */
function settingsForm(title: string, fields: string): string {
  return (
    `<form class="wn-admin-form wn-admin-settings">` +
    `<h2>${title}</h2>` +
    fields +
    `<button type="submit">Save</button>` +
    `<p class="wn-admin-msg wn-admin-status" role="status" hidden></p>` +
    `</form>`
  )
}

export async function registerAdminRoutes(app: FastifyInstance, deps: AdminDeps): Promise<void> {
  const { config, settings, media, users, nav } = deps

  app.get('/admin', { preHandler: [requireAdminHtml(deps)] }, async (req, reply) => {
    const s = settings.get()
    const navLinks = await nav.links()
    // Icon state: override row healthy → thumbnail; row missing (dangling
    // two-step/restore) → name the state so the operator knows to re-upload.
    let iconState = '<p class="wn-admin-msg">Using the bundled default icons.</p>'
    if (s.faviconMediaId !== null) {
      const row = await media.get(s.faviconMediaId)
      iconState = row
        ? `<p class="wn-admin-msg">Custom icon in use (<img src="/media/${s.faviconMediaId}" alt="current icon" width="32" height="32">, ${row.width ?? '?'}\u00d7${row.height ?? '?'} ${row.mediaType}).</p>`
        : `<p class="wn-admin-msg">Icon override points at media #${s.faviconMediaId}, which is missing \u2014 upload a new image to recover.</p>`
    }
    // Status-page designation state (nav/fallback pattern: name the state
    // so a typo or deleted page is visible without hunting for it).
    const statusNote = async (label: string, slug: string | null): Promise<string> => {
      if (!slug) return ''
      const exists = await deps.pages.get(slug)
      return exists
        ? ''
        : `<p class="wn-admin-msg">The ${label} page \u201c${escapeHtml(slug)}\u201d does not exist yet —
           the built-in document stays in use until it does.</p>`
    }
    const userRows = await users.list({ limit: 500 })
    // Leading newline in each textarea guards against the HTML parser
    // swallowing a stored value's own first newline (it strips exactly one
    // after the opening tag; this synthetic one is what gets stripped).
    const body =
      `<h1>Admin settings</h1>` +
      settingsForm(
        'Site',
        `<label>Site name (tab title + breadcrumb home label)<input type="text" name="siteName" value="${escapeHtml(
          s.siteName,
        )}" placeholder="WorldNotes"></label>` +
          `<label>Home page (slug; blank shows the page index)<input type="text" name="homeSlug" value="${escapeHtml(
            s.homeSlug ?? '',
          )}" placeholder="e.g. home" data-trim></label>` +
          `<label>Nav page (slug; its top-level list links appear in the site header)` +
          `<input type="text" name="navSlug" value="${escapeHtml(
            s.navSlug ?? '',
          )}" placeholder="e.g. nav" data-trim></label>` +
          // Silent-empty nav is a support magnet: name the state when the page
          // yields nothing (missing page, or no top-level links found).
          (s.navSlug && navLinks.length === 0
            ? `<p class="wn-admin-msg">No nav links found on \u201c${escapeHtml(s.navSlug)}\u201d \u2014
           the page must exist and its top-level list items must contain page
           links.</p>`
            : ''),
      ) +
      settingsForm(
        'Features',
        `<label class="checkbox"><input type="checkbox" name="searchEnabled"${
          s.searchEnabled ? ' checked' : ''
        }> Enable search</label>` +
          `<label class="checkbox"><input type="checkbox" name="allPagesEnabled"${
            s.allPagesEnabled ? ' checked' : ''
          }> Enable all pages listing</label>`,
      ) +
      settingsForm(
        'Header &amp; footer',
        `<label>Header HTML (raw, shown to all readers at the top of every page)<textarea name="headerHtml" rows="4">\n${escapeHtml(
          s.headerHtml,
        )}</textarea></label>` +
          `<label>Footer HTML (raw, shown to all readers at the bottom of every page)<textarea name="footerHtml" rows="4">\n${escapeHtml(
            s.footerHtml,
          )}</textarea></label>`,
      ) +
      settingsForm(
        'Sign-in',
        `<label class="checkbox"><input type="checkbox" name="requireLogin"${
          s.requireLogin ? ' checked' : ''
        }> Login required (no anonymous reading)</label>`,
      ) +
      settingsForm(
        'Status pages',
        `<label>404 page (slug; its content renders on "Page not found")<input type="text" name="notFoundSlug" value="${escapeHtml(
          s.notFoundSlug ?? '',
        )}" placeholder="e.g. not-found" data-trim></label>` +
          `<label>403 page (slug; its content renders when sign-in is required)<input type="text" name="forbiddenSlug" value="${escapeHtml(
            s.forbiddenSlug ?? '',
          )}" placeholder="e.g. no-access" data-trim></label>` +
          `<p class="wn-admin-msg">Designated status pages are served to every visitor —
         including anonymous readers in login-only mode. Keep their content public-safe.</p>` +
          (await statusNote('404', s.notFoundSlug)) +
          (await statusNote('403', s.forbiddenSlug)),
      ) +
      `<section class="wn-admin-form" style="margin-top:2rem">` +
      `<h2>Favicon</h2>` +
      iconState +
      `<label>Override icon (PNG / JPEG / GIF / WebP / ICO, one image)<input type="file" id="wn-icon-file" accept="image/png,image/jpeg,image/gif,image/webp,image/vnd.microsoft.icon"></label>` +
      `<div class="wn-admin-icon-actions"><button type="button" id="wn-icon-upload">Upload icon</button>` +
      `<button type="button" id="wn-icon-remove">Use default icons</button></div>` +
      `<p id="wn-icon-msg" class="wn-admin-msg" hidden></p>` +
      `</section>` +
      themesSection(await deps.themes.list(), s.activeThemeId) +
      usersSection(req.user, userRows) +
      (deps.oauth
        ? oauthClientsSection(await deps.oauth.listClients()) +
          mcpConnectionsSection(
            await deps.oauth.listGrants(),
            new Map(userRows.map((u) => [u.sub, u])),
          )
        : `<section class="wn-admin-form" style="margin-top:2rem"><h2>OAuth clients</h2>` +
          `<p class="wn-admin-msg">The token API and MCP server are off. Set <code>PUBLIC_URL</code>
             to this site's public origin to enable them.</p></section>`)

    const html = renderLayout({
      title: 'Admin settings',
      body,
      trail: [
        { href: '/', label: 'Home' },
        { href: '/admin', label: 'Admin settings' },
      ],
      user: req.user,
      authDisabled: config.authDisabled,
      searchEnabled: s.searchEnabled,
      allPagesEnabled: s.allPagesEnabled,
      siteName: s.siteName,
      // Nav links are escaped chrome (unlike the raw bands omitted here):
      // they can never deface or bury the recovery form.
      navLinks,
      faviconMediaId: s.requireLogin && !req.user ? null : s.faviconMediaId,
      scripts: SETTINGS_SCRIPT + ICON_SCRIPT + THEMES_SCRIPT + USERS_SCRIPT + OAUTH_SCRIPT,
    })
    return reply
      .header('content-type', 'text/html; charset=utf-8')
      .header('cache-control', 'no-store')
      .send(html)
  })
}
