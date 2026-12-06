import { describe, it, expect } from 'vitest'
import {
  hashCredential,
  matchesHash,
  newClientId,
  newCredential,
  pkceChallenge,
} from '../oauth/tokens'
import { parseForm, singleParams } from '../oauth/form-body'

describe('oauth credentials', () => {
  it('issues prefixed, 256-bit, unique credentials and hashes them', () => {
    const a = newCredential('wn_at_')
    const b = newCredential('wn_at_')
    expect(a).toMatch(/^wn_at_[A-Za-z0-9_-]{43}$/)
    expect(a).not.toBe(b)
    expect(newClientId()).toMatch(/^wnc_[A-Za-z0-9_-]{22}$/)
    expect(hashCredential(a)).toMatch(/^[0-9a-f]{64}$/)
    expect(matchesHash(a, hashCredential(a))).toBe(true)
    expect(matchesHash(b, hashCredential(a))).toBe(false)
    expect(matchesHash(a, 'not-a-hash')).toBe(false)
  })

  it('computes the PKCE S256 challenge (RFC 7636 appendix B)', () => {
    expect(pkceChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe(
      'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    )
  })
})

describe('form bodies', () => {
  it('keeps repeated parameters visible so endpoints can refuse them', () => {
    const body = parseForm('grant_type=client_credentials&scope=a+b&scope=c&x=%26')
    expect(body).toEqual({ grant_type: 'client_credentials', scope: ['a b', 'c'], x: '&' })
    expect(singleParams(body)).toEqual({ ok: false, repeated: 'scope' })
    expect(singleParams(parseForm('a=1&b=2'))).toEqual({ ok: true, params: { a: '1', b: '2' } })
    expect(singleParams(undefined)).toEqual({ ok: true, params: {} })
  })
})
