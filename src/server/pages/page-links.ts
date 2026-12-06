// ─── A page's outgoing links (link index input) ─────────────────────────────
// Resolved exactly as the reader renders them: relative wiki links nest under
// the page itself, except on the home page, whose links resolve from the root.

import { collectLinkSlugs } from '../../core/link-slugs'
import { defaultPlugins } from '../../core/plugins/defaults'
import { wikiLinkBase } from '../../shared/slug'

export function pageLinks(slug: string, content: string, homeSlug: string | null): string[] {
  return collectLinkSlugs(content, defaultPlugins, { linkBase: wikiLinkBase(slug, homeSlug) })
}
