// Onafhankelijke tweede implementatie van de draadregels van AWS Marketplace Agentic Commerce (exact-schema): quote, betaaltoken, DPoP-bewijs, prijs, kms-kid, jwk-duimafdruk.
// Zonder afhankelijkheden, alleen node:crypto. Gebouwd uit de publieke beschrijving en de gedeelde voorbeelden van AWS (vector-informed, NIET spec-only: wij lazen de voorbeelden voor we bouwden).
// MIT. Alleen voor testen en lezen; dit is geen vervanging van de AWS-SDK en geen certificering.
import { createHash, createPublicKey, verify as cverify } from 'node:crypto'

const ALG = { ES256: { hash: 'sha256', crv: 'P-256' }, ES384: { hash: 'sha384', crv: 'P-384' } }
const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x)
export const b64u = (b) => Buffer.from(b).toString('base64url')

export class JwtError extends Error {}

export function parseJwt(token) {
  if (typeof token !== 'string') throw new JwtError('token is not a string')
  const p = token.split('.')
  if (p.length !== 3 || p.some((x) => !/^[A-Za-z0-9_-]*$/.test(x))) throw new JwtError('token is malformed')
  let header, payload
  try {
    header = JSON.parse(Buffer.from(p[0], 'base64url').toString('utf8'))
    payload = JSON.parse(Buffer.from(p[1], 'base64url').toString('utf8'))
  } catch {
    throw new JwtError('token is not valid JSON')
  }
  if (!isObj(header) || !isObj(payload)) throw new JwtError('token parts are not objects')
  return { header, payload, signingInput: p[0] + '.' + p[1], signature: Buffer.from(p[2], 'base64url') }
}

// geeft null als de handtekening klopt, anders een korte reden. Alleen ES256 en ES384, en het sleuteltype moet bij het algoritme passen (geen alg-verwarring).
export function verifySignature(jwt, jwk) {
  const a = ALG[jwt.header.alg]
  if (!a) return 'unsupported algorithm'
  if (!isObj(jwk) || jwk.kty !== 'EC' || jwk.crv !== a.crv) return 'key does not match the algorithm'
  if (jwk.alg && jwk.alg !== jwt.header.alg) return 'key alg does not match the token alg'
  let key
  try { key = createPublicKey({ key: { kty: 'EC', crv: jwk.crv, x: jwk.x, y: jwk.y }, format: 'jwk' }) } catch { return 'key is not a valid public key' }
  const raw = a.crv === 'P-256' ? 64 : 96
  if (jwt.signature.length !== raw) return 'signature has the wrong length'
  return cverify(a.hash, Buffer.from(jwt.signingInput), { key, dsaEncoding: 'ieee-p1363' }, jwt.signature) ? null : 'signature does not verify'
}

// een geheel getal, of een tekenreeks van alleen cijfers (zoals de AWS-voorbeelden die toelaten); anders null
const readInt = (v) => (Number.isInteger(v) ? v : typeof v === 'string' && /^[0-9]+$/.test(v) ? Number(v) : null)

export function verifyPayment({ token, requirements, now, sellerKey, serviceJwks, paymentTokenIssuer }) {
  const bad = (reason, message) => ({ isValid: false, invalidReason: reason, invalidMessage: message })
  let pt
  try { pt = parseJwt(token) } catch (e) { return bad('invalid_payment', 'Payment token signature invalid: ' + e.message) }
  if (!pt.header.kid) return bad('invalid_payment', 'Payment token signature invalid: Payment token has no kid')
  const jwk = ((serviceJwks && serviceJwks.keys) || []).find((k) => k.kid === pt.header.kid)
  if (!jwk) return bad('invalid_payment', 'Payment token signature invalid: unknown kid')
  const e1 = verifySignature(pt, jwk)
  if (e1) return bad('invalid_payment', 'Payment token signature invalid: ' + e1)
  const c = pt.payload
  if (c.iat !== undefined) {
    const iat = readInt(c.iat)
    if (iat === null) return bad('invalid_payment', 'Payment token signature invalid: Issued At claim (iat) must be an integer.')
    if (iat > now) return bad('invalid_payment', 'Payment token signature invalid: The token is not yet valid (iat)')
  }
  if (c.nbf !== undefined) {
    const nbf = readInt(c.nbf)
    if (nbf === null || nbf > now) return bad('invalid_payment', 'Payment token signature invalid: The token is not yet valid (nbf)')
  }
  if (!Number.isInteger(c.exp) || c.exp < now) return bad('payment_expired', 'Payment token expired')
  if (c.iss !== paymentTokenIssuer) return bad('invalid_payment', 'Payment token issuer is not the payment service')
  // de quote
  const quoteToken = requirements && requirements.extra && requirements.extra.quoteToken
  let q
  try { q = parseJwt(quoteToken) } catch (e) { return bad('invalid_quote', 'Quote token signature invalid: ' + e.message) }
  const e2 = verifySignature(q, sellerKey)
  if (e2) return bad('invalid_quote', 'Quote token signature invalid: ' + e2)
  const qc = q.payload
  if (qc.nbf !== undefined && !(readInt(qc.nbf) !== null && readInt(qc.nbf) <= now)) return bad('invalid_quote', 'Quote token signature invalid: The token is not yet valid (nbf)')
  if (qc.iat !== undefined && !(readInt(qc.iat) !== null && readInt(qc.iat) <= now)) return bad('invalid_quote', 'Quote token signature invalid: The token is not yet valid (iat)')
  if (!Number.isInteger(qc.exp) || qc.exp < now) return bad('quote_expired', 'Quote token expired')
  if (!requirements.scheme || !requirements.network || qc.scheme !== requirements.scheme || qc.network !== requirements.network) return bad('invalid_quote', 'Quote is for a different scheme or network')
  if (c.quote_token !== quoteToken) return bad('invalid_quote', 'Payment token does not carry this quote')
  if (typeof c.aud !== 'string' || c.aud !== qc.iss) return bad('invalid_payment', 'Payment token audience is not the quote issuer')
  if (typeof c.payment_id !== 'string' || c.payment_id === '') return bad('invalid_payment', 'Missing payment_id in payment token')
  if (!isObj(qc.price) || qc.price.amount !== requirements.amount || 'iso4217:' + qc.price.currency !== requirements.asset) return bad('invalid_payment', 'Amount or currency mismatch')
  return { isValid: true, payer: c.sub, paymentId: c.payment_id }
}

