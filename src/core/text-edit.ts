// ─── Text edits — pure helpers for DOM- and CM6-free editing commands ───────
// Commands compute a `TextEdit` over the page source; editor surfaces apply
// it as a minimal change so history, selection mapping and decorations stay
// stable (never a whole-document replace).

import type { BlockRegion, ContentPlugin, TextEdit, TextSelection } from './types'
import { buildDocument } from './document'

export type { TextEdit, TextSelection, TextCommand, PluginKeyBinding } from './types'

const isHigh = (c: number): boolean => c >= 0xd800 && c <= 0xdbff
const isLow = (c: number): boolean => c >= 0xdc00 && c <= 0xdfff

/**
 * Smallest single replacement turning `old` into `next`: common prefix and
 * suffix are kept. Boundaries never split a surrogate pair.
 */
export function minimalChange(
  old: string,
  next: string,
): { from: number; to: number; insert: string } {
  const max = Math.min(old.length, next.length)
  let p = 0
  while (p < max && old.charCodeAt(p) === next.charCodeAt(p)) p++
  if (p > 0 && isHigh(old.charCodeAt(p - 1))) p--
  let s = 0
  while (s < max - p && old.charCodeAt(old.length - 1 - s) === next.charCodeAt(next.length - 1 - s))
    s++
  if (s > 0 && isLow(old.charCodeAt(old.length - s))) s--
  return { from: p, to: old.length - s, insert: next.slice(p, next.length - s) }
}

/** TextEdit for a pure string op that produced `next` and a new selection. */
export function editFromText(old: string, next: string, selection: TextSelection): TextEdit {
  return { ...minimalChange(old, next), selection }
}

/** Absolute offset of each line start (split('\n') semantics). */
export function lineStarts(text: string): number[] {
  const starts = [0]
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) starts.push(i + 1)
  return starts
}

/** 0-based line index containing offset `pos`. */
export function lineAt(starts: number[], pos: number): number {
  let lo = 0
  let hi = starts.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (starts[mid]! <= pos) lo = mid
    else hi = mid - 1
  }
  return lo
}

let lastBlocks: { text: string; plugins: ContentPlugin[]; blocks: BlockRegion[] } | null = null

/**
 * The block region (fence, table …) covering source line `line`, if any.
 * The block pass is memoised on the last (text, plugins) pair so key
 * commands falling through several plugins parse the document once.
 */
export function blockAtLine(
  text: string,
  line: number,
  plugins: ContentPlugin[],
): BlockRegion | null {
  if (lastBlocks?.text !== text || lastBlocks.plugins !== plugins) {
    lastBlocks = { text, plugins, blocks: buildDocument(text, plugins).blocks }
  }
  for (const b of lastBlocks.blocks) {
    if (line >= b.startLine && line <= b.endLine) return b
  }
  return null
}
