import type {
  ContentPlugin,
  Token,
  StaticRenderContext,
  DecorateContext,
  DecorationSpan,
} from '../types'

import { escapeHTML } from '../escape'

function renderHeadingHTML(
  token: Token,
  punctText: string,
  levelCls: string,
  context: StaticRenderContext,
): string {
  const contentText = token.groups[0] ?? ''
  const inner = context.renderInline(contentText)
  return `<span class="${levelCls}"><span class="wn-punct">${escapeHTML(punctText)}</span><span class="${levelCls}-text">${inner}</span></span>`
}

/**
 * Built-in plugin: markdown headings (h1, h2, h3).
 *
 * Line-level patterns (anchored with ^) match the whole line.
 * Renders the marker as dimmed punctuation and the text at heading scale.
 */
export const headingsPlugin: ContentPlugin = {
  name: 'headings',
  version: '1.0.0',
  kind: 'content' as const,

  tokens: [
    { type: 'h1', pattern: /^# (.*)$/ },
    { type: 'h2', pattern: /^## (.*)$/ },
    { type: 'h3', pattern: /^### (.*)$/ },
  ],

  renderToHTML(token: Token, context: StaticRenderContext): string {
    switch (token.type) {
      case 'h1':
        return renderHeadingHTML(token, '# ', 'wn-h1', context)
      case 'h2':
        return renderHeadingHTML(token, '## ', 'wn-h2', context)
      case 'h3':
        return renderHeadingHTML(token, '### ', 'wn-h3', context)
      default:
        return renderHeadingHTML(token, '', 'wn-h1', context)
    }
  },

  decorate(token: Token, context: DecorateContext): DecorationSpan[] {
    const content = token.groups[0] ?? ''
    const prefix = token.raw.length - content.length
    return [
      { kind: 'line', from: 0, to: 0, cls: `wn-${token.type}` },
      { kind: 'hide', from: 0, to: prefix },
      ...context.decorateInline(content, prefix),
    ]
  },
}
