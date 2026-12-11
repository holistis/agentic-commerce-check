// Draait de gedeelde draadvoorbeelden van AWS (aws/fiat-extension-for-x402, test/fixtures/cross-lang) tegen onze eigen onafhankelijke implementatie.
// De AWS-bestanden worden NIET meegeleverd: wijs ernaar met AWS_FIXTURES (standaard ./aws-lokaal). Uitvoer: een regel per geval, PASS of VERSCHIL.
import fs from 'node:fs'
import path from 'node:path'
import { createHash, createECDH, createPrivateKey, sign as csign } from 'node:crypto'
import { verifyPayment, verifyDpop, parsePrice, kmsKid, jwkThumbprint, b64u } from '../lib/verify.mjs'

const DIR = process.env.AWS_FIXTURES || path.join(process.cwd(), 'aws-lokaal')
const lees = (f) => JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'))
const keys = lees('keys.json'), quote = lees('quote.json'), ptok = lees('payment-token.json'), dpop = lees('dpop-proof.json'), vec = lees('behaviour-vectors.json')

// testsleutels: d = SHA-512(label) mod n, openbare sleutel = d maal de generator (zoals keys.json voorschrijft)
function derive(label, crv) {
  const n = BigInt('0x' + keys.derivation.curveOrders[crv])
  const d = BigInt('0x' + createHash('sha512').update(label, 'utf8').digest('hex')) % n
  const size = crv === 'P-256' ? 32 : 48
  const dBuf = Buffer.from(d.toString(16).padStart(size * 2, '0'), 'hex')
  const ecdh = createECDH(crv === 'P-256' ? 'prime256v1' : 'secp384r1')
  ecdh.setPrivateKey(dBuf)
  const pub = ecdh.getPublicKey()
  const x = b64u(pub.subarray(1, 1 + size)), y = b64u(pub.subarray(1 + size))
  return { privateKey: createPrivateKey({ key: { kty: 'EC', crv, x, y, d: b64u(dBuf) }, format: 'jwk' }), publicJwk: { kty: 'EC', crv, x, y } }
}
function signJwt(header, payload, k) {
  const si = b64u(JSON.stringify(header)) + '.' + b64u(JSON.stringify(payload))
  const hash = header.alg === 'ES256' ? 'sha256' : 'sha384'
  return si + '.' + b64u(csign(hash, Buffer.from(si), { key: k.privateKey, dsaEncoding: 'ieee-p1363' }))
}
const seller = derive(keys.keys.seller.label, 'P-256'), service = derive(keys.keys.service.label, 'P-384'), buyer = derive(keys.keys.buyer.label, 'P-256')
const stuur = { seller, service, buyer }
for (const [naam, k] of Object.entries(stuur)) {
  const verwacht = naam === 'service' ? keys.keys.service.jwks.keys[0] : keys.keys[naam].publicJwk
  if (k.publicJwk.x !== verwacht.x || k.publicJwk.y !== verwacht.y) { console.log('STOP: afgeleide sleutel', naam, 'komt niet overeen met keys.json'); process.exit(2) }
}
const merge = (basis, patch) => { const o = { ...basis }; for (const [k, v] of Object.entries(patch || {})) { if (v === null) delete o[k]; else o[k] = v } return o }
const kopie = (x) => JSON.parse(JSON.stringify(x))

let pass = 0
const verschillen = []
const meld = (soort, naam, ok, detail = '') => { if (ok) pass++; else verschillen.push(`${soort} | ${naam} | ${detail}`); console.log((ok ? 'PASS     ' : 'VERSCHIL ') + soort + ' | ' + naam + (ok ? '' : ' | ' + detail)) }