export const DPOP_LEEWAY = 5 // seconden, naar beide kanten (65 seconden oud is goed, 66 niet; 5 vooruit is goed, 6 niet)

export function jwkThumbprint(jwk) {
  const members = jwk.kty === 'EC' ? ['crv', 'kty', 'x', 'y'] : jwk.kty === 'RSA' ? ['e', 'kty', 'n'] : jwk.kty === 'OKP' ? ['crv', 'kty', 'x'] : null
  if (!members) throw new Error('unsupported key type')
  const o = {}
  for (const m of members) o[m] = jwk[m]
  return b64u(createHash('sha256').update(JSON.stringify(o)).digest())
}

export function verifyDpop(proof, { htm, htu, accessToken, maxAge = 60, now, nonceStore }) {
  const p = parseJwt(proof)
  if (typeof p.header.typ !== 'string' || p.header.typ.toLowerCase() !== 'dpop+jwt') throw new JwtError('DPoP proof typ must be dpop+jwt (RFC 7515 4.1.9: compared case-insensitively)')
  if (!isObj(p.header.jwk) || 'd' in p.header.jwk) throw new JwtError('DPoP proof needs a public jwk in its header')
  const e = verifySignature(p, p.header.jwk)
  if (e) throw new JwtError('DPoP proof signature invalid: ' + e)
  const c = p.payload
  if (typeof c.jti !== 'string' || c.jti === '') throw new JwtError('DPoP proof needs a jti')
  if (c.htm !== htm) throw new JwtError(`DPoP proof htm mismatch: expected '${htm}', got '${c.htm}'`)
  if (c.htu !== htu) throw new JwtError(`DPoP proof htu mismatch: expected '${htu}', got '${c.htu}'`)
  if (!Number.isInteger(c.iat)) throw new JwtError('DPoP proof needs an integer iat')
  if (c.iat > now + DPOP_LEEWAY) throw new JwtError('DPoP proof issued in the future')
  if (now - c.iat > maxAge + DPOP_LEEWAY) throw new JwtError('DPoP proof expired')
  if (accessToken !== undefined) {
    const ath = b64u(createHash('sha256').update(accessToken).digest())
    if (c.ath !== ath) throw new JwtError('DPoP proof ath mismatch')
  }
  if (nonceStore && nonceStore.add(c.jti, c.iat + maxAge + DPOP_LEEWAY + 1) === false) throw new JwtError('DPoP proof replay detected')
  return c
}

export function parsePrice(price) {
  const fout = (m) => { throw new Error(m + String(typeof price === 'string' ? JSON.stringify(price) : price)) }
  let amount, asset = 'iso4217:USD'
  if (typeof price === 'number') {
    if (!Number.isFinite(price) || price < 0) fout('Invalid price: ')
    amount = numberToDecimal(price)
  } else if (typeof price === 'string') {
    const m = /^\s*(\$)?\s*([0-9]+(?:\.[0-9]+)?)\s*([A-Z]{3})?\s*$/.exec(price)
    if (!m) fout('Invalid price: ')
    amount = m[2]
    if (m[3]) asset = 'iso4217:' + m[3]
  } else fout('Invalid price: ')
  const dec = amount.includes('.') ? amount.split('.')[1].length : 0
  if (dec > 8) fout('Price may have at most 8 decimal places: ')
  return { amount, asset }
}

// getal naar tekst zonder e-notatie ("1e-7" wordt "0.0000001"), in de kortste vorm waarmee het terug te lezen is
function numberToDecimal(n) {
  const s = String(n)
  if (!/e/i.test(s)) return s
  const [mant, exp] = s.toLowerCase().split('e')
  const [i, f = ''] = mant.split('.')
  const e = Number(exp)
  if (e < 0) return '0.' + '0'.repeat(-e - 1) + i + f
  const digits = i + f
  const zeros = e - f.length
  return zeros >= 0 ? digits + '0'.repeat(zeros) : digits.slice(0, digits.length + zeros) + '.' + digits.slice(digits.length + zeros)
}

export function kmsKid(keyArn) {
  const a = keyArn.indexOf('alias/')
  if (a >= 0) return keyArn.slice(a + 'alias/'.length)
  const k = keyArn.indexOf(':key/')
  if (k >= 0) return keyArn.slice(k + 1)
  return keyArn
}
