// ─── Page sessions — one EditorState per page (Decision 8) ──────────────────
// Navigating swaps `view.setState(sessions.get(slug))`, so each page keeps its
// own undo history; moves re-key the map; loading a page from the store
// starts a fresh state.

import type { EditorState } from '@codemirror/state'

export interface PageSessions {
  get(slug: string): EditorState | undefined
  set(slug: string, state: EditorState): void
  has(slug: string): boolean
  /** Start (and store) a fresh state with empty history for `doc`. */
  fresh(slug: string, doc: string): EditorState
  /** Re-key after a page move; any session already at `to` is replaced. */
  rename(from: string, to: string): void
  drop(slug: string): void
}

export function createPageSessions(create: (doc: string) => EditorState): PageSessions {
  const states = new Map<string, EditorState>()
  return {
    get: (slug) => states.get(slug),
    set: (slug, state) => void states.set(slug, state),
    has: (slug) => states.has(slug),
    fresh(slug, doc) {
      const state = create(doc)
      states.set(slug, state)
      return state
    },
    rename(from, to) {
      const state = states.get(from)
      if (state === undefined || from === to) return
      states.delete(from)
      states.set(to, state)
    },
    drop: (slug) => void states.delete(slug),
  }
}
