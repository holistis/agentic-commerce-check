// Maakt vectors/gap-vectors.json: testgevallen voor de regels die de AWS-voorbeelden niet raken (zie mutatie-uitkomst.json), met EIGEN testsleutels.
// ECDSA-handtekeningen zijn willekeurig: de tokens in het bestand zijn vaste bytes, nooit opnieuw genereren maar een nieuw geval toevoegen (zelfde regel als AWS).
// Gebruik: node tools/make-gap-vectors.mjs   (schrijft het bestand alleen als het nog niet bestaat, of met --overschrijf)
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { derive, signJwt, rawToDer, withSignature, flipLast, merge, kopie } from '../lib/testkit.mjs'
import { b64u, jwkThumbprint } from '../lib/verify.mjs'

const UIT = path.join(path.dirname(fileURLToPath(new URL(import.meta.url))), '..', 'vectors', 'gap-vectors.json')
if (fs.existsSync(UIT) && !process.argv.includes('--overschrijf')) { console.log('bestaat al, niets gedaan (gebruik --overschrijf om bewust te vervangen)'); process.exit(0) }

const seller = derive('agentic-quote-check/seller/v1', 'P-256')
const service = derive('agentic-quote-check/service/v1', 'P-384')
const buyer = derive('agentic-quote-check/buyer/v1', 'P-256')
const attacker = derive('agentic-quote-check/attacker/v1', 'P-256')
const attackerService = derive('agentic-quote-check/attacker-service/v1', 'P-384')
const SELLER_URL = 'https://seller.example.com', ISSUER = 'awsmp-agentpay.amazonaws.com'
const NOW = 1790000010
const sellerHdr = { alg: 'ES256', kid: 'gap-seller-1', typ: 'JWT' }
const serviceHdr = { alg: 'ES384', kid: 'gap-service-1', typ: 'JWT' }
const sellerPub = { ...seller.publicJwk, alg: 'ES256', kid: 'gap-seller-1', use: 'sig' }
const servicePub = { ...service.publicJwk, alg: 'ES384', kid: 'gap-service-1', use: 'sig' }
const quoteClaims = { iss: SELLER_URL, aud: 'aws:marketplace', iat: 1790000000, exp: 1790000300, jti: '00000000-0000-4000-8000-0000000000a1', price: { amount: '0.10', currency: 'USD' }, scheme: 'exact', network: 'aws:base', payTo: 'prod-gap0000001', reference: 'RESOURCE', settlement: { mode: 'immediate', product_id: 'prod-gap0000001' }, description: 'Weather' }
const quote = signJwt(sellerHdr, quoteClaims, seller)
const ptClaims = (q) => ({ iss: ISSUER, aud: SELLER_URL, sub: '123456789012', payment_id: 'gap-pay-0001', jti: 'gap-pay-0001', quote_token: q, iat: 1790000000, exp: 1790000300, cnf: { jkt: jwkThumbprint(buyer.publicJwk) } })
const reqs = (q) => ({ amount: '0.10', asset: 'iso4217:USD', scheme: 'exact', network: 'aws:base', extra: { quoteToken: q } })
const goodToken = signJwt(serviceHdr, ptClaims(quote), service)

const verifier = []
const V = (id, name, rule, ground, token, requirements, expected, now = NOW) => verifier.push({ id, name, rule, ground, now, token, requirements, expected })
// token en requirements dragen DEZELFDE quote (een quote twee keer ondertekenen geeft twee verschillende handtekeningen en laat de koppelingscontrole in plaats van de bedoelde regel afgaan)
const VQ = (id, name, rule, ground, q2, expected) => V(id, name, rule, ground, signJwt(serviceHdr, ptClaims(q2), service), reqs(q2), expected)
const OK = { isValid: true, payer: '123456789012', paymentId: 'gap-pay-0001' }
const BAD_QE = { isValid: false, invalidReason: 'quote_expired' }
const BAD_P = { isValid: false, invalidReason: 'invalid_payment' }, BAD_Q = { isValid: false, invalidReason: 'invalid_quote' }

