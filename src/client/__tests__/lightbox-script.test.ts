// ─── Image lightbox inline script, run in happy-dom ──────────────────────────

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { EditorView } from '@codemirror/view'
import { LIGHTBOX_SCRIPT } from '../../server/render/lightbox'
import { defaultPlugins } from '../../core/plugins/defaults'
import { createEditorExtensions, createPageState } from '../../core/cm6/view'

// Every run adds one document listener; track them so tests stay isolated.
let added: [string, EventListenerOrEventListenerObject][] = []

function run(): void {
  const original = document.addEventListener.bind(document)
  const spy = vi
    .spyOn(document, 'addEventListener')
    .mockImplementation((type: string, fn: EventListenerOrEventListenerObject, opts?: unknown) => {
      added.push([type, fn])
      original(type, fn, opts as AddEventListenerOptions)
    })
  new Function(LIGHTBOX_SCRIPT)()
  spy.mockRestore()
}

const lightbox = (): HTMLDialogElement | null =>
  document.querySelector<HTMLDialogElement>('dialog.wn-lightbox')
const big = (): HTMLImageElement => lightbox()!.querySelector<HTMLImageElement>('img')!

function image(src: string, alt = 'alt'): HTMLImageElement {
  const img = document.createElement('img')
  img.className = 'wn-image-img'
  img.setAttribute('src', src)
  img.setAttribute('alt', alt)
  return img
}

function click(el: Element, init: MouseEventInit = {}): MouseEvent {
  const e = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init })
  el.dispatchEvent(e)
  return e
}

describe('image lightbox script', () => {
  beforeEach(() => {
    document.body.innerHTML = '<main><article class="wn-root wn-article"></article></main>'
  })

  afterEach(() => {
    for (const [type, fn] of added) document.removeEventListener(type, fn)
    added = []
    vi.unstubAllGlobals()
    document.body.innerHTML = ''
  })

  const article = (): HTMLElement => document.querySelector<HTMLElement>('article')!

  it('opens a modal dialog with the clicked image (src, alt, no-referrer)', () => {
    run()
    const img = article().appendChild(image('https://x.test/a.png', 'A map'))
    click(img)
    const dlg = lightbox()!
    expect(dlg.open).toBe(true)
    expect(dlg.getAttribute('aria-label')).toBe('Image viewer')
    expect(big().className).toBe('wn-lightbox-img')
    expect(big().getAttribute('src')).toBe('https://x.test/a.png')
    expect(big().getAttribute('alt')).toBe('A map')
    expect(big().getAttribute('referrerpolicy')).toBe('no-referrer')
    // Outside the article: live swaps never remove it.
    expect(dlg.parentElement).toBe(document.body)
  })

  it('a click inside the open dialog closes it; the next image reuses the dialog', () => {
    run()
    const a = article().appendChild(image('/media/1', 'one'))
    const b = article().appendChild(image('/media/2', 'two'))
    click(a)
    const dlg = lightbox()!
    click(big())
    expect(dlg.open).toBe(false)
    click(b)
    expect(document.querySelectorAll('dialog.wn-lightbox')).toHaveLength(1)
    expect(dlg.open).toBe(true)
    expect(big().getAttribute('src')).toBe('/media/2')
    expect(big().getAttribute('alt')).toBe('two')
  })

  it('keeps working after the article is swapped (live reader)', () => {
    run()
    const fresh = document.createElement('article')
    fresh.className = 'wn-root wn-article'
    fresh.appendChild(image('/media/9'))
    article().replaceWith(fresh)
    click(fresh.querySelector('img')!)
    expect(lightbox()!.open).toBe(true)
    expect(big().getAttribute('src')).toBe('/media/9')
  })

  it.each([
    [
      'a non-engine image',
      () => {
        const img = document.createElement('img')
        img.setAttribute('src', '/icon.png')
        return article().appendChild(img)
      },
      {},
    ],
    [
      'an image inside a link',
      () => {
        const a = article().appendChild(document.createElement('a'))
        a.setAttribute('href', '/elsewhere')
        return a.appendChild(image('/media/1'))
      },
      {},
    ],
    ['a non-primary button', () => article().appendChild(image('/media/1')), { button: 1 }],
  ] as const)('ignores %s', (_name, make, init) => {
    run()
    click(make(), init)
    expect(lightbox()).toBeNull()
  })

  it('ignores a click another handler already consumed', () => {
    run()
    const img = article().appendChild(image('/media/1'))
    img.addEventListener('click', (e) => e.preventDefault())
    click(img)
    expect(lightbox()).toBeNull()
  })

  it('does nothing without <dialog> support (image stays inline)', () => {
    vi.stubGlobal('HTMLDialogElement', undefined)
    run()
    expect(added).toHaveLength(0)
    click(article().appendChild(image('/media/1')))
    expect(lightbox()).toBeNull()
  })

  it('opens from the editor image widget without touching text or selection', () => {
    run()
    const host = document.body.appendChild(document.createElement('div'))
    const ext = createEditorExtensions({ plugins: defaultPlugins, callbacks: {} })
    const doc = '![a](https://x.test/a.png)\nx'
    const view = new EditorView({ parent: host, state: createPageState(doc, ext) })
    try {
      view.dispatch({ selection: { anchor: doc.length } }) // image line collapsed
      const before = view.state.selection
      const widget = host.querySelector<HTMLImageElement>('img.wn-image-img')!
      click(widget)
      expect(lightbox()!.open).toBe(true)
      expect(big().getAttribute('src')).toBe('https://x.test/a.png')
      expect(view.state.doc.toString()).toBe(doc)
      expect(view.state.selection.eq(before)).toBe(true)
    } finally {
      view.destroy()
    }
  })
})
