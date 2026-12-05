// ─── Session navigation — which page the view shows ─────────────────────────
// One EditorState per page (Decision 8): navigating stores the outgoing
// page's state and swaps the view to the target's session, loading or seeding
// it first when the editor holds none. Moves re-key sessions and may reload
// the shown page with server text. Chrome that reads the view (breadcrumb,
// toolbar, link field) is reached through late-bound `hooks`, assigned once it
// exists.

import type { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import type { EditorOptions, PageStore } from './types'
import type { EditorStateAPI } from './editor-state'
import type { NotificationSystem } from './notifications'
import type { PageSessions } from './cm6/page-sessions'
import { applyTrailNavigation, pageAddressToSlug, seedContentFor } from './editor-navigation'

export interface SessionNavDeps {
  state: EditorStateAPI
  sessions: PageSessions
  pageStore: PageStore
  notifications: NotificationSystem
  options: Pick<EditorOptions, 'homeSlug' | 'initialContent' | 'onPageLoad'>
}

export interface SessionNavHooks {
  /** The view now shows another page: repaint the breadcrumb. */
  onShown?(page: string): void
  /** `setState` fires no view callbacks: re-sync what reads the view
   *  (toolbar, link field). */
  onSwapped?(): void
}

export interface SessionNav {
  /** Late-bound chrome hooks; read on every swap. */
  readonly hooks: SessionNavHooks
  /** Load (or seed) the trail's current page and create the view on it. */
  mount(parent: HTMLElement): Promise<EditorView>
  /** The page whose state the view shows. */
  shown(): string
  /** The live state of `page`: the view's for the shown page, else its session. */
  stateOf(page: string): EditorState | undefined
  textOf(page: string): string | undefined
  /** Navigate to a page address; invalid addresses and load failures toast. */
  navigate(page: string): void
  /** Show `page` at the current trail (breadcrumb crumbs). */
  open(page: string): void
  /** Re-key `from` → `to` (undo history kept); the view follows its page. */
  rename(from: string, to: string): void
  /** Replace a page's session with fresh text (empty history). */
  reload(slug: string, text: string): void
}

export function createSessionNavigation(deps: SessionNavDeps): SessionNav {
  const { state, sessions, pageStore, notifications, options } = deps
  const hooks: SessionNavHooks = {}
  const seed = (page: string): string => seedContentFor(page, options.homeSlug)
  let shown = state.getCurrentPage()
  let view: EditorView

  const stateOf = (page: string): EditorState | undefined =>
    page === shown ? view.state : sessions.get(page)

  /** Swap the view to `page`'s session (already present), caret at the start. */
  function show(page: string): void {
    sessions.set(shown, view.state)
    shown = page
    view.setState(sessions.get(page)!)
    view.dispatch({ selection: { anchor: 0 } })
    hooks.onShown?.(page)
    hooks.onSwapped?.()
    options.onPageLoad?.(page, view.state.doc.toString())
  }

  /** Session hit (undo kept), else load from the store or seed. */
  async function ensureSession(page: string): Promise<string> {
    let target = pageStore.canonicalOf?.(page) ?? page
    if (stateOf(target)) return target
    const stored = await pageStore.load(target)
    // Moved pages: the load may have learned where the page lives now.
    target = pageStore.canonicalOf?.(target) ?? target
    if (!stateOf(target)) sessions.fresh(target, stored ?? seed(target))
    return target
  }

  async function navigateTo(page: string): Promise<void> {
    const canonical = pageAddressToSlug(page)
    if (canonical === null) {
      notifications.notify({
        id: 'wn-nav',
        message: `"${page}" is not a valid page address.`,
        type: 'warning',
        duration: 3000,
      })
      return
    }
    // Load BEFORE touching the trail: a rejecting store leaves the editor
    // exactly as it was.
    const target = await ensureSession(canonical)
    if (target !== canonical) {
      notifications.notify({
        id: 'wn-nav',
        message: `/${canonical} moved to /${target}`,
        type: 'info',
        duration: 3000,
      })
    }
    applyTrailNavigation(state, target)
    show(target)
  }

  function reportLoadFailure(e: unknown): void {
    console.error('worldnotes: navigation failed', e)
    notifications.notify({
      id: 'wn-nav',
      message: 'Failed to load the page — you are still on the previous one.',
      type: 'error',
      duration: 3000,
    })
  }

  return {
    hooks,
    async mount(parent) {
      const text = options.initialContent ?? (await pageStore.load(shown)) ?? seed(shown)
      // The view is created on the page's state: one paint.
      view = new EditorView({ parent, state: sessions.fresh(shown, text) })
      return view
    },
    shown: () => shown,
    stateOf,
    textOf: (page) => stateOf(page)?.doc.toString(),
    navigate: (page) => void navigateTo(page).catch(reportLoadFailure),
    open(page) {
      void ensureSession(page)
        .then((target) => show(target))
        .catch(reportLoadFailure)
    },
    rename(from, to) {
      if (from === shown) {
        sessions.set(shown, view.state)
        shown = to
      }
      sessions.rename(from, to)
    },
    reload(slug, text) {
      const fresh = sessions.fresh(slug, text)
      if (slug !== shown) return
      view.setState(fresh)
      hooks.onSwapped?.()
    },
  }
}
