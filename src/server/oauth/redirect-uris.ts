// ─── Redirect URI rules ─────────────────────────────────────────────────────
// One place for what an app may register (admin form, CIMD documents) and
// how a presented redirect_uri is matched against the registered ones.

/** Registered redirect URIs per client (admin form and CIMD documents alike). */
export const MAX_REDIRECT_URIS = 10

const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '[::1]']

/** http on a loopback host: a native app listening on this computer. */
export function isLoopback(url: URL): boolean {
  return url.protocol === 'http:' && LOOPBACK_HOSTS.includes(url.hostname)
}

/** A redirect URI a client may register: https, or http on a loopback host (native apps). */
export function isAcceptableRedirectUri(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false
  try {
    const u = new URL(raw)
    return !u.hash && (u.protocol === 'https:' || isLoopback(u))
  } catch {
    return false
  }
}

/** Exact match, except that a loopback redirect URI matches on any port. */
export function redirectAllowed(registered: readonly string[], presented: string): boolean {
  let p: URL
  try {
    p = new URL(presented)
  } catch {
    return false
  }
  if (p.hash) return false
  return registered.some((r) => {
    if (r === presented) return true
    let u: URL
    try {
      u = new URL(r)
    } catch {
      return false
    }
    return (
      isLoopback(u) &&
      isLoopback(p) &&
      u.hostname === p.hostname &&
      u.pathname === p.pathname &&
      u.search === p.search
    )
  })
}
