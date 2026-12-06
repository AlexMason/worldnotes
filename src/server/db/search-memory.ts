// ─── In-memory search scoring (mirrors pages-pg `search`) ───────────────────
// A port of pg_trgm word similarity plus a word-prefix match standing in for
// English stemming, combined with the same weights as the SQL. Only the
// behaviors pinned by the repository contract suite are guaranteed to agree
// with Postgres; production always runs Postgres.

import { SNIPPET_END, SNIPPET_START } from './repository'

/** pg_trgm.word_similarity_threshold default (the `<%` operator). */
const WORD_SIMILARITY_THRESHOLD = 0.6
const SNIPPET_BEFORE = 8
const SNIPPET_AFTER = 16

function words(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
}

/** pg_trgm trigrams of one word, in order: padded with two spaces before, one after. */
function wordTrigrams(word: string): string[] {
  const padded = `  ${word} `
  const out: string[] = []
  for (let i = 0; i + 3 <= padded.length; i++) out.push(padded.slice(i, i + 3))
  return out
}

/**
 * pg_trgm `word_similarity(query, text)`: the best similarity between the
 * query's trigram set and any contiguous extent of the text's ordered
 * trigrams (shared / union).
 */
export function wordSimilarity(query: string, text: string): number {
  const q = new Set(words(query).flatMap(wordTrigrams))
  if (q.size === 0) return 0
  const seq = words(text).flatMap(wordTrigrams)
  let best = 0
  for (let i = 0; i < seq.length; i++) {
    if (!q.has(seq[i]!)) continue // an optimal extent starts and ends on a shared trigram
    const extent = new Set<string>()
    let shared = 0
    for (let j = i; j < seq.length && extent.size <= 2 * q.size; j++) {
      const t = seq[j]!
      if (!extent.has(t)) {
        extent.add(t)
        if (q.has(t)) shared++
      }
      if (q.has(t)) best = Math.max(best, shared / (q.size + extent.size - shared))
    }
  }
  return best
}

/** Stand-in for stemming: one word is a prefix of the other (3+ chars). */
function sameStem(a: string, b: string): boolean {
  return Math.min(a.length, b.length) >= 3 && (a.startsWith(b) || b.startsWith(a))
}

/** Query words that take part in the full-text match (pg drops stop words; we drop short ones). */
function ftsWords(query: string): string[] {
  return words(query).filter((w) => w.length >= 3)
}

function hits(queryWords: readonly string[], text: string): number {
  const doc = words(text)
  return queryWords.filter((w) => doc.some((d) => sameStem(d, w))).length
}

export interface ScoredPage {
  score: number
  snippet: string
}

/** Score one page for `query`, or null when it is not a candidate. */
export function scorePage(
  query: string,
  page: { slug: string; title: string; content: string },
): ScoredPage | null {
  const qWords = ftsWords(query)
  const titleHits = hits(qWords, page.title)
  const contentHits = hits(qWords, page.content)
  const fts = qWords.length > 0 && hits(qWords, `${page.title} ${page.content}`) === qWords.length
  const title = wordSimilarity(query, page.title)
  const slug = wordSimilarity(query, page.slug)
  const content = wordSimilarity(query, page.content)
  const trigram = Math.max(title, slug, content) >= WORD_SIMILARITY_THRESHOLD
  if (!fts && !trigram) return null
  // ts_rank_cd stand-in: weight A (title) 1.0, weight B (content) 0.4, scaled down.
  const rank = fts ? 0.1 * titleHits + 0.04 * contentHits : 0
  return {
    score: rank + 2 * title + slug + 0.5 * content,
    snippet: snippet(qWords, page.content),
  }
}

/** A window of content words around the first match, matches highlighted. */
function snippet(queryWords: readonly string[], content: string): string {
  const tokens = content.split(/\s+/).filter(Boolean)
  const isHit = (token: string): boolean =>
    words(token).some((d) => queryWords.some((w) => sameStem(d, w)))
  const first = tokens.findIndex(isHit)
  const start = first < 0 ? 0 : Math.max(0, first - SNIPPET_BEFORE)
  const end = first < 0 ? SNIPPET_BEFORE + SNIPPET_AFTER : first + SNIPPET_AFTER
  return tokens
    .slice(start, end)
    .map((t) => (isHit(t) ? `${SNIPPET_START}${t}${SNIPPET_END}` : t))
    .join(' ')
}
