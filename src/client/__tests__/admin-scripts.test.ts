// ─── Admin page inline scripts, run in happy-dom ─────────────────────────────
// The scripts run against the real tab markup (render/admin-page.ts), so a
// renamed hook (status line, data-trim, data-dirty-scope) fails here.

import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest'
import {
  DIRTY_SCRIPT,
  ICON_SCRIPT,
  OAUTH_SCRIPT,
  SETTINGS_SCRIPT,
  THEMES_SCRIPT,
  USERS_SCRIPT,
} from '../../server/render/admin-scripts'
import {
  appearanceBody,
  generalBody,
  integrationsBody,
  usersBody,
} from '../../server/render/admin-page'
import { DEFAULT_SETTINGS } from '../../server/settings'

const SETTINGS = { ...DEFAULT_SETTINGS, siteName: '  My Wiki ' }
const THEME = {
  id: 1,
  name: 'Dusk',
  description: '',
  css: 'a{}',
  createdAt: 0,
  updatedAt: 0,
  updatedBy: null,
}
const USER = {
  sub: 'u1',
  email: null,
  name: 'Ada',
  role: 'editor' as const,
  createdAt: 0,
  lastLoginAt: 0,
  updatedAt: 0,
  updatedBy: null,
}
const PAGE =
  generalBody(SETTINGS, []) +
  appearanceBody(SETTINGS, [THEME], { mediaId: null, row: null }) +
  usersBody(null, [USER]) +
  integrationsBody({ clients: [], grants: [], users: [] })

/** The settings form inside a card (`wn-card-<id>`). */
function form(card: string): HTMLFormElement {
  return document.querySelector(`#wn-card-${card} form`) as HTMLFormElement
}

function field(card: string, name: string): HTMLInputElement {
  return form(card).querySelector(`[name=${name}]`) as HTMLInputElement
}

function submit(card: string): void {
  form(card).dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
}

function status(card: string): HTMLElement {
  return form(card).querySelector('.wn-admin-status') as HTMLElement
}

function edit(el: Element, type = 'input'): void {
  el.dispatchEvent(new Event(type, { bubbles: true }))
}

function click(selector: string): void {
  ;(document.querySelector(selector) as HTMLElement).click()
}

/** True when leaving the page now would make the browser ask first. */
function leaveIsGuarded(): boolean {
  const e = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(e)
  return e.defaultPrevented
}

function sentBody(): unknown {
  return JSON.parse((fetchMock.mock.calls[0]![1] as RequestInit).body as string)
}

let fetchMock: Mock
let reload: Mock
const listeners: [EventTarget, string, EventListenerOrEventListenerObject][] = []

beforeEach(() => {
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
  reload = vi.fn()
  vi.spyOn(window.location, 'reload').mockImplementation(reload)
  // Record the scripts' document/window listeners so each test starts clean.
  for (const target of [window, document] as EventTarget[]) {
    const add = target.addEventListener.bind(target)
    vi.spyOn(target, 'addEventListener').mockImplementation((type, fn, opts) => {
      listeners.push([target, type, fn!])
      add(type, fn, opts)
    })
  }
  document.body.innerHTML = PAGE
  new Function(
    DIRTY_SCRIPT + SETTINGS_SCRIPT + ICON_SCRIPT + THEMES_SCRIPT + USERS_SCRIPT + OAUTH_SCRIPT,
  )()
})

afterEach(() => {
  for (const [target, type, fn] of listeners.splice(0)) target.removeEventListener(type, fn)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('admin settings cards', () => {
  it("sends only the submitted card's fields, trimming only the slugs", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 200 }))
    field('site', 'homeSlug').value = '  welcome '
    submit('site')
    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce())
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/settings')
    expect((fetchMock.mock.calls[0]![1] as RequestInit).method).toBe('PUT')
    expect(sentBody()).toEqual({ siteName: '  My Wiki ', homeSlug: 'welcome', navSlug: '' })
  })

  it('sends checkboxes as booleans and HTML bands untrimmed', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 200 }))
    submit('features')
    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce())
    expect(sentBody()).toEqual({ searchEnabled: true, allPagesEnabled: true })

    fetchMock.mockClear()
    field('bands', 'headerHtml').value = '  <b>hi</b>\n'
    field('bands', 'footerHtml').value = ''
    submit('bands')
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce())
    expect(sentBody()).toEqual({ headerHtml: '  <b>hi</b>\n', footerHtml: '' })
  })

  it("shows the API error in that card's status line and does not reload", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ error: 'invalid home slug' }), { status: 400 }),
    )
    submit('site')
    await vi.waitFor(() => expect(status('site').hidden).toBe(false))
    expect(status('site').textContent).toBe('Save failed — invalid home slug')
    expect(status('features').hidden).toBe(true)
    expect(reload).not.toHaveBeenCalled()
  })

  it('falls back to a generic message for a non-JSON failure, and names network errors', async () => {
    fetchMock.mockResolvedValueOnce(new Response('oops', { status: 500 }))
    submit('site')
    await vi.waitFor(() =>
      expect(status('site').textContent).toBe('Save failed — check the values and try again.'),
    )
    fetchMock.mockRejectedValueOnce(new TypeError('offline'))
    submit('features')
    await vi.waitFor(() =>
      expect(status('features').textContent).toBe('Save failed — network error.'),
    )
    expect(reload).not.toHaveBeenCalled()
  })
})

