import type {
  ContentPlugin,
  Token,
  StaticRenderContext,
  DecorateContext,
  DecorationSpan,
} from '../types'

import { escapeHTML } from '../escape'

function withPunctHTML(cls: string, marker: string, inner: string): string {
  const escapedMarker = escapeHTML(marker)
  const escapedInner = escapeHTML(inner)
  return `<span class="${cls}"><span class="wn-punct">${escapedMarker}</span>${escapedInner}<span class="wn-punct">${escapedMarker}</span></span>`
}

/**
 * Editor spans for a token wrapped in literal markers (`**x**`, `<u>x</u>`):
 * markers hidden, body marked with `cls`. The body is plain text on both
 * surfaces (no nested inline grammar), matching `withPunctHTML`.
 */
export function wrappedSpans(
  raw: string,
  open: string,
  close: string,
  cls: string,
): DecorationSpan[] {
  const end = raw.length
  return [
    { kind: 'hide', from: 0, to: open.length },
    { kind: 'mark', from: open.length, to: end - close.length, cls },
    { kind: 'hide', from: end - close.length, to: end },
  ]
}

/**
 * Built-in plugin: **bold** text.
 * Renders the ** markers as dimmed punctuation flanking styled bold text.
 */
export const boldPlugin: ContentPlugin = {
  name: 'bold',
  version: '1.0.0',
  kind: 'content' as const,
  tokens: [{ type: 'bold', pattern: /\*\*([^*]+)\*\*/ }],
  renderToHTML(token: Token, _ctx: StaticRenderContext): string {
    return withPunctHTML('wn-bold', '**', token.groups[0] ?? '')
  },
  decorate(token: Token): DecorationSpan[] {
    return wrappedSpans(token.raw, '**', '**', 'wn-bold')
  },
}

/**
 * Built-in plugin: *italic* text.
 * Renders the * markers as dimmed punctuation flanking styled italic text.
 */
export const italicPlugin: ContentPlugin = {
  name: 'italic',
  version: '1.0.0',
  kind: 'content' as const,
  tokens: [{ type: 'italic', pattern: /\*([^*]+)\*/ }],
  renderToHTML(token: Token, _ctx: StaticRenderContext): string {
    return withPunctHTML('wn-italic', '*', token.groups[0] ?? '')
  },
  decorate(token: Token): DecorationSpan[] {
    return wrappedSpans(token.raw, '*', '*', 'wn-italic')
  },
}

/**
 * Built-in plugin: `inline code` spans.
 * Renders backticks as dimmed punctuation flanking a styled code span.
 */
export const inlineCodePlugin: ContentPlugin = {
  name: 'inline-code',
  version: '1.0.0',
  kind: 'content' as const,
  tokens: [{ type: 'inline-code', pattern: /`([^`]+)`/ }],
  renderToHTML(token: Token, _ctx: StaticRenderContext): string {
    const code = escapeHTML(token.groups[0] ?? '')
    return `<span class="wn-inline-code"><span class="wn-punct">\`</span><span class="wn-code-text">${code}</span><span class="wn-punct">\`</span></span>`
  },
  decorate(token: Token): DecorationSpan[] {
    return wrappedSpans(token.raw, '`', '`', 'wn-inline-code wn-code-text')
  },
}

/**
 * Built-in plugin: > blockquote lines.
 * Line-level (anchored) — matches the whole line and renders it as a quote block.
 */
export const blockquotePlugin: ContentPlugin = {
  name: 'blockquote',
  version: '1.0.0',
  kind: 'content' as const,
  tokens: [{ type: 'blockquote', pattern: /^(> )(.*)$/ }],
  renderToHTML(token: Token, context: StaticRenderContext): string {
    const contentText = token.groups[1] ?? ''
    const inner = context.renderInline(contentText)
    return `<span class="wn-blockquote"><span class="wn-punct">&gt; </span><span class="wn-blockquote-text">${inner}</span></span>`
  },
  decorate(token: Token, context: DecorateContext): DecorationSpan[] {
    const marker = token.groups[0] ?? ''
    return [
      { kind: 'line', from: 0, to: 0, cls: 'wn-blockquote' },
      { kind: 'hide', from: 0, to: marker.length },
      ...context.decorateInline(token.groups[1] ?? '', marker.length),
    ]
  },
}

/**
 * Built-in plugin: --- horizontal rules.
 * Line-level — matches --- (or more dashes) on its own line.
 */
export const hrPlugin: ContentPlugin = {
  name: 'hr',
  version: '1.0.0',
  kind: 'content' as const,
  tokens: [{ type: 'hr', pattern: /^---+$/ }],
  renderToHTML(_token: Token, _ctx: StaticRenderContext): string {
    return '<span class="wn-hr">---</span>'
  },
  // Collapsed-only: while editing, the source `---` must read as text.
  decorate(): DecorationSpan[] {
    return [{ kind: 'line', from: 0, to: 0, inactiveCls: 'wn-hr' }]
  },
}
