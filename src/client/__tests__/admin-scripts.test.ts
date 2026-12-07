// ─── Admin page inline scripts, run in happy-dom ─────────────────────────────

import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest'
import { SETTINGS_SCRIPT } from '../../server/render/admin-scripts'

const CARDS =
  '<form class="wn-admin-settings" id="site">' +
  '<input type="text" name="siteName" value="  My Wiki ">' +
  '<input type="text" name="homeSlug" value="  welcome " data-trim>' +
  '<textarea name="headerHtml">  &lt;b&gt;hi&lt;/b&gt;\n</textarea>' +
  '<button type="submit">Save</button>' +
  '<p class="wn-admin-msg wn-admin-status" role="status" hidden></p>' +
  '</form>' +
  '<form class="wn-admin-settings" id="features">' +
  '<input type="checkbox" name="searchEnabled" checked>' +
  '<input type="checkbox" name="allPagesEnabled">' +
  '<button type="submit">Save</button>' +
  '<p class="wn-admin-msg wn-admin-status" role="status" hidden></p>' +
  '</form>'

function form(id: string): HTMLFormElement {
  return document.getElementById(id) as HTMLFormElement
}

function submit(id: string): void {
  form(id).dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
}

function status(id: string): HTMLElement {
  return form(id).querySelector('.wn-admin-status') as HTMLElement
}

describe('admin settings cards', () => {
  let fetchMock: Mock
  let reload: Mock

  beforeEach(() => {
    fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    reload = vi.fn()
    vi.spyOn(window.location, 'reload').mockImplementation(reload)
    document.body.innerHTML = CARDS
    new Function(SETTINGS_SCRIPT)()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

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