describe('unsaved-changes guard', () => {
  it('asks before leaving only once a card has unsaved edits', () => {
    expect(leaveIsGuarded()).toBe(false)
    edit(field('site', 'siteName'))
    expect(leaveIsGuarded()).toBe(true)
  })

  it('a successful save cleans its own card before reloading', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 200 }))
    edit(field('site', 'siteName'))
    submit('site')
    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce())
    expect(leaveIsGuarded()).toBe(false)
  })

  it("saving one card keeps another card's unsaved edits guarded, and confirms the save", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 200 }))
    edit(field('site', 'siteName'))
    edit(field('features', 'allPagesEnabled'), 'change')
    submit('site')
    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce())
    expect(leaveIsGuarded()).toBe(true)
    // The leave prompt may cancel the reload: the card still says it saved.
    expect(status('site').textContent).toBe('Saved.')
  })

  it('a failed save keeps the card guarded', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ error: 'nope' }), { status: 400 }))
    edit(field('site', 'siteName'))
    submit('site')
    await vi.waitFor(() => expect(status('site').hidden).toBe(false))
    expect(leaveIsGuarded()).toBe(true)
  })

  it('a saved user role cleans its row without reloading', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 200 }))
    const row = document.querySelector('tr[data-sub]')!
    edit(row.querySelector('select')!, 'change')
    expect(leaveIsGuarded()).toBe(true)
    click('tr[data-sub] .wn-user-save')
    await vi.waitFor(() => expect(row.querySelector('.wn-user-msg')!.textContent).toBe('Saved.'))
    expect(leaveIsGuarded()).toBe(false)
    expect(reload).not.toHaveBeenCalled()
  })

  it('saving a theme cleans its block; activating keeps pending edits guarded', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 200 }))
    edit(document.querySelector('[data-theme-id="1"] [name=themeCss]')!)
    click('[data-theme-id="1"] .wn-theme-activate')
    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce())
    expect(leaveIsGuarded()).toBe(true)

    click('[data-theme-id="1"] .wn-theme-save')
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(2))
    expect(fetchMock.mock.calls[1]![0]).toBe('/api/themes/1')
    expect(leaveIsGuarded()).toBe(false)
  })

  it('creating a theme cleans the new-theme block', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 201 }))
    edit(document.querySelector('#wn-theme-new [name=themeName]')!)
    click('#wn-theme-new .wn-theme-create')
    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce())
    expect(leaveIsGuarded()).toBe(false)
  })

  it('resetting the favicon cleans the favicon card', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 200 }))
    edit(document.getElementById('wn-icon-file')!, 'change')
    expect(leaveIsGuarded()).toBe(true)
    click('#wn-icon-remove')
    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce())
    expect(sentBody()).toEqual({ faviconMediaId: null })
    expect(leaveIsGuarded()).toBe(false)
  })

  it('creating an OAuth client cleans the new-client form before showing the secret', async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ client: { id: 'wnc_x' }, secret: 'wn_cs_s' }), {
        status: 201,
      }),
    )
    edit(document.getElementById('wn-oauth-name')!)
    expect(leaveIsGuarded()).toBe(true)
    click('#wn-oauth-create')
    await vi.waitFor(() =>
      expect(document.getElementById('wn-oauth-secret')!.textContent).toBe('wn_cs_s'),
    )
    expect(leaveIsGuarded()).toBe(false)
  })
})
