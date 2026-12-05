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
import { isSafeHref, classifyLinkTarget } from '../../shared/url-policy'
import { styleLinkPath, wikiTargetToSlug } from '../../shared/slug'
import { wikiLinkClass } from './link-class'
import { escapeHTML, escapeAttr } from '../escape'

function isHttpish(url: string): boolean {
  return /^https?:/i.test(url)
}

type ResolvedLink =
  | { kind: 'external'; http: boolean }
  | { kind: 'same-doc' }
  | { kind: 'internal'; slug: string; cls: string }

/**
 * The href-safety and target decision for a link URL, shared by
 * `renderToHTML` and `decorate`. null = the token stays literal source
 * (unsafe external href, internal target that cannot fold to a slug).
 */
function resolveLink(url: string, links: LinkContext): ResolvedLink | null {
  switch (classifyLinkTarget(url)) {
    case 'external':
      return isSafeHref(url) ? { kind: 'external', http: isHttpish(url) } : null
    case 'same-doc':
      return { kind: 'same-doc' }
    case 'internal': {
      const slug = wikiTargetToSlug(url)
      return slug === null
        ? null
        : { kind: 'internal', slug, cls: wikiLinkClass(url, links.pageExists) }
    }
  }
}

/**
 * Built-in plugin: [text](url) links.
 *
 * Static output (reader surface) is an allowlist-driven anchor table:
 *   external + isSafeHref → <a href …> (target=_blank + nofollow for http/s)
 *   external + unsafe     → escaped literal source, no anchor
 *   #frag / ?query        → plain relative anchor
 *   internal + foldable   → <a class="wn-wiki-link" href="/{slug}">
 *   internal + unfoldable → escaped literal source
 *
 * The interactive DOM path keeps spans + onNavigate for internal targets
 * (clicks are intercepted before they could navigate the editor away);
 * external hrefs are gated by the same policy as defense-in-depth.
 */
export const linkPlugin: ContentPlugin = {
  name: 'link',
  version: '1.0.0',
  kind: 'content',

  tokens: [{ type: 'link', pattern: /\[([^\]]+)\]\(([^)]+)\)/ }],

  render(token: Token, context: EditorContext): HTMLElement | Text {
    const text = token.groups[0] ?? ''
    const url = token.groups[1] ?? ''
    const kind = classifyLinkTarget(url)

    if (kind === 'internal') {
      // Internal wiki page link — reuses wiki-link styling.
      // NOTE: data-page carries the RAW author target (e.g. '/Blog/Post'),
      // which for markdown links already has root semantics (unlike wiki
      // links, there is no page-relative resolution) — navigation folds it
      // via navTargetToSlug in editor-navigation before anything is keyed.
      const el = document.createElement('span')
      el.className = wikiLinkClass(url, context.pageExists)
      el.dataset.page = url
      el.dataset.raw = token.raw
      el.textContent = text
      return el
    }

    if (kind === 'external' && !isSafeHref(url)) {
      // Defense-in-depth on the edit surface: never mint an unsafe href.
      return document.createTextNode(token.raw)
    }

    // External / same-doc link
    const el = document.createElement('a')
    el.className = 'wn-link'
    el.href = url
    if (kind === 'external' && isHttpish(url)) {
      el.target = '_blank'
      el.rel = 'noopener noreferrer nofollow'
    } else if (kind === 'external') {
      el.rel = 'noopener noreferrer'
    }
    el.dataset.raw = token.raw
    el.textContent = text
    return el
  },

  renderToHTML(token: Token, context: StaticRenderContext): string {
    const text = token.groups[0] ?? ''
    const url = token.groups[1] ?? ''
    const label = escapeHTML(text)

    const link = resolveLink(url, context)
    if (!link) return escapeHTML(token.raw) // javascript:, data:, //host, unfoldable …
    switch (link.kind) {
      case 'external':
        if (link.http) {
          return `<a class="wn-link" href="${escapeAttr(url)}" target="_blank" rel="noopener noreferrer nofollow" data-raw="${escapeAttr(token.raw)}">${label}</a>`
        }
        // mailto: etc. — no new-tab, no nofollow
        return `<a class="wn-link" href="${escapeAttr(url)}" rel="noopener noreferrer" data-raw="${escapeAttr(token.raw)}">${label}</a>`
      case 'same-doc':
        return `<a class="wn-link" href="${escapeAttr(url)}" data-raw="${escapeAttr(token.raw)}">${label}</a>`
      case 'internal':
        return `<a class="${link.cls}" href="/${link.slug}" data-page="${escapeAttr(url)}" data-raw="${escapeAttr(token.raw)}">${label}</a>`
    }
  },

  // Editor: `[` and `](url)` hidden, label marked. Internal targets carry the
  // raw author target as data-page (root semantics, like the reader anchor);
  // safe external targets carry data-href for Ctrl/Cmd-click.
  decorate(token: Token, context: DecorateContext): DecorationSpan[] {
    const text = token.groups[0] ?? ''
    const url = token.groups[1] ?? ''
    const link = resolveLink(url, context)
    if (!link) return [] // literal source
    let cls = 'wn-link'
    let attrs: Record<string, string> | undefined
    if (link.kind === 'external') {
      attrs = link.http ? { 'data-href': url, target: '_blank' } : { 'data-href': url }
    } else if (link.kind === 'internal') {
      cls = link.cls
      attrs = { 'data-page': url }
    }
    const labelEnd = 1 + text.length
    return [
      { kind: 'hide', from: 0, to: 1 },
      { kind: 'mark', from: 1, to: labelEnd, cls, attrs },
      { kind: 'hide', from: labelEnd, to: token.raw.length },
    ]
  },

  onNavigate(token: Token, context: EditorContext): boolean | void {
    const url = token.groups[1] ?? ''
    if (classifyLinkTarget(url) !== 'internal') return false
    context.navigate(url)
    return true // suppress default — we handle navigation
  },

  // Page moves: internal targets keep root semantics (no link base), so only
  // the target page's move matters. The link text and the author's choice of
  // a leading `/` are kept; humanized style never introduces whitespace into
  // an href that had none (`/Blog/First-Post` stays URL-shaped).
  rewriteLink(token: Token, context: LinkRewriteContext): string | null {
    const text = token.groups[0] ?? ''
    const url = token.groups[1] ?? ''
    if (classifyLinkTarget(url) !== 'internal') return null
    const slug = wikiTargetToSlug(url)
    if (slug === null) return null
    const newSlug = context.moved(slug)
    if (newSlug === undefined) return null
    const lead = url.trim().startsWith('/') ? '/' : ''
    const styled = styleLinkPath(url, newSlug)
    const path = /\s/.test(styled) && !/\s/.test(url) ? newSlug : styled
    return `[${text}](${lead}${path})`
  },
}
