// ─── Live preview — CM6 decoration layer over the plugin grammar ─────────────
// The document is ALWAYS the exact markdown source. `decorateDocument` (the
// plugins' own `decorate` decisions over the reader's document model) says
// what each source range means; this ViewPlugin only maps those spans to CM6
// decorations, collapsing grammar punctuation on every line the selection
// does not touch. Block-expand: every line of a fence/table expands when the
// caret is on any of them.

import { Decoration, ViewPlugin, WidgetType } from '@codemirror/view'
import type { DecorationSet, EditorView, ViewUpdate } from '@codemirror/view'
import type { EditorState, Extension, Range } from '@codemirror/state'
import type { BlockRegion, ContentPlugin, LinkContext, WidgetSpec } from '../types'
import { decorateDocument } from '../decorate'
import type { PlacedSpan } from '../decorate'

/** Source line indices (0-based) the selection touches, block-expanded. */
export function activeLineSet(state: EditorState, blocks: BlockRegion[]): Set<number> {
  const active = new Set<number>()
  for (const r of state.selection.ranges) {
    const first = state.doc.lineAt(r.from).number - 1
    const last = state.doc.lineAt(r.to).number - 1
    for (let l = first; l <= last; l++) active.add(l)
  }
  for (const region of blocks) {
    for (let l = region.startLine; l <= region.endLine; l++) {
      if (!active.has(l)) continue
      for (let k = region.startLine; k <= region.endLine; k++) active.add(k)
      break
    }
  }
  return active
}

class TextWidget extends WidgetType {
  constructor(
    readonly text: string,
    readonly cls: string,
  ) {
    super()
  }
  eq(other: TextWidget): boolean {
    return other.text === this.text && other.cls === this.cls
  }
  toDOM(): HTMLElement {
    const el = document.createElement('span')
    el.className = this.cls
    el.setAttribute('aria-hidden', 'true')
    el.textContent = this.text
    return el
  }
}

class ImageWidget extends WidgetType {
  constructor(
    readonly src: string,
    readonly alt: string,
  ) {
    super()
  }
  eq(other: ImageWidget): boolean {
    return other.src === this.src && other.alt === this.alt
  }
  toDOM(): HTMLElement {
    const img = document.createElement('img')
    img.className = 'wn-image-img'
    img.setAttribute('src', this.src)
    img.setAttribute('alt', this.alt)
    img.setAttribute('loading', 'lazy')
    img.setAttribute('referrerpolicy', 'no-referrer')
    return img
  }
}

/** Same-width stand-in for a zero-length table cell (keeps columns aligned). */
class CellSpacerWidget extends WidgetType {
  constructor(readonly width: string) {
    super()
  }
  eq(other: CellSpacerWidget): boolean {
    return other.width === this.width
  }
  toDOM(): HTMLElement {
    const el = document.createElement('span')
    el.className = 'wn-table-cell wn-table-cell-empty'
    if (this.width) el.style.width = this.width
    return el
  }
}

function widgetFor(spec: WidgetSpec): WidgetType {
  switch (spec.type) {
    case 'text':
      return new TextWidget(spec.text, spec.cls)
    case 'image':
      return new ImageWidget(spec.src, spec.alt)
    case 'cell-spacer':
      return new CellSpacerWidget(spec.width)
  }
}

const hideDeco = Decoration.replace({})
const punctDeco = Decoration.mark({ class: 'wn-punct' })
const activeLineDeco = Decoration.line({ class: 'wn-line-active' })

function joinCls(...parts: (string | undefined)[]): string {
  return parts.filter(Boolean).join(' ')
}

/** Pure span → decoration mapping; exported for tests. */
export function buildDecorations(
  state: EditorState,
  plugins: ContentPlugin[],
  links: LinkContext = {},
): { decorations: DecorationSet; spans: PlacedSpan[]; active: Set<number> } {
  const { spans, blocks } = decorateDocument(state.doc.toString(), plugins, links)
  const active = activeLineSet(state, blocks)
  const ranges: Range<Decoration>[] = []

  for (const l of active) {
    ranges.push(activeLineDeco.range(state.doc.line(l + 1).from))
  }

  for (const sp of spans) {
    const isActive = active.has(sp.line)
    switch (sp.kind) {
      case 'line': {
        const cls = joinCls(sp.cls, isActive ? sp.activeCls : sp.inactiveCls)
        if (cls) ranges.push(Decoration.line({ class: cls }).range(sp.from))
        break
      }
      case 'mark': {
        const cls = joinCls(sp.cls, isActive ? sp.activeCls : sp.inactiveCls)
        if (sp.to > sp.from) {
          ranges.push(Decoration.mark({ class: cls, attributes: sp.attrs }).range(sp.from, sp.to))
        }
        break
      }
      case 'hide':
        if (sp.to > sp.from) ranges.push((isActive ? punctDeco : hideDeco).range(sp.from, sp.to))
        break
      case 'replace':
        if (sp.to > sp.from) {
          const deco = isActive
            ? punctDeco
            : sp.widget
              ? Decoration.replace({ widget: widgetFor(sp.widget) })
              : hideDeco
          ranges.push(deco.range(sp.from, sp.to))
        }
        break
      case 'widget':
        // Content widgets (images, bullets) are collapsed-state only; layout
        // widgets (table cell spacers) stay while editing so columns align.
        if (sp.widget && (!isActive || sp.widget.type === 'cell-spacer')) {
          ranges.push(Decoration.widget({ widget: widgetFor(sp.widget), side: 1 }).range(sp.from))
        }
        break
    }
  }

  return { decorations: Decoration.set(ranges, true), spans, active }
}

export interface LivePreview {
  extension: Extension
  /** True when the line is currently expanded (selection-touched). */
  isLineActive(view: EditorView, lineIndex: number): boolean
}

/**
 * The live-preview extension. Rebuilds on doc/selection change; the walker
 * memoises per document string, so selection-only updates skip the grammar
 * pass. `links` is read at every rebuild (page-relative wiki links follow
 * the current page; existence answers feed the missing-link class).
 */
export function livePreview(
  plugins: ContentPlugin[],
  links: () => LinkContext = () => ({}),
): LivePreview {
  const vp = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet
      active: Set<number>
      constructor(view: EditorView) {
        const built = buildDecorations(view.state, plugins, links())
        this.decorations = built.decorations
        this.active = built.active
      }
      update(u: ViewUpdate): void {
        if (u.docChanged || u.selectionSet) {
          const built = buildDecorations(u.state, plugins, links())
          this.decorations = built.decorations
          this.active = built.active
        }
      }
    },
    { decorations: (v) => v.decorations },
  )
  return { extension: vp, isLineActive: (view, i) => view.plugin(vp)?.active.has(i) ?? false }
}
