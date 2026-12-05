// ─── CM6 widgets — DOM for the plugins' WidgetSpec ───────────────────────────
// Collapsed-state stand-ins (bullet glyph, image) and the layout spacer for
// zero-length table cells. Attributes match the reader's output.

import { WidgetType } from '@codemirror/view'
import type { WidgetSpec } from '../types'

export class TextWidget extends WidgetType {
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

export class ImageWidget extends WidgetType {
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
export class CellSpacerWidget extends WidgetType {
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

export function widgetFor(spec: WidgetSpec): WidgetType {
  switch (spec.type) {
    case 'text':
      return new TextWidget(spec.text, spec.cls)
    case 'image':
      return new ImageWidget(spec.src, spec.alt)
    case 'cell-spacer':
      return new CellSpacerWidget(spec.width)
  }
}
