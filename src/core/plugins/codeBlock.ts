// ─── Code block plugin — fenced ``` ``` ``` ``` ``` ``` ``` ``` ``` ``` ───────
// The first consumer of the block pass (document.ts). Purely DECLARATIVE:
// detection + verbatim line mode + classes. No per-token work — region lines
// are single text tokens the reader emits verbatim (escapeHTML) and the editor
// leaves undecorated apart from the walker's line classes. That IS the
// grammar: nothing inside a fence is parsed, so `**bold**`, [[wiki]], |tables|
// and <script> survive as literal source on BOTH surfaces.
//
// GFM-compat: an unclosed fence runs to EOF.

import type { ContentPlugin, BlockDef } from '../types'

const FENCE_OPEN = /^```/
const FENCE_CLOSE = /^\s*```\s*$/

interface FenceState {
  /** Absolute index of the opening fence line. */
  open: number
  /** Absolute index of the closing fence line, or -1 when unclosed-to-EOF. */
  close: number
}

const codeBlockDef: BlockDef = {
  type: 'code-block',
  match(lines: string[], start: number): { endLine: number; state: FenceState } | null {
    if (!FENCE_OPEN.test(lines[start])) return null
    for (let i = start + 1; i < lines.length; i++) {
      if (FENCE_CLOSE.test(lines[i])) return { endLine: i, state: { open: start, close: i } }
    }
    return { endLine: lines.length - 1, state: { open: start, close: -1 } }
  },
  lineMode(): 'verbatim' {
    return 'verbatim'
  },
  wrapperClass: 'wn-code-block',
  lineClass(index: number, state?: unknown): string {
    const s = state as FenceState
    return index === s.open || index === s.close ? 'wn-code-fence' : 'wn-code-line'
  },
}

export const codeBlockPlugin: ContentPlugin = {
  name: 'code-block',
  version: '1.0.0',
  kind: 'content',
  tokens: [],
  blocks: [codeBlockDef],
}
