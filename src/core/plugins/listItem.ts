import type {
  ContentPlugin,
  Token,
  EditorContext,
  TextCommand,
  TextEdit,
  TextSelection,
  StaticRenderContext,
  DecorateContext,
  DecorationSpan,
} from '../types'
import {
  parseListItem,
  indentLine,
  dedentLine,
  LIST_ITEM_RE,
  isBulletMarker,
  nextMarker,
} from '../editor-indentation'
import { blockAtLine, lineAt, lineStarts } from '../text-edit'

import { escapeHTML, escapeAttr } from '../escape'

/** Displayed marker: • for bullets, the typed marker for ordered items. */
function displayMarker(marker: string): string {
  return isBulletMarker(marker) ? '•' : marker
}

function renderListItem(token: Token, context: EditorContext): HTMLElement {
  const indent = token.groups[0] ?? ''
  const marker = token.groups[1] ?? '-'
  const contentText = token.groups[2] ?? ''

  const wrapper = document.createElement('span')
  wrapper.className = 'wn-list-item'
  wrapper.dataset.raw = token.raw

  if (indent) {
    const indentSpan = document.createElement('span')
    indentSpan.className = 'wn-list-item-indent'
    indentSpan.setAttribute('aria-hidden', 'true')
    indentSpan.textContent = indent
    wrapper.appendChild(indentSpan)
  }

  const markerSpan = document.createElement('span')
  markerSpan.className = 'wn-list-item-marker'
  markerSpan.setAttribute('aria-hidden', 'true')
  // D2: bullet markers display •; ordered markers display as typed (D1).
  // Source fidelity lives in the wrapper's data-raw, not in this glyph.
  markerSpan.textContent = displayMarker(marker) + ' '
  wrapper.appendChild(markerSpan)

  const contentSpan = document.createElement('span')
  contentSpan.className = 'wn-list-item-content'

  if (context.renderInline) {
    contentSpan.appendChild(context.renderInline(contentText))
  } else {
    contentSpan.textContent = contentText
  }

  wrapper.appendChild(contentSpan)
  return wrapper
}

export const listItemPlugin: ContentPlugin = {
  name: 'list-item',
  version: '1.0.0',
  kind: 'content',

  tokens: [{ type: 'list-item', pattern: LIST_ITEM_RE }],

  render(token: Token, context: EditorContext): HTMLElement {
    return renderListItem(token, context)
  },

  renderToHTML(token: Token, context: StaticRenderContext): string {
    const indent = token.groups[0] ?? ''
    const marker = token.groups[1] ?? '-'
    const contentText = token.groups[2] ?? ''
    const inner = context.renderInline(contentText)

    let html = `<span class="wn-list-item" data-raw="${escapeAttr(token.raw)}">`
    if (indent) {
      html += `<span class="wn-list-item-indent" aria-hidden="true">${escapeHTML(indent)}</span>`
    }
    // Same display rule on every surface (single-renderer — one grammar, one display).
    html += `<span class="wn-list-item-marker" aria-hidden="true">${escapeHTML(displayMarker(marker))} </span>`
    html += `<span class="wn-list-item-content">${inner}</span>`
    html += '</span>'
    return html
  },

  decorate(token: Token, context: DecorateContext): DecorationSpan[] {
    const indent = token.groups[0] ?? ''
    const marker = token.groups[1] ?? '-'
    const content = token.groups[2] ?? ''
    const markerTo = indent.length + marker.length + 1 // marker + the single \s
    const out: DecorationSpan[] = []
    if (indent) out.push({ kind: 'mark', from: 0, to: indent.length, cls: 'wn-list-item-indent' })
    const shown = displayMarker(marker)
    out.push(
      shown === marker
        ? { kind: 'mark', from: indent.length, to: markerTo, cls: 'wn-list-item-marker' }
        : {
            kind: 'replace',
            from: indent.length,
            to: markerTo,
            widget: { type: 'text', text: `${shown} `, cls: 'wn-list-item-marker' },
          },
    )
    out.push(...context.decorateInline(content, token.raw.length - content.length))
    return out
  },

  // Pure Tab / Shift+Tab / Enter only — modifier chords belong to the
  // editing keymap (and browser conventions), never list mechanics.
  keymap: [
    { key: 'Enter', run: listEnter },
    { key: 'Tab', run: listTab },
    { key: 'Shift-Tab', run: listShiftTab },
  ],
}

// ── Key commands ───────────────────────────────────────────────────────────────

type CommandContext = Parameters<TextCommand>[2]

/**
 * The caret's list line, or null. The caret is the selection start (today's
 * contenteditable behaviour). Bails INSIDE block regions: a fenced shell
 * sample `1. install pkg` is NOT a list item, and Tab/Enter must never splice
 * markers into or dedent real code (review B5).
 */
function resolveListLine(text: string, sel: TextSelection, ctx: CommandContext) {
  const caret = Math.min(sel.anchor, sel.head)
  const starts = lineStarts(text)
  const line = lineAt(starts, caret)
  const lineStart = starts[line]!
  const lineEnd = line + 1 < starts.length ? starts[line + 1]! - 1 : text.length
  const lineText = text.slice(lineStart, lineEnd)
  const parsed = parseListItem(lineText)
  if (!parsed || blockAtLine(text, line, ctx.plugins)) return null
  return { caret, lineStart, lineEnd, lineText, parsed }
}

const caretEdit = (from: number, to: number, insert: string, caret: number): TextEdit => ({
  from,
  to,
  insert,
  selection: { anchor: caret, head: caret },
})

function listTab(text: string, sel: TextSelection, ctx: CommandContext): TextEdit | null {
  const t = resolveListLine(text, sel, ctx)
  if (!t) return null
  return caretEdit(t.lineStart, t.lineEnd, indentLine(t.lineText), t.caret + 2)
}

function listShiftTab(text: string, sel: TextSelection, ctx: CommandContext): TextEdit | null {
  const t = resolveListLine(text, sel, ctx)
  if (!t) return null
  const dedented = dedentLine(t.lineText)
  // Level 0: consumed, nothing changes.
  if (dedented === null) return caretEdit(t.caret, t.caret, '', t.caret)
  return caretEdit(t.lineStart, t.lineEnd, dedented, Math.max(t.lineStart, t.caret - 2))
}

function listEnter(text: string, sel: TextSelection, ctx: CommandContext): TextEdit | null {
  const t = resolveListLine(text, sel, ctx)
  if (!t) return null
  const { parsed, lineStart, lineEnd } = t
  // Empty item ends the list: the line becomes blank.
  if (parsed.content.trim() === '') return caretEdit(lineStart, lineEnd, '', lineStart)

  const prefix = parsed.indent + parsed.marker + ' '
  const contentOffset = Math.max(0, t.caret - lineStart - prefix.length)
  const first = prefix + parsed.content.slice(0, contentOffset)
  // Continuation increments ordered markers (1.→2., a.→b., iv.→v.); the
  // split-off line is the NEXT item, not a duplicate of the current one.
  const second =
    parsed.indent + nextMarker(parsed.marker) + ' ' + parsed.content.slice(contentOffset)
  const insert = first + '\n' + second
  return caretEdit(lineStart, lineEnd, insert, lineStart + insert.length)
}