// verifier
for (const c of vec.verifier.cases) {
  const base = ptok.verify
  let claims = kopie(ptok.claims), header = kopie(ptok.header), requirements = kopie(base.requirements), now = base.now, quoteToken = quote.quoteToken
  if (c.now) now = c.now
  if (c.quoteClaims) {
    quoteToken = signJwt(quote.header, merge(JSON.parse(quote.payloadJson), c.quoteClaims), seller)
    claims.quote_token = quoteToken
    requirements.extra = { ...requirements.extra, quoteToken }
  }
  if (c.requirements) requirements = merge(requirements, c.requirements)
  if (c.paymentTokenClaims) claims = merge(claims, c.paymentTokenClaims)
  if (c.paymentTokenHeader) header = merge(header, c.paymentTokenHeader)
  const token = c.paymentTokenClaims || c.paymentTokenHeader || c.quoteClaims ? signJwt(header, claims, service) : ptok.token
  const got = verifyPayment({ token, requirements, now, sellerKey: keys.keys.seller.publicJwk, serviceJwks: keys.keys.service.jwks, paymentTokenIssuer: base.paymentTokenIssuer })
  const e = c.expected
  const ok = got.isValid === e.isValid && (e.isValid ? got.payer === e.payer && got.paymentId === e.paymentId : got.invalidReason === e.invalidReason)
  const zelfdeTekst = e.isValid || got.invalidMessage === e.invalidMessage
  meld('verifier', c.name, ok, `onze uitkomst ${JSON.stringify(got)} tegen ${JSON.stringify(e)}`)
  if (ok && !zelfdeTekst) console.log('          (alleen de tekst van de foutmelding verschilt: ' + got.invalidMessage + ' | ' + e.invalidMessage + ')')
}
// DPoP
const dBase = dpop.verify
for (const c of vec.dpop.cases) {
  let claims = kopie(dpop.claims)
  if (c.proofClaims) claims = merge(claims, c.proofClaims)
  const proof = c.proofClaims ? signJwt(dpop.header, claims, buyer) : dpop.proof
  const options = merge(dBase.options, c.options)
  let got
  try { got = { claims: verifyDpop(proof, { ...options, now: c.now || dBase.now }) } } catch (e) { got = { error: e.message } }
  meld('dpop', c.name, JSON.stringify(got) === JSON.stringify(c.expected) || (got.claims && c.expected.claims && JSON.stringify(Object.entries(got.claims).sort()) === JSON.stringify(Object.entries(c.expected.claims).sort())), `onze uitkomst ${JSON.stringify(got).slice(0, 200)} tegen ${JSON.stringify(c.expected).slice(0, 200)}`)
}
// nonce-opslag
for (const c of vec.dpopNonceStore.cases) {
  const gezien = new Map(), calls = []
  const store = { add: (jti, exp) => { calls.push([jti, exp]); if (gezien.has(jti)) return false; gezien.set(jti, exp); return true } }
  const options = merge(dBase.options, c.options)
  let eerste = null, tweede = null
  try { verifyDpop(dpop.proof, { ...options, now: dBase.now, nonceStore: store }) } catch (e) { eerste = e.message }
  try { verifyDpop(dpop.proof, { ...options, now: dBase.now, nonceStore: store }) } catch (e) { tweede = e.message }
  const ok = eerste === null && calls[0] && calls[0][0] === c.expected.addedJti && calls[0][1] === c.expected.addedExpiresAt && tweede === c.expected.replayError
  meld('nonce', c.name, ok, `calls ${JSON.stringify(calls[0])}, eerste ${eerste}, tweede ${tweede}`)
}
// prijs, kms-kid, duimafdruk
for (const c of vec.parsePrice.cases) {
  let got
  try { got = parsePrice(c.price) } catch (e) { got = { error: e.message } }
  const ok = c.expected.errorPrefix ? typeof got.error === 'string' && got.error.startsWith(c.expected.errorPrefix) : got.amount === c.expected.amount && got.asset === c.expected.asset
  meld('prijs', JSON.stringify(c.price), ok, `onze uitkomst ${JSON.stringify(got)} tegen ${JSON.stringify(c.expected)}`)
}
for (const c of vec.kmsKid.cases) meld('kms-kid', c.keyArn.slice(-30), kmsKid(c.keyArn) === c.kid, `onze kid ${kmsKid(c.keyArn)} tegen ${c.kid}`)
for (const c of vec.jwkThumbprint.cases) meld('duimafdruk', c.name, jwkThumbprint(c.jwk) === c.thumbprint, `onze ${jwkThumbprint(c.jwk)} tegen ${c.thumbprint}`)
// vaste tokens zelf
const fixed = verifyPayment({ token: ptok.token, requirements: ptok.verify.requirements, now: ptok.verify.now, sellerKey: keys.keys.seller.publicJwk, serviceJwks: keys.keys.service.jwks, paymentTokenIssuer: ptok.verify.paymentTokenIssuer })
meld('vast token', 'payment-token.json verify', fixed.isValid === true && fixed.payer === ptok.verify.expected.payer)
const legacy = verifyPayment({ token: ptok.legacyToken, requirements: ptok.legacyVerify.requirements || ptok.verify.requirements, now: ptok.legacyVerify.now || ptok.verify.now, sellerKey: keys.keys.seller.publicJwk, serviceJwks: keys.keys.service.jwks, paymentTokenIssuer: ptok.verify.paymentTokenIssuer })
meld('vast token', 'legacy quote wordt geweigerd', legacy.isValid === false && legacy.invalidReason === ptok.legacyVerify.expected.invalidReason, JSON.stringify(legacy))
const totaal = pass + verschillen.length
console.log(`\nRESULTAAT: ${pass} van ${totaal} gevallen komen overeen met AWS, ${verschillen.length} verschil(len)`)
process.exit(verschillen.length ? 1 : 0)
