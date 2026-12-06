// ─── Reader live-update inline script, run in happy-dom ──────────────────────

import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest'
import { JITTER_MS, liveReaderScript } from '../../server/render/live-reader'

class FakeEventSource {
  static last: FakeEventSource | null = null
  readonly listeners = new Map<string, ((e: { data: string }) => void)[]>()
  closed = false
  constructor(readonly url: string) {
    FakeEventSource.last = this
  }
  addEventListener(type: string, fn: (e: { data: string }) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn])
  }
  close(): void {
    this.closed = true
  }
  emit(state: unknown): void {
    for (const fn of this.listeners.get('page') ?? []) fn({ data: JSON.stringify(state) })
  }
}

const READER_BODY =
  '<header class="wn-view-bar"><nav class="wn-crumbs"><a href="/">Home</a></nav></header>' +
  '<main><div class="wn-site-header">band</div>' +
  '<article class="wn-root wn-article"><p>old text</p></article></main>'

function readerDoc(title: string, crumb: string, article: string): string {
  return (
    `<!doctype html><html><head><title>${title}</title></head><body>` +
    `<header class="wn-view-bar"><nav class="wn-crumbs">${crumb}</nav></header>` +
    `<main><article class="wn-root wn-article">${article}</article></main></body></html>`
  )
}

function run(slug: string, version: number): FakeEventSource {
  new Function(liveReaderScript(slug, version))()
  return FakeEventSource.last!
}

describe('reader live script', () => {
  let fetchMock: Mock

  beforeEach(() => {
    FakeEventSource.last = null
    vi.stubGlobal('EventSource', FakeEventSource)
    fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    document.title = 'Old — Site'
    document.body.innerHTML = READER_BODY
    // No jitter by default (each test that cares sets its own).
    vi.spyOn(Math, 'random').mockReturnValue(0)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('follows the page stream by slug', () => {
    const es = run('notes/a b', 3)
    expect(es.url).toBe('/api/page-events?slug=notes%2Fa%20b')
  })

  it('ignores the version it already shows', () => {
    const es = run('page', 3)
    es.emit({ version: 3 })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('swaps article, breadcrumbs and title in place on a newer version', async () => {
    fetchMock.mockResolvedValue(
      new Response(readerDoc('New — Site', '<a href="/">Home</a> / New', '<p>new text</p>')),
    )
    const es = run('page', 3)
    es.emit({ version: 4 })
    await vi.waitFor(() => expect(document.title).toBe('New — Site'))
    expect(fetchMock).toHaveBeenCalledWith(expect.any(String), {
      cache: 'no-cache',
      credentials: 'same-origin',
    })
    expect(document.querySelector('article.wn-article')!.innerHTML).toBe('<p>new text</p>')
    expect(document.querySelector('.wn-crumbs')!.textContent).toBe('Home / New')
    // Chrome outside the swapped regions stays.
    expect(document.querySelector('.wn-site-header')!.textContent).toBe('band')
    // The new version is now the shown one.
    es.emit({ version: 4 })
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it('leaves the page intact when the fetch fails or is not a reader page', async () => {
    fetchMock
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(new Response('<html><body><div id="wn-app"></div></body></html>'))
    const es = run('page', 3)
    es.emit({ version: 4 })
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce())
    es.emit({ version: 5 })
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    await Promise.resolve()
    expect(document.body.innerHTML).toBe(READER_BODY)
    expect(document.title).toBe('Old — Site')
  })

  it('retries a version whose fetch failed when the stream re-sends it', async () => {
    fetchMock
      .mockRejectedValueOnce(new Error('502 during deploy'))
      .mockResolvedValueOnce(new Response(readerDoc('New — Site', 'Home', '<p>new text</p>')))
    const es = run('page', 3)
    es.emit({ version: 4 })
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce())
    // Reconnect: the stream sends the current state again.
    es.emit({ version: 4 })
    await vi.waitFor(() => expect(document.title).toBe('New — Site'))
  })

  it('fetches again for a newer version that arrived mid-fetch', async () => {
    let first!: (r: Response) => void
    fetchMock
      .mockImplementationOnce(() => new Promise<Response>((r) => (first = r)))
      .mockResolvedValueOnce(new Response(readerDoc('V5 — Site', 'Home', '<p>v5</p>')))
    const es = run('page', 3)
    es.emit({ version: 4 })
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce())
    es.emit({ version: 5 }) // while v4 is still loading
    first(new Response(readerDoc('V4 — Site', 'Home', '<p>v4</p>')))
    await vi.waitFor(() => expect(document.title).toBe('V5 — Site'))
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('waits a random delay of up to JITTER_MS before refetching', async () => {
    vi.useFakeTimers()
    try {
      vi.spyOn(Math, 'random').mockReturnValue(0.5)
      fetchMock.mockResolvedValue(new Response(readerDoc('New — Site', 'Home', '<p>new</p>')))
      const es = run('page', 3)
      es.emit({ version: 4 })
      await vi.advanceTimersByTimeAsync(JITTER_MS / 2 - 1)
      expect(fetchMock).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(fetchMock).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
  })

  it('goes to the new address when the page moved', () => {
    const replace = vi.spyOn(window.location, 'replace').mockImplementation(vi.fn())
    const es = run('old', 3)
    es.emit({ version: null, movedTo: 'new place/sub' })
    expect(replace).toHaveBeenCalledWith('/new%20place/sub')
    expect(es.closed).toBe(true)
  })

  it('reloads when the page was deleted', () => {
    const reload = vi.spyOn(window.location, 'reload').mockImplementation(vi.fn())
    const es = run('page', 3)
    es.emit({ version: null })
    expect(reload).toHaveBeenCalledOnce()
    expect(es.closed).toBe(true)
  })
})
