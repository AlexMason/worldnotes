import type { ContentPlugin, Token, StaticRenderContext, DecorationSpan } from '../types'
import { wrappedSpans } from './inline'

import { escapeHTML, escapeAttr } from '../escape'

/**
 * Built-in plugin: ~~strikethrough~~ text.
 * Renders the ~~ markers as dimmed punctuation flanking crossed-out text.
 */
export const strikethroughPlugin: ContentPlugin = {
  name: 'strikethrough',
  version: '1.0.0',
  kind: 'content' as const,
  tokens: [{ type: 'strikethrough', pattern: /~~([^~]+)~~/ }],
  renderToHTML(token: Token, _ctx: StaticRenderContext): string {
    const inner = escapeHTML(token.groups[0] ?? '')
    return `<span class="wn-strikethrough" data-raw="${escapeAttr(token.raw)}"><span class="wn-punct">~~</span>${inner}<span class="wn-punct">~~</span></span>`
  },
  decorate(token: Token): DecorationSpan[] {
    return wrappedSpans(token.raw, '~~', '~~', 'wn-strikethrough')
  },
}
