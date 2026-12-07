// ─── Admin settings page markup ──────────────────────────────────────────────
// The /admin tabs and their cards; routes/admin.ts loads each tab's data and
// serves it. Every admin-, user- or IdP-controlled string goes through
// escapeHtml. Leading newline in each textarea guards against the HTML
// parser swallowing a stored value's own first newline (it strips exactly
// one after the opening tag; this synthetic one is what gets stripped).

import { escapeHtml } from './layout'
import { ROLES } from '../../shared/roles'
import type { NavLink } from '../../shared/dto'
import type { AppSettings } from '../settings'
import { THEME_CSS_MAX, THEME_DESCRIPTION_MAX, THEME_NAME_MAX } from '../themes'
import type { ThemeRow } from '../db/themes-repository'
import type { MediaRow } from '../db/media-repository'
import type { UserRecord } from '../db/users-repository'
import type { OAuthClient, OAuthGrant } from '../oauth/repository'

/** Tab order = header order. General's only URL is /admin. */
export const ADMIN_TABS = [
  { id: 'general', path: '/admin', label: 'General' },
  { id: 'appearance', path: '/admin/appearance', label: 'Appearance' },
  { id: 'access', path: '/admin/access', label: 'Access' },
  { id: 'users', path: '/admin/users', label: 'Users' },
  { id: 'integrations', path: '/admin/integrations', label: 'Integrations' },
] as const

export type AdminTab = (typeof ADMIN_TABS)[number]

export function adminTabsNav(active: AdminTab['id']): string {
  return (
    `<nav class="wn-admin-tabs" aria-label="Admin sections">` +
    ADMIN_TABS.map(
      (t) => `<a href="${t.path}"${t.id === active ? ' aria-current="page"' : ''}>${t.label}</a>`,
    ).join('') +
    `</nav>`
  )
}

interface CardOptions {
  id: string
  /** Trusted markup (static titles only). */
  title: string
  /** Trusted markup: a short description under the title. */
  help?: string
  body: string
}

export function card({ id, title, help, body }: CardOptions): string {
  return (
    `<section class="wn-admin-card" id="${id}">` +
    `<h2>${title}</h2>` +
    (help ? `<p class="wn-admin-help">${help}</p>` : '') +
    body +
    `</section>`
  )
}

/**
 * A card whose fields are one settings form: its own Save button and status
 * line. The form's named controls are exactly what SETTINGS_SCRIPT sends, so
 * a save never carries another card's fields.
 */
export function settingsCard(o: Omit<CardOptions, 'body'> & { fields: string }): string {
  return card({
    id: o.id,
    title: o.title,
    help: o.help,
    body:
      `<form class="wn-admin-settings wn-admin-fields" data-dirty-scope>` +
      o.fields +
      `<div class="wn-admin-actions"><button type="submit">Save</button>` +
      `<p class="wn-admin-msg wn-admin-status" role="status" hidden></p></div>` +
      `</form>`,
  })
}

// ── General ──────────────────────────────────────────────────────────────────

export function generalBody(s: AppSettings, navLinks: NavLink[]): string {
  return (
    settingsCard({
      id: 'wn-card-site',
      title: 'Site',
      help: 'How the wiki names itself and which pages anchor it.',
      fields:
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
    }) +
    settingsCard({
      id: 'wn-card-features',
      title: 'Features',
      help: 'Reader tools linked from the site header.',
      fields:
        `<label class="checkbox"><input type="checkbox" name="searchEnabled"${
          s.searchEnabled ? ' checked' : ''
        }> Enable search</label>` +
        `<label class="checkbox"><input type="checkbox" name="allPagesEnabled"${
          s.allPagesEnabled ? ' checked' : ''
        }> Enable all pages listing</label>`,
    })
  )
}

// ── Appearance ───────────────────────────────────────────────────────────────

/** Fields shared by the edit blocks and the create form. */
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
 * — see routes/admin.ts), so a broken theme cannot bury this form.
 */
