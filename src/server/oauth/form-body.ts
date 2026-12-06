// ─── application/x-www-form-urlencoded bodies ───────────────────────────────
// The OAuth token and revocation endpoints (and the consent form) take form
// bodies; Fastify parses only JSON and text by default. RFC 6749 §3.1/§3.2
// forbid repeating a parameter, so repeats are kept visible (as arrays) for
// the endpoint to refuse with `invalid_request` rather than silently picking
// one.

import type { FastifyInstance } from 'fastify'

/** A parsed form: one value per name, or every value when a name repeats. */
export type FormBody = Record<string, string | string[]>

/** Forms here carry a handful of short parameters. */
const FORM_BODY_LIMIT = 16 * 1024

export function parseForm(raw: string): FormBody {
  const body: FormBody = {}
  for (const [name, value] of new URLSearchParams(raw)) {
    const prev = body[name]
    body[name] = prev === undefined ? value : [...(Array.isArray(prev) ? prev : [prev]), value]
  }
  return body
}

/** The single-valued parameters of `body`, or the first name that repeats. */
export function singleParams(
  body: unknown,
): { ok: true; params: Record<string, string> } | { ok: false; repeated: string } {
  const params: Record<string, string> = {}
  if (body === null || typeof body !== 'object') return { ok: true, params }
  for (const [name, value] of Object.entries(body)) {
    if (typeof value !== 'string') return { ok: false, repeated: name }
    params[name] = value
  }
  return { ok: true, params }
}

export function registerFormBody(app: FastifyInstance): void {
  app.addContentTypeParser(
    'application/x-www-form-urlencoded',
    { parseAs: 'string', bodyLimit: FORM_BODY_LIMIT },
    (_req, raw, done) => done(null, parseForm(raw as string)),
  )
}
