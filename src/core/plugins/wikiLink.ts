import type {
  ContentPlugin,
  Token,
  EditorContext,
  StaticRenderContext,
  LinkRewriteContext,
  LinkContext,
  DecorateContext,
  DecorationSpan,
} from '../types'
import { parseWikiLink } from '../navigation'
import { rewriteWikiTarget, wikiLinkAddress, wikiTargetToSlug } from '../../shared/slug'
import { wikiLinkClass } from './link-class'
import { escapeHTML, escapeAttr } from '../escape'

/**
 * Resolve a wiki-link token against the page it is written on: root-absolute
 * address, folded slug and class — or null when the target cannot fold (the
 * token then stays literal source on every surface). Shared by
 * `renderToHTML` and `decorate` so both surfaces take one decision.
 */
function resolveWikiLink(
  token: Token,
  links: LinkContext,
): { display: string; address: string; slug: string; cls: string } | null {
  const { page, display } = parseWikiLink(token.groups[0] ?? '')
  const address = wikiLinkAddress(page, links.linkBase)
  const slug = wikiTargetToSlug(address)
  if (slug === null) return null
  return { display, address, slug, cls: wikiLinkClass(address, links.pageExists) }
}

/**
 * Built-in plugin: wiki-style page links.
 *
 * Matches [[page name]] or [[page name|display text]] and renders a styled,
 * clickable span.
 * Clicking navigates to the named page, auto-creating it if it doesn't exist.
 *
 * Targets resolve against the page they are written on (`context.linkBase`):
 * `[[beta]]` on `alpha` → `/alpha/beta`; `[[/beta]]` → `/beta` (site root).
 * The resolved ROOT-ABSOLUTE address (`wikiLinkAddress`) is what `data-page`
 * carries and what navigation receives, so every consumer folds it with
 * plain root semantics (navTargetToSlug) without knowing the current page.
 *
 * Renders:
 *   [[projects/acme]] → <span class="wn-wiki-link">acme</span>
 *   [[projects/acme|Client Portal]] → <span class="wn-wiki-link">Client Portal</span>
 */
export const wikiLinkPlugin: ContentPlugin = {
  name: 'wiki-link',
  version: '1.0.0',
  kind: 'content' as const,

  tokens: [
    {
      type: 'wiki-link',
      // Matches [[any content]] — non-greedy to handle multiple links per line
      pattern: /\[\[([^\]]+)\]\]/,
    },
  ],

  render(token: Token, context: EditorContext): HTMLElement {
    const { page, display } = parseWikiLink(token.groups[0] ?? '')
    const address = wikiLinkAddress(page, context.linkBase)

    // data-page carries the root-absolute address — editor-navigation folds
    // it via navTargetToSlug on click, link-existence-sync on re-class.
    const el = document.createElement('span')
    el.className = wikiLinkClass(address, context.pageExists)
    el.dataset.page = address
    el.dataset.raw = token.raw
    el.textContent = display

    return el
  },

  // Static (reader) surface: foldable targets become real anchors so the
  // zero-JS read path can navigate; href safety rides on validateSlug's
  // charset (AGENTS.md slug policy). Non-foldable targets (e.g. `[[中文]]`)
  // stay escaped literal source text — same visible outcome as clicking
  // them in the editor would not resolve.
  renderToHTML(token: Token, context: StaticRenderContext): string {
    const link = resolveWikiLink(token, context)
    if (!link) return escapeHTML(token.raw)
    return `<a class="${link.cls}" href="/${link.slug}" data-page="${escapeAttr(link.address)}" data-raw="${escapeAttr(token.raw)}">${escapeHTML(link.display)}</a>`
  },

  // Editor: brackets and an explicit target hidden, display text marked with
  // the same class + root-absolute data-page the reader anchor carries.
  decorate(token: Token, context: DecorateContext): DecorationSpan[] {
    const link = resolveWikiLink(token, context)
    if (!link) return [] // literal source
    const inner = token.groups[0] ?? ''
    const end = token.raw.length
    const attrs = { 'data-page': link.address }
    const at = inner.lastIndexOf(link.display)
    if (at < 0) return [{ kind: 'mark', from: 2, to: end - 2, cls: link.cls, attrs }]
    const from = 2 + at
    const to = from + link.display.length
    return [
      { kind: 'hide', from: 0, to: from },
      { kind: 'mark', from, to, cls: link.cls, attrs },
      { kind: 'hide', from: to, to: end },
    ]
  },

  onNavigate(token: Token, context: EditorContext): true {
    const { page } = parseWikiLink(token.groups[0] ?? '')
    context.navigate(wikiLinkAddress(page, context.linkBase))
    return true // suppress default — we handle it
  },

  // Page moves: rewrite only links that resolved to a moved page AND no
  // longer resolve to its new slug from the (possibly moved) linking page —
  // relative links inside a moved subtree already follow the move. An
  // explicit `|label` is kept byte-exact.
  rewriteLink(token: Token, context: LinkRewriteContext): string | null {
    const inner = token.groups[0] ?? ''
    const pipe = inner.indexOf('|')
    const rest = pipe === -1 ? '' : inner.slice(pipe)
    const { page } = parseWikiLink(inner)
    const oldSlug = wikiTargetToSlug(wikiLinkAddress(page, context.oldBase))
    if (oldSlug === null) return null
    const newSlug = context.moved(oldSlug)
    if (newSlug === undefined) return null
    if (wikiTargetToSlug(wikiLinkAddress(page, context.newBase)) === newSlug) return null
    return `[[${rewriteWikiTarget(page, newSlug, context.newBase)}${rest}]]`
  },
}