function themesCard(themes: ThemeRow[], activeId: number | null): string {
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
        `<details class="wn-theme" data-theme-id="${t.id}" data-dirty-scope${t.id === activeId ? ' open' : ''}>` +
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
  return card({
    id: 'wn-card-themes',
    title: 'Themes',
    help: `A theme is a CSS stylesheet appended after the default styles on the reader and the editor
       (never on these admin pages). It is raw, admin-trusted CSS shown to every visitor. Preview opens
       the site with that theme for you only.`,
    body:
      `<div class="wn-themes">` +
      `<p class="${active || activeId === null ? 'wn-admin-help' : 'wn-admin-msg'}">${status}</p>` +
      (blocks || `<p class="wn-admin-help">No themes yet \u2014 create one below.</p>`) +
      `<div id="wn-theme-new" class="wn-theme wn-theme-new" data-dirty-scope><h3>New theme</h3>` +
      themeFields(null) +
      `<div class="wn-theme-actions"><button type="button" class="wn-theme-create">Create theme</button></div>` +
      `<p class="wn-theme-msg wn-admin-msg" hidden></p></div>` +
      `</div>`,
  })
}

/** The favicon override: absent, healthy (thumbnail), or dangling. */
export interface FaviconState {
  mediaId: number | null
  row: MediaRow | null
}

function faviconCard({ mediaId, row }: FaviconState): string {
  // Row missing (dangling two-step/restore) → name the state so the
  // operator knows to re-upload.
  const state =
    mediaId === null
      ? '<p class="wn-admin-help">Using the bundled default icons.</p>'
      : row
        ? `<p class="wn-admin-help">Custom icon in use (<img src="/media/${mediaId}" alt="current icon" width="32" height="32">, ${row.width ?? '?'}\u00d7${row.height ?? '?'} ${row.mediaType}).</p>`
        : `<p class="wn-admin-msg">Icon override points at media #${mediaId}, which is missing \u2014 upload a new image to recover.</p>`
  return card({
    id: 'wn-card-favicon',
    title: 'Favicon',
    help: 'The icon browsers show in tabs, bookmarks and the installed app.',
    body:
      `<div class="wn-admin-fields" data-dirty-scope>` +
      state +
      `<label>Override icon (PNG / JPEG / GIF / WebP / ICO, one image)<input type="file" id="wn-icon-file" accept="image/png,image/jpeg,image/gif,image/webp,image/vnd.microsoft.icon"></label>` +
      `<div class="wn-admin-actions"><button type="button" id="wn-icon-upload">Upload icon</button>` +
      `<button type="button" id="wn-icon-remove">Use default icons</button></div>` +
      `<p id="wn-icon-msg" class="wn-admin-msg" hidden></p>` +
      `</div>`,
  })
}

export function appearanceBody(
  s: AppSettings,
  themes: ThemeRow[],
  favicon: FaviconState,
): string {
  return (
    themesCard(themes, s.activeThemeId) +
    faviconCard(favicon) +
    settingsCard({
      id: 'wn-card-bands',
      title: 'Header &amp; footer',
      help: 'Raw HTML shown to every reader above and below each page (never on these admin pages).',
      fields:
        `<label>Header HTML<textarea name="headerHtml" rows="4">\n${escapeHtml(
          s.headerHtml,
        )}</textarea></label>` +
        `<label>Footer HTML<textarea name="footerHtml" rows="4">\n${escapeHtml(
          s.footerHtml,
        )}</textarea></label>`,
    })
  )
}

// ── Access ───────────────────────────────────────────────────────────────────

/** Which designated status pages are missing (nav/fallback pattern: name
 *  the state so a typo or deleted page is visible without hunting for it). */
export interface StatusPagesState {
  notFoundMissing: boolean
  forbiddenMissing: boolean
}

function missingNote(label: string, slug: string | null, missing: boolean): string {
  return slug && missing
    ? `<p class="wn-admin-msg">The ${label} page \u201c${escapeHtml(slug)}\u201d does not exist yet —
           the built-in document stays in use until it does.</p>`
    : ''
}

export function accessBody(s: AppSettings, state: StatusPagesState): string {
  return (
    settingsCard({
      id: 'wn-card-sign-in',
      title: 'Sign-in',
      help: 'Off: anyone can read. On: only signed-in accounts can read, and anonymous visitors get the 403 page.',
      fields: `<label class="checkbox"><input type="checkbox" name="requireLogin"${
        s.requireLogin ? ' checked' : ''
      }> Login required (no anonymous reading)</label>`,
    }) +
    settingsCard({
      id: 'wn-card-status-pages',
      title: 'Status pages',
      help: 'Wiki pages whose content replaces the built-in \u201cPage not found\u201d and \u201cSign-in required\u201d documents.',
      fields:
        `<label>404 page (slug; its content renders on "Page not found")<input type="text" name="notFoundSlug" value="${escapeHtml(
          s.notFoundSlug ?? '',
        )}" placeholder="e.g. not-found" data-trim></label>` +
        `<label>403 page (slug; its content renders when sign-in is required)<input type="text" name="forbiddenSlug" value="${escapeHtml(
          s.forbiddenSlug ?? '',
        )}" placeholder="e.g. no-access" data-trim></label>` +
        `<p class="wn-admin-msg">Designated status pages are served to every visitor —
         including anonymous readers in login-only mode. Keep their content public-safe.</p>` +
        missingNote('404', s.notFoundSlug, state.notFoundMissing) +
        missingNote('403', s.forbiddenSlug, state.forbiddenMissing),
    })
  )
}

