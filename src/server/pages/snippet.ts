// ─── Search snippet rendering ───────────────────────────────────────────────
// Repositories return snippets with matches wrapped in SNIPPET_START/END
// control characters; JSON and MCP callers get plain text, the reader gets
// escaped HTML with <mark>.

import { SNIPPET_END, SNIPPET_START } from '../db/repository'
import { escapeHtml } from '../render/layout'

export function plainSnippet(snippet: string): string {
  return snippet.replaceAll(SNIPPET_START, '').replaceAll(SNIPPET_END, '')
}

export function snippetHtml(snippet: string): string {
  return escapeHtml(snippet).replaceAll(SNIPPET_START, '<mark>').replaceAll(SNIPPET_END, '</mark>')
}
