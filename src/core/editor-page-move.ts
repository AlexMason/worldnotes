// ─── Editor page moves ───────────────────────────────────────────────────────
// The editor side of moving a page (and its subtree) to a new slug. The store
// does the server work (`PageStore.move`); this module keeps the editor's own
// state consistent with it:
//
//   1. flush the pending/in-flight save FIRST — a debounced save captured
//      before the move would otherwise land on the old slug afterwards;
//   2. move: sessions of moved pages are re-keyed (undo history kept),
//      sessions of other pages whose links the server rewrote are dropped (the
//      next visit reloads them), and the current page reloads when its own
//      content was rewritten;
//   3. the trail follows, `onPageMoved` fires (hosts replace the URL), then
//      the editor repaints — in that order, so `onTrailChange` already sees
//      the new slug and never pushes a history entry for the old one.
//
// `pageMoved` is the same re-key for a move learned from the store (another
// tab moved the page; a save to the former slug was answered "moved").

import type { EditorOptions, PageMoveResult, PageStore } from './types'
import type { EditorStateAPI } from './editor-state'
import type { NotificationSystem } from './notifications'
import { applyTrailNavigation } from './editor-navigation'

export interface PageMoverDeps {
  state: EditorStateAPI
  pageStore: PageStore
  notifications: NotificationSystem
  options: EditorOptions
  /**
   * Run any pending debounced save now and await every in-flight save;
   * resolves false when one failed (unsaved edits remain).
   */
  flushSaves(): Promise<boolean>
  /** A page was re-keyed: a debounced save still pending for `from` follows to `to`. */
  retargetSave(from: string, to: string): void
  /** Re-key the page session `from` → `to` (undo history kept). */
  renameSession(from: string, to: string): void
  /** Forget a page's session (the next visit reloads it). */
  dropSession(slug: string): void
  /** Current text of a page the editor holds, else undefined. */
  textOf(slug: string): string | undefined
  /** Replace a page's session with fresh server text (empty history). */
  reloadSession(slug: string, text: string): void
  /** The trail followed a move: re-sync the view and repaint the chrome. */
  refresh(): void
}

export interface PageMover {
  /** True when the store can move pages (the UI offers the affordance). */
  canMove(): boolean
  /** Move the current page to `to`; resolves null on success, else the error to show. */
  movePage(to: string): Promise<string | null>
  /** A move learned from elsewhere: re-key `from` → `to`, following it when current. */
  pageMoved(from: string, to: string): void
}

export function createPageMover(deps: PageMoverDeps): PageMover {
  const { state, pageStore, notifications, options } = deps

  function follow(from: string, to: string, result?: PageMoveResult): void {
    applyTrailNavigation(state, to)
    options.onPageMoved?.(from, to, result)
    deps.refresh()
  }

  /** Re-key a moved page's session AND any save still pending for it. */
  function rekey(from: string, to: string): void {
    deps.renameSession(from, to)
    deps.retargetSave(from, to)
  }

  async function movePage(to: string): Promise<string | null> {
    if (!pageStore.move) return 'Moving pages is not supported here.'
    const from = state.getCurrentPage()
    if (!(await deps.flushSaves())) {
      return 'Your latest edits could not be saved — the page was not moved.'
    }
    const flushed = deps.textOf(from)

    let result: PageMoveResult
    try {
      result = await pageStore.move(from, to)
    } catch (e) {
      console.error('worldnotes: page move failed', e)
      return 'Could not reach the server — the page was not moved.'
    }
    if (!result.ok) return result.error

    for (const pair of result.moved) rekey(pair.from, pair.to)
    const current = result.moved.find((pair) => pair.from === from)?.to ?? from
    for (const slug of result.rewritten) if (slug !== current) deps.dropSession(slug)
    // Its own links were rewritten server-side (e.g. absolute links into its
    // subtree): adopt the server text, which also records the new version —
    // unless the user typed during the move. Their text wins; the next save
    // then surfaces the usual conflict instead of silently losing input.
    if (result.rewritten.includes(current) && deps.textOf(current) === flushed) {
      try {
        const fresh = await pageStore.load(current)
        if (fresh !== null && deps.textOf(current) === flushed) deps.reloadSession(current, fresh)
      } catch (e) {
        console.error('worldnotes: reloading the moved page failed', e)
      }
    }
    follow(from, current, result)
    const others = result.rewritten.filter((slug) => slug !== current).length
    notifications.notify({
      id: 'wn-move',
      message:
        others > 0
          ? `Moved to /${current} · links updated in ${others} ${others === 1 ? 'page' : 'pages'}`
          : `Moved to /${current}`,
      type: 'success',
      duration: 3000,
    })
    return null
  }

  function pageMoved(from: string, to: string): void {
    if (from === to) return
    rekey(from, to)
    if (state.getCurrentPage() !== from) return
    follow(from, to)
    notifications.notify({
      id: 'wn-move',
      message: `This page was moved to /${to}`,
      type: 'info',
      duration: 4000,
    })
  }

  return { canMove: () => typeof pageStore.move === 'function', movePage, pageMoved }
}