// ── Users ────────────────────────────────────────────────────────────────────

function formatLogin(ms: number): string {
  return new Date(ms).toISOString().slice(0, 16).replace('T', ' ') + 'Z'
}

/**
 * The Users table (admin-only surface). Every displayed string is
 * IdP-controlled (editable by the account holder) — all of it goes through
 * escapeHtml; this table would otherwise be a stored-XSS-to-admin sink.
 */
export function usersBody(user: { sub: string } | null, rows: UserRecord[]): string {
  const trs = rows
    .map(
      (u) =>
        `<tr data-sub="${escapeHtml(u.sub)}" data-dirty-scope>` +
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
  return card({
    id: 'wn-card-users',
    title: 'Users',
    help: `Revoking access means demoting to \u201cviewer\u201d: deleting the database row does not — the
       account re-provisions at the default role on its next request. The last remaining admin cannot be demoted.`,
    body: trs
      ? `<div class="wn-admin-table-wrap"><table class="wn-users-table"><thead><tr><th>Name</th><th>Email</th><th>Subject</th>` +
        `<th>Last login</th><th>Role</th></tr></thead><tbody>${trs}</tbody></table></div>`
      : `<p class="wn-admin-help">No one has signed in yet — accounts appear here after their first login.</p>`,
  })
}

// ── Integrations ─────────────────────────────────────────────────────────────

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
function oauthClientsCard(clients: OAuthClient[]): string {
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
  return card({
    id: 'wn-oauth-clients',
    title: 'OAuth clients',
    help: `Machine clients call the API or MCP server with their own credentials; MCP apps act for the
       user who connects them. Apps that identify with a metadata document (such as Claude) register
       themselves the first time a user connects them; block one to refuse it.`,
    body:
      (trs
        ? `<div class="wn-admin-table-wrap"><table class="wn-users-table"><thead><tr><th>Name</th><th>Client ID</th><th>Type</th>` +
          `<th>Surface</th><th>Role</th><th>Created</th><th>Last used</th><th></th></tr></thead>` +
          `<tbody>${trs}</tbody></table></div>`
        : `<p class="wn-admin-help">No clients yet.</p>`) +
      `<fieldset class="wn-admin-fieldset wn-admin-fields" data-dirty-scope><legend>New client</legend>` +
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
      `<button type="button" id="wn-oauth-secret-done">Done</button></div>`,
  })
}

/** Remembered consents: which user connected which MCP app. */
function mcpConnectionsCard(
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
  return card({
    id: 'wn-mcp-connections',
    title: 'MCP connections',
    help: `Revoking ends the app\u2019s access at once; the user is asked to approve it again
       the next time it connects.`,
    body: trs
      ? `<div class="wn-admin-table-wrap"><table class="wn-users-table"><thead><tr><th>User</th><th>App</th><th>Scopes</th>` +
        `<th>Connected</th><th>Last used</th><th></th></tr></thead><tbody>${trs}</tbody></table></div>`
      : `<p class="wn-admin-help">No one has connected an MCP app yet.</p>`,
  })
}

/** Null when PUBLIC_URL leaves the OAuth server off. */
export interface IntegrationsData {
  clients: OAuthClient[]
  grants: (OAuthGrant & { clientName: string })[]
  users: UserRecord[]
}

export function integrationsBody(data: IntegrationsData | null): string {
  if (!data) {
    return card({
      id: 'wn-oauth-clients',
      title: 'API &amp; MCP',
      body: `<p class="wn-admin-help">The token API and MCP server are off. Set <code>PUBLIC_URL</code>
             to this site's public origin to enable them.</p>`,
    })
  }
  return (
    oauthClientsCard(data.clients) +
    mcpConnectionsCard(data.grants, new Map(data.users.map((u) => [u.sub, u])))
  )
}