V('G00', 'baseline: valid payment', 'control', 'control: the unchanged base must verify', goodToken, reqs(quote), OK)
V('G01', 'payment token: last signature character changed', 'payment token signature is verified', 'RFC 7515 section 5.2 step 8', flipLast(goodToken), reqs(quote), BAD_P)
V('G02', 'payment token: signed with a key that is not in the service JWKS (kid copied)', 'payment token signature is verified against the service JWKS', 'RFC 7515; AWS verifier steps 1 and 2', signJwt(serviceHdr, ptClaims(quote), attackerService), reqs(quote), BAD_P)
V('G03', 'payment token: alg none, empty signature', 'unsecured tokens are refused', 'RFC 8725 section 3.2', (() => { const h = b64u(JSON.stringify({ alg: 'none', kid: 'gap-service-1', typ: 'JWT' })); return h + '.' + b64u(JSON.stringify(ptClaims(quote))) + '.' })(), reqs(quote), BAD_P)
V('G04', 'payment token: alg HS256 (key confusion)', 'only the allowed asymmetric algorithms are accepted', 'RFC 8725 section 3.1', (() => { const h = b64u(JSON.stringify({ alg: 'HS256', kid: 'gap-service-1', typ: 'JWT' })); return h + '.' + b64u(JSON.stringify(ptClaims(quote))) + '.' + b64u(createHash('sha256').update('x').digest()) })(), reqs(quote), BAD_P)
V('G05', 'payment token: header says ES256 but the service key is P-384', 'algorithm must match the key curve', 'RFC 7518 section 3.4', signJwt({ ...serviceHdr, alg: 'ES256' }, ptClaims(quote), service), reqs(quote), BAD_P)
V('G06', 'payment token: DER-encoded signature instead of raw R and S', 'ECDSA signatures are the raw R||S form', 'RFC 7518 section 3.4', (() => { const t = goodToken; const sig = Buffer.from(t.split('.')[2], 'base64url'); return withSignature(t, rawToDer(sig)) })(), reqs(quote), BAD_P)
V('G07', 'payment token: kid not in the service JWKS', 'unknown kid is refused', 'AWS verifier step 2', signJwt({ ...serviceHdr, kid: 'gap-service-unknown' }, ptClaims(quote), service), reqs(quote), BAD_P)
VQ('G08', 'quote: a signature character changed (token and requirements carry the same tampered quote)', 'quote signature is verified', 'AWS verifier step 4', flipLast(quote), BAD_Q)
VQ('G09', 'quote: signed by a key that is not the configured seller key', 'the seller key is configured, never taken from the token', 'AWS verifier step 4', signJwt(sellerHdr, quoteClaims, attacker), BAD_Q)
VQ('G10', 'quote: exp in the past', 'an expired quote is refused', 'AWS verifier step 5; AWS type AgenticCommerceInvalidReason: quote_expired', signJwt(sellerHdr, { ...quoteClaims, exp: 1790000005 }, seller), BAD_QE)
VQ('G11', 'quote: iat one hour in the future', 'a quote issued in the future is refused', 'AWS quote guidelines (iat at most 5 minutes in the future)', signJwt(sellerHdr, { ...quoteClaims, iat: 1790003610, exp: 1790003900 }, seller), BAD_Q)
V('G12', 'payment token carries another valid quote than the requirements name', 'the embedded quote must equal the quote in the requirements', 'AWS verifier step 3', (() => { const other = signJwt(sellerHdr, { ...quoteClaims, jti: '00000000-0000-4000-8000-0000000000a2' }, seller); return signJwt(serviceHdr, ptClaims(other), service) })(), reqs(quote), BAD_Q)
V('G13', 'requirements ask for a higher amount', 'amount must match the quote', 'AWS verifier step 6', goodToken, { ...reqs(quote), amount: '0.20' }, BAD_P)
V('G14', 'requirements ask for another currency', 'currency must match the quote', 'AWS verifier step 6', goodToken, { ...reqs(quote), asset: 'iso4217:EUR' }, BAD_P)
V('G15', 'payment_id is an empty string', 'a payment id is required', 'AWS README (single-use key is required)', signJwt(serviceHdr, { ...ptClaims(quote), payment_id: '' }, service), reqs(quote), BAD_P)
V('G16', 'payment_id is a number', 'a payment id is a string', 'AWS README', signJwt(serviceHdr, { ...ptClaims(quote), payment_id: 12345 }, service), reqs(quote), BAD_P)

