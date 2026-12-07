// ─── Admin page inline scripts, run in happy-dom ─────────────────────────────

import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest'
import { DIRTY_SCRIPT, SETTINGS_SCRIPT, USERS_SCRIPT } from '../../server/render/admin-scripts'

const PAGE =
  '<form class="wn-admin-settings" id="site" data-dirty-scope>' +
  '<input type="text" name="siteName" value="  My Wiki ">' +
  '<input type="text" name="homeSlug" value="  welcome " data-trim>' +
  '<textarea name="headerHtml">  &lt;b&gt;hi&lt;/b&gt;\n</textarea>' +
  '<button type="submit">Save</button>' +
  '<p class="wn-admin-msg wn-admin-status" role="status" hidden></p>' +
  '</form>' +
  '<form class="wn-admin-settings" id="features" data-dirty-scope>' +
  '<input type="checkbox" name="searchEnabled" checked>' +
  '<input type="checkbox" name="allPagesEnabled">' +
  '<button type="submit">Save</button>' +
  '<p class="wn-admin-msg wn-admin-status" role="status" hidden></p>' +
  '</form>' +
  '<table><tbody><tr data-sub="u1" data-dirty-scope><td>' +
  '<select><option value="viewer">viewer</option><option value="editor" selected>editor</option></select>' +
  '<button type="button" class="wn-user-save">Save</button><p class="wn-user-msg" hidden></p>' +
  '</td></tr></tbody></table>'

function form(id: string): HTMLFormElement {
  return document.getElementById(id) as HTMLFormElement
}

function submit(id: string): void {
  form(id).dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
}

function status(id: string): HTMLElement {
  return form(id).querySelector('.wn-admin-status') as HTMLElement
}

function edit(el: Element): void {
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

/** True when leaving the page now would make the browser ask first. */
function leaveIsGuarded(): boolean {
  const e = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(e)
  return e.defaultPrevented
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
  new Function(DIRTY_SCRIPT + SETTINGS_SCRIPT + USERS_SCRIPT)()
})

afterEach(() => {
  for (const [target, type, fn] of listeners.splice(0)) target.removeEventListener(type, fn)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('admin settings cards', () => {
  it("sends only the submitted card's fields, trimming only data-trim inputs", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 200 }))
    submit('site')
    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce())
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/settings')
    expect((fetchMock.mock.calls[0]![1] as RequestInit).method).toBe('PUT')
    expect(JSON.parse((fetchMock.mock.calls[0]![1] as RequestInit).body as string)).toEqual({
      siteName: '  My Wiki ',
      homeSlug: 'welcome',
      headerHtml: '  <b>hi</b>\n',
    })
  })

  it('sends checkboxes as booleans', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 200 }))
    submit('features')
    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce())
    expect(JSON.parse((fetchMock.mock.calls[0]![1] as RequestInit).body as string)).toEqual({
      searchEnabled: true,
      allPagesEnabled: false,
    })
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
    edit(form('site').querySelector('[name=siteName]')!)
    expect(leaveIsGuarded()).toBe(true)
  })

  it('a successful save cleans its own card before reloading', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 200 }))
    edit(form('site').querySelector('[name=siteName]')!)
    submit('site')
    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce())
    expect(leaveIsGuarded()).toBe(false)
  })

  it("saving one card keeps another card's unsaved edits guarded, and confirms the save", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 200 }))
    edit(form('site').querySelector('[name=siteName]')!)
    form('features')
      .querySelector('[name=allPagesEnabled]')!
      .dispatchEvent(new Event('change', { bubbles: true }))
    submit('site')
    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce())
    expect(leaveIsGuarded()).toBe(true)
    // The leave prompt may cancel the reload: the card still says it saved.
    expect(status('site').textContent).toBe('Saved.')
  })

  it('a failed save keeps the card guarded', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ error: 'nope' }), { status: 400 }))
    edit(form('site').querySelector('[name=siteName]')!)
    submit('site')
    await vi.waitFor(() => expect(status('site').hidden).toBe(false))
    expect(leaveIsGuarded()).toBe(true)
  })

  it('a saved user role cleans its row without reloading', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 200 }))
    const row = document.querySelector('tr[data-sub]')!
    row.querySelector('select')!.dispatchEvent(new Event('change', { bubbles: true }))
    expect(leaveIsGuarded()).toBe(true)
    ;(row.querySelector('.wn-user-save') as HTMLButtonElement).click()
    await vi.waitFor(() => expect(row.querySelector('.wn-user-msg')!.textContent).toBe('Saved.'))
    expect(leaveIsGuarded()).toBe(false)
    expect(reload).not.toHaveBeenCalled()
  })
})
