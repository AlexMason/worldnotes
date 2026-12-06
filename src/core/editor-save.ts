// ─── Autosave scheduler ──────────────────────────────────────────────────────
// DOM-free (Decision 10). Production semantics: the page to save is captured
// at SCHEDULE time — a debounce firing after the user navigated must persist
// the page that was typed into, never the destination's seeded text. Moves
// flush first (`flush`) and re-key a pending save (`retarget`).

import type { PageStore } from './types'

export interface EditorSaveDeps {
  store: PageStore
  /** Current text of `page`, or undefined when the editor no longer holds it. */
  textOf(page: string): string | undefined
  /** The page under the caret (Mod-s / `saveNow()` without a page). */
  currentPage(): string
  /** Debounce in ms (default 600). */
  debounceMs?: number
  /** A save landed; runs once it no longer counts as in flight (`busy()`). */
  onSave?(page: string, content: string): void
  onError(): void
}

export interface EditorSave {
  /** Save `page` (default: the current page) now; resolves false on failure. */
  saveNow(page?: string): Promise<boolean>
  /** (Re)start the debounce for `page`. */
  schedule(page: string): void
  /** Run a pending save now and await every save in flight; false if any failed. */
  flush(): Promise<boolean>
  /** `from` was re-keyed to `to`: a save pending for it follows. */
  retarget(from: string, to: string): void
  /** Drop the pending debounce (teardown). */
  cancel(): void
  /** A save is pending (debounce) or in flight. */
  busy(): boolean
}

export function createEditorSave(deps: EditorSaveDeps): EditorSave {
  const debounceMs = deps.debounceMs ?? 600
  let timer: ReturnType<typeof setTimeout> | undefined
  let pending: string | null = null
  const inflight = new Set<Promise<boolean>>()

  function cancel(): void {
    clearTimeout(timer)
    timer = undefined
    pending = null
  }

  async function saveNow(page?: string): Promise<boolean> {
    cancel()
    const target = page ?? deps.currentPage()
    // A page the editor no longer holds (re-keyed by a move) has nothing to
    // save — and an empty save would DELETE the page.
    const content = deps.textOf(target)
    if (content === undefined) return true
    const run = (async () => {
      try {
        await deps.store.save(target, content)
        return true
      } catch (e) {
        console.error('worldnotes: page save failed', e)
        deps.onError()
        return false
      }
    })()
    inflight.add(run)
    let ok: boolean
    try {
      ok = await run
    } finally {
      inflight.delete(run)
    }
    if (ok) {
      // The save landed: a throwing callback must neither fail it nor escape
      // the debounce timer as an unhandled rejection.
      try {
        deps.onSave?.(target, content)
      } catch (e) {
        console.error('worldnotes: onSave callback failed', e)
      }
    }
    return ok
  }

  function schedule(page: string): void {
    cancel()
    pending = page
    timer = setTimeout(() => void saveNow(page), debounceMs)
  }

  async function flush(): Promise<boolean> {
    let ok = pending === null || (await saveNow(pending))
    while (inflight.size > 0) {
      const results = await Promise.all([...inflight])
      ok = ok && results.every(Boolean)
    }
    return ok
  }

  function retarget(from: string, to: string): void {
    if (pending === from) schedule(to)
  }

  return {
    saveNow,
    schedule,
    flush,
    retarget,
    cancel,
    busy: () => pending !== null || inflight.size > 0,
  }
}
