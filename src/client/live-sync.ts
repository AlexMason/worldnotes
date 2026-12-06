// ─── Editor live sync ────────────────────────────────────────────────────────
// Follows the shown page's /api/page-events stream and reconciles the editor
// with saves made elsewhere:
// - clean buffer (no save pending or in flight, text equals the last
//   server-confirmed text): adopt the server copy and show it via
//   `setContent` (a minimal, undoable change that keeps the caret);
// - unsaved changes: raise the conflict toast WITHOUT adopting the server
//   version, so the next save still meets the 409 check;
// - a save pending or in flight: do nothing — its own outcome decides, and
//   `recheck()` (after every landed save) catches a remote save that landed
//   right after ours.
// The stream re-sends the current state on (re)connect, so navigating back
// to a page held in an in-memory session, or a dropped connection, catches
// up too.

import type { EditorInstance } from '../core/types'
import type { LivePageState } from '../shared/dto'
import type { ApiPageStore, PageSnapshotDto } from './api-page-store'

/** The slice of the editor live sync reads and drives. */
export type LiveEditor = Pick<EditorInstance, 'getContent' | 'setContent' | 'isSaving' | 'notify'>

export interface LiveSyncDeps {
  store: Pick<ApiPageStore, 'versionOf' | 'syncedText' | 'snapshot' | 'adopt'>
  editor: () => LiveEditor | null
  /** The existing conflict toast ("Load theirs"). */
  conflict(snapshot: PageSnapshotDto): void
  /** The followed page moved: show it at its new address. */
  goTo(slug: string): void
  /** EventSource factory (tests); defaults to the browser's, when present. */
  eventSource?: (url: string) => EventSource
}

export interface LiveSync {
  /** Follow `slug` (no-op when already followed). */
  follow(slug: string): void
  /** Re-evaluate the last state received (after a save landed). */
  recheck(): void
}

/** Re-check delay while a save is pending or in flight. A landed save
 *  re-checks at once (`recheck` from `onSave`); a FAILED save calls nothing,
 *  so this timer is what eventually evaluates the recorded state. */
const SAVE_RETRY_MS = 2000

export function createLiveSync(deps: LiveSyncDeps): LiveSync {
  const open =
    deps.eventSource ??
    (typeof EventSource === 'undefined' ? null : (url: string) => new EventSource(url))
  let slug: string | null = null
  let source: EventSource | null = null
  let latest: LivePageState | null = null
  let warnedDeleted = false
  let running = false
  let rerun = false
  let retry: ReturnType<typeof setTimeout> | undefined

  function retryLater(): void {
    retry ??= setTimeout(() => {
      retry = undefined
      void evaluate()
    }, SAVE_RETRY_MS)
  }

  const isClean = (editor: LiveEditor, page: string): boolean =>
    editor.getContent() === deps.store.syncedText(page)

  /** The page is gone: moved (follow it when clean) or deleted (warn once). */
  async function onGone(editor: LiveEditor, page: string, movedTo: string | undefined) {
    if (movedTo !== undefined) {
      // Dirty: the pending save follows the move (409 movedTo) on its own.
      if (!isClean(editor, page)) return
      // This may be THIS editor's own move, announced before its response
      // arrived. One round trip lets that response land: it re-keys the
      // page and re-follows the stream, and the in-place move (undo history,
      // toast) must not be thrown away by a reload.
      await deps.store.snapshot(page)
      if (slug === page && !editor.isSaving() && isClean(editor, page)) deps.goTo(movedTo)
      return
    }
    if (!warnedDeleted && deps.store.versionOf(page) !== null) {
      warnedDeleted = true
      // Own id (an update toast still on screen must not swallow it) and
      // not sticky: the page may come back, and nothing would clear it.
      editor.notify({
        id: 'wn-live-deleted',
        message: 'This page was deleted elsewhere.',
        type: 'warning',
        duration: 6000,
      })
    }
  }

  /** A version other than the one held: fetch it, then adopt it or raise the conflict. */
  async function onVersion(editor: LiveEditor, page: string): Promise<void> {
    const snap = await deps.store.snapshot(page)
    if (!snap) return
    if (editor.isSaving()) return retryLater() // a save started during the fetch
    // The world moved on during the fetch: another page is shown, or the
    // fetch followed a redirect elsewhere.
    const stale = slug !== page || snap.slug !== page
    if (stale || snap.version === deps.store.versionOf(page)) return
    if (isClean(editor, page)) {
      deps.store.adopt(snap)
      editor.setContent(snap.content)
      editor.notify({
        id: 'wn-live',
        message: 'Updated with changes from elsewhere',
        type: 'info',
        duration: 2000,
      })
    } else {
      deps.conflict(snap)
    }
  }

  async function step(): Promise<void> {
    const editor = deps.editor()
    const page = slug
    const state = latest
    if (!editor || page === null || state === null) return
    if (editor.isSaving()) return retryLater()
    if (state.version === null) return onGone(editor, page, state.movedTo)
    // Equal: up to date (or our own save echoed back).
    if (state.version !== deps.store.versionOf(page)) await onVersion(editor, page)
  }

  /** One evaluation at a time; a state arriving meanwhile re-runs it once. */
  async function evaluate(): Promise<void> {
    if (running) {
      rerun = true
      return
    }
    running = true
    try {
      do {
        rerun = false
        try {
          await step()
        } catch (err) {
          // A failed snapshot fetch: the next state or save re-checks.
          console.warn('worldnotes: live update failed', err)
        }
      } while (rerun)
    } finally {
      running = false
    }
  }

  return {
    follow(next) {
      if (next === slug) return
      source?.close()
      source = null
      slug = next
      latest = null
      warnedDeleted = false
      if (!open) return
      const followed = next
      source = open(`/api/page-events?slug=${encodeURIComponent(next)}`)
      source.addEventListener('page', (e) => {
        if (slug !== followed) return
        let state: LivePageState
        try {
          state = JSON.parse((e as MessageEvent<string>).data) as LivePageState
        } catch {
          return
        }
        latest = state
        if (state.version !== null) warnedDeleted = false
        void evaluate()
      })
    },
    recheck: () => void evaluate(),
  }
}
