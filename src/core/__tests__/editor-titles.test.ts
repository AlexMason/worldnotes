// @vitest-environment happy-dom

// ─── Page titles in the editor breadcrumb + onTitleChange ────────────────────
// Real editor mount with a fake PageTitleResolver: loaded pages are named from
// their buffer (live), unloaded ancestors from the resolver, else their slug.

import { describe, it, expect, afterEach, vi } from 'vitest'
import { EditorView } from '@codemirror/view'
import { createEditor } from '../editor'
import { createMemoryPageStore } from '../memory-page-store'
import type { PageTitleResolver } from '../types'

function fakeTitles(initial: Record<string, string>) {
  const answers = new Map(Object.entries(initial))
  const listeners = new Set<() => void>()
  const requested: string[] = []
  const resolver: PageTitleResolver = {
    title: (slug) => answers.get(slug),
    request: (slugs) => {
      requested.push(...slugs)
    },
    onChange: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
  return {
    resolver,
    requested,
    answer(slug: string, title: string) {
      answers.set(slug, title)
      for (const listener of [...listeners]) listener()
    },
  }
}

async function mount(fake: ReturnType<typeof fakeTitles>, pages: Record<string, string>) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const titles: string[] = []
  const trails: string[][] = []
  const instance = await createEditor(container, {
    pageStore: createMemoryPageStore(pages),
    saveDebounceMs: 5000,
    initialPage: 'lore/gods/old',
    homeSlug: 'home',
    pageTitles: fake.resolver,
    onTitleChange: (title) => titles.push(title),
    onTrailChange: (trail) => trails.push(trail),
  }).mount()
  const view = EditorView.findFromDOM(container.querySelector<HTMLElement>('.cm-editor')!)!
  const type = (text: string): void =>
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: text },
      userEvent: 'input.type',
    })
  const crumbs = (): string[] =>
    Array.from(container.querySelectorAll('.wn-breadcrumb .wn-crumb')).map((c) => c.textContent!)
  return { instance, type, crumbs, titles, trails }
}

afterEach(() => {
  document.body.innerHTML = ''
})

describe('editor page titles', () => {
  it('labels crumbs: buffer title, then resolver answer, then humanized slug', async () => {
    const fake = fakeTitles({ lore: 'Lore of Ashfall' })
    const { crumbs, titles } = await mount(fake, { 'lore/gods/old': '# Old Ones\n\nbody' })

    expect(crumbs()).toEqual(['Home', 'Lore of Ashfall', 'Gods', 'Old Ones'])
    expect(fake.requested).toContain('lore/gods')
    expect(fake.requested).not.toContain('lore')
    expect(titles).toEqual(['Old Ones'])

    // An answer arriving later relabels in place.
    fake.answer('lore/gods', 'The Gods')
    expect(crumbs()).toEqual(['Home', 'Lore of Ashfall', 'The Gods', 'Old Ones'])
    expect(titles).toEqual(['Old Ones'])
  })

  it('follows the H1 live while typing, falling back to the slug without one', async () => {
    const fake = fakeTitles({})
    const { type, crumbs, titles, trails } = await mount(fake, {
      'lore/gods/old': '# Old Ones\n\nbody',
    })
    const trailPaints = trails.length

    type('# Older Ones\n\nbody')
    expect(crumbs().at(-1)).toBe('Older Ones')
    expect(titles.at(-1)).toBe('Older Ones')

    type('no heading\n\nbody')
    expect(crumbs().at(-1)).toBe('Old')
    expect(titles).toEqual(['Old Ones', 'Older Ones', 'Old'])
    // Title repaints are not trail changes.
    expect(trails.length).toBe(trailPaints)
  })

  it('reports the new page title on navigation, and names the visited page live', async () => {
    const fake = fakeTitles({})
    const { instance, crumbs, titles } = await mount(fake, {
      'lore/gods/old': '# Old Ones\n\nbody',
      lore: '# Lore of Ashfall\n\nintro',
    })

    instance.navigate('lore')
    await vi.waitFor(() => expect(instance.getCurrentPage()).toBe('lore'))
    expect(crumbs()).toEqual(['Home', 'Lore of Ashfall'])
    expect(titles.at(-1)).toBe('Lore of Ashfall')

    // Back down: the now-loaded parent is named from its buffer, never asked.
    const askedBefore = fake.requested.length
    instance.navigate('lore/gods/old')
    await vi.waitFor(() => expect(instance.getCurrentPage()).toBe('lore/gods/old'))
    expect(crumbs()).toEqual(['Home', 'Lore of Ashfall', 'Gods', 'Old Ones'])
    expect(titles.at(-1)).toBe('Old Ones')
    expect(fake.requested.slice(askedBefore)).not.toContain('lore')
  })
})