const proofHeader = { alg: 'ES256', typ: 'dpop+jwt', jwk: buyer.publicJwk }
const URL_ = 'https://seller.example.com/weather'
const ath = b64u(createHash('sha256').update(goodToken).digest())
const proofClaims = { jti: 'gap-dpop-0001', htm: 'GET', htu: URL_, iat: 1790000000, ath }
const dpopOptions = { htm: 'GET', htu: URL_, accessToken: goodToken, maxAge: 60 }
const dpop = []
const D = (id, name, rule, ground, proof, expected, options = dpopOptions) => dpop.push({ id, name, rule, ground, now: NOW, options, proof, expected })
const claimsOut = { jti: 'gap-dpop-0001', htm: 'GET', htu: URL_, iat: 1790000000, ath }
D('D00', 'baseline: valid DPoP proof', 'control', 'control', signJwt(proofHeader, proofClaims, buyer), { claims: claimsOut })
D('D01', 'proof: ath of another access token', 'ath binds the proof to the access token', 'RFC 9449 section 4.3 item 10', signJwt(proofHeader, { ...proofClaims, ath: b64u(createHash('sha256').update('other').digest()) }, buyer), { error: true })
D('D02', 'proof: last signature character changed', 'the proof signature is verified', 'RFC 9449 section 4.3 item 5', flipLast(signJwt(proofHeader, proofClaims, buyer)), { error: true })
D('D03', 'proof: signed with another key than the header jwk', 'the proof is signed with the embedded key', 'RFC 9449 section 4.3 item 6', signJwt(proofHeader, proofClaims, attacker), { error: true })
D('D04', 'proof: typ is JWT', 'typ must be dpop+jwt', 'RFC 9449 section 4.2', signJwt({ ...proofHeader, typ: 'JWT' }, proofClaims, buyer), { error: true })
D('D05', 'proof: typ in capitals (DPoP+JWT)', 'typ is compared case-insensitively', 'RFC 7515 section 4.1.9', signJwt({ ...proofHeader, typ: 'DPoP+JWT' }, proofClaims, buyer), { claims: claimsOut })
D('D06', 'proof: jti missing', 'jti is required', 'RFC 9449 section 4.2', signJwt(proofHeader, (({ jti, ...r }) => r)(proofClaims), buyer), { error: true })
D('D07', 'proof: header jwk contains a private key (d)', 'the embedded key must be public', 'RFC 9449 section 4.2', signJwt({ ...proofHeader, jwk: { ...buyer.publicJwk, d: 'AAAA' } }, proofClaims, buyer), { error: true })
D('D08', 'proof: alg none', 'unsecured proofs are refused', 'RFC 8725 section 3.2', (() => { const h = b64u(JSON.stringify({ alg: 'none', typ: 'dpop+jwt', jwk: buyer.publicJwk })); return h + '.' + b64u(JSON.stringify(proofClaims)) + '.' })(), { error: true })
D('D09', 'proof: iat is a string of digits', 'iat is a number', 'RFC 9449 section 4.2 (NumericDate)', signJwt(proofHeader, { ...proofClaims, iat: '1790000000' }, buyer), { error: true })

fs.mkdirSync(path.dirname(UIT), { recursive: true })
fs.writeFileSync(UIT, JSON.stringify({
  formatVersion: 1,
  description: 'TEST KEYS ONLY. Gap vectors for the AWS Marketplace Agentic Commerce wire rules the AWS shared fixtures do not exercise. Tokens are fixed bytes; do not regenerate, add a new case instead. Expected outcomes follow the cited rule (an RFC or the AWS documentation), not any implementation.',
  keys: { sellerPublicJwk: sellerPub, serviceJwks: { keys: [servicePub] }, buyerThumbprint: jwkThumbprint(buyer.publicJwk) },
  paymentTokenIssuer: ISSUER,
  verifier, dpop,
}, null, 1) + '\n')
console.log('geschreven:', UIT, '| verifier', verifier.length, '| dpop', dpop.length)
