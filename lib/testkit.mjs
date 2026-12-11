// Hulpmiddelen voor tests en vectoren: deterministische testsleutels en het ondertekenen van JWT's. Alleen voor TESTSLEUTELS, nooit voor echte sleutels.
import { createHash, createECDH, createPrivateKey, sign as csign } from 'node:crypto'
import { b64u } from './verify.mjs'

const ORDERS = {
  'P-256': 'ffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551',
  'P-384': 'ffffffffffffffffffffffffffffffffffffffffffffffffc7634d81f4372ddf581a0db248b0a77aecec196accc52973',
}

// d = SHA-512(label) mod n (grote-eind, geheel getal), de openbare sleutel is d maal de generator
export function derive(label, crv) {
  const n = BigInt('0x' + ORDERS[crv])
  const d = BigInt('0x' + createHash('sha512').update(label, 'utf8').digest('hex')) % n
  const size = crv === 'P-256' ? 32 : 48
  const dBuf = Buffer.from(d.toString(16).padStart(size * 2, '0'), 'hex')
  const ecdh = createECDH(crv === 'P-256' ? 'prime256v1' : 'secp384r1')
  ecdh.setPrivateKey(dBuf)
  const pub = ecdh.getPublicKey()
  const x = b64u(pub.subarray(1, 1 + size)), y = b64u(pub.subarray(1 + size))
  return { privateKey: createPrivateKey({ key: { kty: 'EC', crv, x, y, d: b64u(dBuf) }, format: 'jwk' }), publicJwk: { kty: 'EC', crv, x, y } }
}

export function signJwt(header, payload, key, { rawHeader, rawPayload } = {}) {
  const si = b64u(rawHeader ?? JSON.stringify(header)) + '.' + b64u(rawPayload ?? JSON.stringify(payload))
  const hash = header.alg === 'ES384' ? 'sha384' : 'sha256'
  return si + '.' + b64u(csign(hash, Buffer.from(si), { key: key.privateKey, dsaEncoding: 'ieee-p1363' }))
}

// handtekening van een ander algoritme of een andere vorm
export const rawToDer = (raw) => {
  const half = raw.length / 2
  const enc = (b) => { let i = 0; while (i < b.length - 1 && b[i] === 0) i++; let v = b.subarray(i); if (v[0] & 0x80) v = Buffer.concat([Buffer.from([0]), v]); return Buffer.concat([Buffer.from([0x02, v.length]), v]) }
  const body = Buffer.concat([enc(raw.subarray(0, half)), enc(raw.subarray(half))])
  return Buffer.concat([Buffer.from([0x30, body.length]), body])
}
export const withSignature = (token, sigBuf) => token.split('.').slice(0, 2).join('.') + '.' + b64u(sigBuf)
// verandert een teken midden in de handtekening (niet het laatste: bij een 64-byte-handtekening zijn de laatste bits opvulling en geeft een wijziging daar dezelfde bytes)
export const flipLast = (token) => { const [h, p, s] = token.split('.'); const i = 10; const c = s[i]; return h + '.' + p + '.' + s.slice(0, i) + (c === 'A' ? 'B' : 'A') + s.slice(i + 1) }
export const merge = (basis, patch) => { const o = { ...basis }; for (const [k, v] of Object.entries(patch || {})) { if (v === null) delete o[k]; else o[k] = v } return o }
export const kopie = (x) => JSON.parse(JSON.stringify(x))
