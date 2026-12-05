// ─── Image plugin — ![alt](src) ──────────────────────────────────────────────
// Inline token. BOTH surfaces render the same tree (single renderer):
// punct-fidelity spans (the source `![`, `](`, `)` stay as real text nodes,
// dimmed like every other marker) followed by the actual <img>.
//
// WHY punct-fidelity instead of the wiki-link `data-raw` pattern: a
// `data-raw` span whose DOM text is empty (img-only) breaks caret mapping
// (findTextInNode cannot land an offset inside zero text — the model offset
// and the visible caret desync, making the next Backspace destructive).
// With DOM text == raw source, every existing text-node path works
// untouched and this token needs NO data-raw at all — image fidelity rides
// on the same rule every other punct marker uses. The source spans are
// hidden by CSS while collapsed (picture only, BOTH surfaces); the editor's
// active-line raw rendering shows every character the moment you edit.

import type {
  ContentPlugin,
  Token,
  EditorContext,
  StaticRenderContext,
  DecorationSpan,
} from '../types'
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

  render(token: Token, _context: EditorContext): HTMLElement | Text {
    const parts = safeImageParts(token)
    // Unsafe src → the whole token stays visible literal source (link.ts
    // precedent), identical on both surfaces.
    if (!parts) return document.createTextNode(token.raw)
    const wrap = document.createElement('span')
    wrap.className = 'wn-image'

    const punct = (t: string) => {
      const s = document.createElement('span')
      s.className = 'wn-punct'
      s.textContent = t
      return s
    }
    const textSpan = (cls: string, t: string) => {
      const s = document.createElement('span')
      s.className = cls
      s.textContent = t
      return s
    }

    wrap.appendChild(punct(parts.punct1))
    wrap.appendChild(textSpan('wn-image-alt', parts.alt))
    wrap.appendChild(punct(parts.punct2))
    wrap.appendChild(textSpan('wn-image-src', parts.src))
    wrap.appendChild(punct(parts.punct3))

    const img = document.createElement('img')
    img.className = 'wn-image-img'
    img.setAttribute('src', parts.src)
    img.setAttribute('alt', parts.alt)
    img.setAttribute('loading', 'lazy')
    img.setAttribute('referrerpolicy', 'no-referrer')
    wrap.appendChild(img)

    return wrap
  },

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
