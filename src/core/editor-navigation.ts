// ─── Editor Navigation — pure helpers ───────────────────────────────────────
// Every in-editor navigation source (link clicks, breadcrumb crumbs, header
// nav, popstate, the public navigate() API) converges on editor.ts, which
// folds targets to canonical slugs with `pageAddressToSlug` (navTargetToSlug —
// the same fold the API store applies), so session keys, trail segments, the
// pushState URL and saves share one identity: `[x](/Blog/First-Post)` and
// `[[blog/first-post]]` open the SAME page. Unfoldable targets (empty,
// `[[中文]]`, reserved-route paths like `/api/x`) are REFUSED with a toast —
// the reader renders such targets as literal text, and a raw-keyed phantom
// page could never persist. Missing pages are NOT a 404 dead-end: they open
// seeded (`seedContentFor`; create-on-save persists the first edit).

import type { EditorStateAPI } from './editor-state'
import { classifyLinkTarget } from '../shared/url-policy'
import { navTargetToSlug, slugDisplayName } from '../shared/slug'

const DEFAULT_HOME = `# Welcome to your world

Start writing here. Use [[page name]] to link into new pages.

**Bold**, *italic*, and \`inline code\` all render as you type.

---

> Every link opens a door.`

/**
 * Canonical slug for a navigation target, or null when it is not a page
 * address. Only page-addresses navigate: scheme'd/protocol-relative URLs and
 * same-doc #fragments are not pages (the nav-link extractor applies the same
 * internal-only rule server-side). Note slugify would happily fold
 * 'https://x.com/y' into a junk 'https/x-com/y' key — refuse first.
 */
export function pageAddressToSlug(page: string): string | null {
  return classifyLinkTarget(page) === 'internal' ? navTargetToSlug(page) : null
}

/**
 * Seed for a page that exists nowhere. It opens in a SEEDED editor — the
 * create-on-save flow persists it on the first edit. There is no 404 dead-end
 * and no create dialog: the editor IS the create flow (the reader keeps its
 * plain 404 for anonymous visitors).
 */
export function seedContentFor(page: string, homeSlug: string | null | undefined): string {
  return page === (homeSlug ?? 'home') ? DEFAULT_HOME : `# ${slugDisplayName(page)}\n\n`
}

/**
 * Move the breadcrumb trail to the canonical slug `canonical`: home truncates
 * to the root; otherwise the longest matching path prefix of the current trail
 * is kept and the remaining segments pushed.
 */
export function applyTrailNavigation(state: EditorStateAPI, canonical: string): void {
  const trail = state.getTrail()

  if (canonical === trail[0]) {
    state.truncateTrail(0)
    return
  }

  const segments = canonical.split('/').filter(Boolean)

  let matchCount = 0
  for (let i = 1; i < trail.length && matchCount < segments.length; i++) {
    if (trail[i] === segments[matchCount]) {
      matchCount++
    } else {
      break
    }
  }

  state.truncateTrail(matchCount)
  for (let i = matchCount; i < segments.length; i++) {
    state.pushTrail(segments[i]!)
  }
}
