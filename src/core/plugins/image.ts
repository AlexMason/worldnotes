// ─── Image plugin — ![alt](src) ──────────────────────────────────────────────
// Inline token. The reader emits punct spans (the source `![`, `](`, `)` plus
// alt and src text, hidden by CSS) followed by the actual <img>; the editor
// hides the source while the line is collapsed and shows the picture as a
// widget, revealing every character the moment the line is edited.

import type { ContentPlugin, Token, StaticRenderContext, DecorationSpan } from '../types'
import { escapeHTML, escapeAttr } from '../escape'
import { isSafeImageUrl } from '../../shared/url-policy'

/**
 * Parts of a SAFE image token, or null when the src fails `isSafeImageUrl`
 * (the whole token then stays literal source on every surface). The one
 * src-safety decision site shared by `renderToHTML` and `decorate`.
 */
function safeImageParts(token: Token): {
  punct1: string
  alt: string
  punct2: string
  src: string
  punct3: string
} | null {
  const src = token.groups[1] ?? ''
  if (!isSafeImageUrl(src)) return null
  return {
    punct1: '![',
    alt: token.groups[0] ?? '',
    punct2: '](',
    src,
    punct3: ')',
  }
}

export const imagePlugin: ContentPlugin = {
  name: 'image',
  version: '1.0.0',
  kind: 'content',

  // src excludes whitespace and ')' — mirrors the link plugin's minimal
  // grammar (titles are on the shared degradation list). Registered BEFORE
  // linkPlugin in defaults so the leading `!` binds first at scan index 0.
  tokens: [{ type: 'image', pattern: /!\[([^\]]*)\]\(([^)\s]+)\)/ }],

  renderToHTML(token: Token, _context: StaticRenderContext): string {
    const parts = safeImageParts(token)
    if (!parts) return escapeHTML(token.raw)
    return (
      `<span class="wn-image">` +
      `<span class="wn-punct">${escapeHTML(parts.punct1)}</span>` +
      `<span class="wn-image-alt">${escapeHTML(parts.alt)}</span>` +
      `<span class="wn-punct">${escapeHTML(parts.punct2)}</span>` +
      `<span class="wn-image-src">${escapeHTML(parts.src)}</span>` +
      `<span class="wn-punct">${escapeHTML(parts.punct3)}</span>` +
      `<img class="wn-image-img" src="${escapeAttr(parts.src)}" alt="${escapeAttr(parts.alt)}"` +
      ` loading="lazy" referrerpolicy="no-referrer">` +
      `</span>`
    )
  },

  // Collapsed: source gone, picture only (the reader hides punct/alt/src).
  decorate(token: Token): DecorationSpan[] {
    const parts = safeImageParts(token)
    if (!parts) return [] // literal source
    const end = token.raw.length
    return [
      { kind: 'hide', from: 0, to: end },
      {
        kind: 'widget',
        from: end,
        to: end,
        widget: { type: 'image', src: parts.src, alt: parts.alt },
      },
    ]
  },
}
