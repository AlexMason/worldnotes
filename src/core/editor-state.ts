// ─── Editor State ────────────────────────────────────────────────────────────
// The breadcrumb trail and the current page derived from it. Page content and
// undo history live in the CM6 page sessions (cm6/page-sessions.ts).

import type { EditorOptions } from './types'

export interface EditorStateAPI {
  /** Return a defensive copy of the breadcrumb trail (flat path segments). */
  getTrail(): string[]
  /** Reconstruct the full current page name from trail segments. */
  getCurrentPage(): string
  /** Append a page name to the trail. */
  pushTrail(page: string): void
  /** Chop the trail down to (and including) the given index. */
  truncateTrail(index: number): void
}

export function createEditorState(options: EditorOptions = {}): EditorStateAPI {
  const initialPage = options.initialPage ?? 'home'
  // The trail is always rooted at the wiki's home page so breadcrumbs render
  // "Home / blog / post" no matter where the editor was opened.
  const homePage = options.homeSlug ?? 'home'

  let trail: string[] =
    initialPage === homePage ? [homePage] : [homePage, ...initialPage.split('/').filter(Boolean)]

  return {
    getTrail: () => [...trail],
    // The page the trail points at: home alone, else the joined path segments.
    getCurrentPage: () => (trail.length <= 1 ? (trail[0] ?? '') : trail.slice(1).join('/')),
    pushTrail(page: string): void {
      trail.push(page)
    },
    truncateTrail(index: number): void {
      trail = trail.slice(0, index + 1)
    },
  }
}
