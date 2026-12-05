// ─── Decoration walker — plugin `decorate()` output for a whole document ────
// DOM-free. Walks the SAME `buildDocument` model the reader renders and asks
// each token's owning plugin for its `DecorationSpan`s; this module only
// places them (absolute offsets + line index) and adds the generic region
// line classes. Every grammar/safety decision lives in the plugin's
// `decorate`, next to its `renderToHTML`.

import type {
  BlockRegion,
  ContentPlugin,
  DecorateContext,
  DecorationSpan,
  DocModel,
  LinkContext,
  Token,
} from './types'
import { cachedDocument } from './document'
import { buildPluginMap } from './plugin-map'
import { scanInline } from './tokenizer'

/** A span with absolute offsets and its 0-based source line. */
export interface PlacedSpan extends DecorationSpan {
  line: number
}

export interface DecoratedDocument {
  doc: DocModel
  spans: PlacedSpan[]
  blocks: BlockRegion[]
  /** Absolute offset of each source line start (split('\n') semantics). */
  lineStarts: number[]
}

let memo: {
  text: string
  plugins: ContentPlugin[]
  linkBase: string | null | undefined
  pageExists: LinkContext['pageExists']
  result: DecoratedDocument
} | null = null

/**
 * Decorations for `text` under `plugins` and link state `links`. Memoised on
 * (document string, plugin list, linkBase, pageExists) so selection-only
 * updates reuse the previous pass.
 */
export function decorateDocument(
  text: string,
  plugins: ContentPlugin[],
  links: LinkContext = {},
): DecoratedDocument {
  if (
    memo &&
    memo.text === text &&
    memo.plugins === plugins &&
    memo.linkBase === links.linkBase &&
    memo.pageExists === links.pageExists
  ) {
    return memo.result
  }
  const result = walk(text, plugins, links)
  memo = { text, plugins, linkBase: links.linkBase, pageExists: links.pageExists, result }
  return result
}

function walk(text: string, plugins: ContentPlugin[], links: LinkContext): DecoratedDocument {
  const doc = cachedDocument(text, plugins)
  const map = buildPluginMap(plugins)
  const inlineDefs = plugins
    .flatMap((p) => p.tokens)
    .filter((d) => !d.pattern.source.startsWith('^'))

  const ctx: DecorateContext = {
    pageExists: links.pageExists,
    linkBase: links.linkBase,
    decorateInline(inner: string, at: number): DecorationSpan[] {
      const out: DecorationSpan[] = []
      let offset = at
      for (const tok of scanInline(inner, inlineDefs)) {
        for (const sp of decorateToken(tok)) {
          out.push({ ...sp, from: sp.from + offset, to: sp.to + offset })
        }
        offset += tok.raw.length
      }
      return out
    },
  }
  function decorateToken(tok: Token): DecorationSpan[] {
    if (tok.type === 'text') return []
    return map.get(tok.type)?.decorate?.(tok, ctx) ?? []
  }

  const owner = new Map<number, BlockRegion>()
  for (const region of doc.blocks) {
    for (let l = region.startLine; l <= region.endLine; l++) owner.set(l, region)
  }

  const spans: PlacedSpan[] = []
  const lineStarts: number[] = []
  let pos = 0
  for (let i = 0; i < doc.lines.length; i++) {
    lineStarts.push(pos)
    const tokens = doc.lines[i]
    const region = owner.get(i)
    if (region) {
      const cls = [
        region.def.wrapperClass,
        region.def.lineClass?.(i, region.state),
        i === region.startLine ? 'wn-region-first' : '',
        i === region.endLine ? 'wn-region-last' : '',
      ]
        .filter(Boolean)
        .join(' ')
      const inactiveCls = region.def.inactiveLineClass?.(i, region.state)
      spans.push({
        kind: 'line',
        from: pos,
        to: pos,
        line: i,
        cls,
        ...(inactiveCls && { inactiveCls }),
      })
    }
    // Verbatim region lines are single 'text' tokens: no spans, by design
    // (nothing inside a fence is parsed — same as the reader).
    let offset = pos
    for (const tok of tokens) {
      for (const sp of decorateToken(tok)) {
        spans.push(
          sp.kind === 'line'
            ? { ...sp, from: pos, to: pos, line: i }
            : { ...sp, from: sp.from + offset, to: sp.to + offset, line: i },
        )
      }
      offset += tok.raw.length
    }
    pos = offset + 1
  }

  return { doc, spans, blocks: doc.blocks, lineStarts }
}
