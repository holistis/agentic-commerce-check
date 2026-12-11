// Een nep-verkoper op 127.0.0.1 met een lijst opzettelijke fouten. De zelfcontrole moet de goede verkoper laten slagen en elke fout bij zijn eigen regel melden.
// Alleen testsleutels (afgeleid van een openbaar label). Gebruikt door test/seller-check.test.mjs en door `seller-check --self-test`.
import http from 'node:http'
import { randomUUID, generateKeyPairSync, sign as csign } from 'node:crypto'
import { derive, signJwt, flipLast } from './testkit.mjs'
import { b64u } from './verify.mjs'
import { SENTINEL_PAY_TO } from './sellercheck.mjs'

const PRODUCT = 'prod-mock12345'
const K256 = derive('mock-seller-quote-key-p256', 'P-256')
const K384 = derive('mock-seller-quote-key-p384', 'P-384')
const OTHER = derive('mock-seller-other-key', 'P-256')
const jwk = (k, kid, alg) => ({ ...k.publicJwk, kid, alg, use: 'sig' })
export const MOCK_PUBLIC_JWK = jwk(K256, 'mock-seller-1', 'ES256')
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64')
// RSA- en P-521-sleutels voor de varianten RS256 en ES512: een wegwerpsleutel per proefrun, pas aangemaakt als een proef hem nodig heeft
let RSA, P521
const rsaKey = () => (RSA ||= generateKeyPairSync('rsa', { modulusLength: 2048 }))
const p521Key = () => (P521 ||= generateKeyPairSync('ec', { namedCurve: 'secp521r1' }))
const pubJwk = (kp, kid, alg) => ({ ...kp.publicKey.export({ format: 'jwk' }), kid, alg, use: 'sig' })

function buildEntry(f, origin, now, canary) {
  const alg = f === 'es384' ? 'ES384' : f === 'es512' ? 'ES512' : f === 'rs256' || f.startsWith('rs256Unsigned') ? 'RS256' : 'ES256'
  const key = alg === 'ES384' ? K384 : K256
  const amount = f === 'amountFormat' ? '0.123456789' : f === 'zeroAmount' ? '0' : '0.10'
  const currency = f === 'wrongAsset' ? 'EUR' : 'USD'
  let iat = now, exp = now + 300
  if (f === 'clockSkew') { iat = now - 200; exp = iat + 300 }
  if (f === 'lifetimeMismatch') exp = iat + 120
  if (f === 'expMissing') exp = undefined
  const jti = f === 'sameJti' ? 'fixed-jti-0001' : randomUUID()
  const pid = f === 'productIdFormat' ? 'x' : PRODUCT
  const payload = {
    iss: f === 'issNotUrl' ? 'seller' : f === 'issMismatch' ? 'http://127.0.0.1:1' : f === 'canary' ? canary : origin, aud: f === 'wrongAud' ? 'somewhere:else' : 'aws:marketplace', iat, exp, jti,
    price: { amount: f === 'priceMismatch' ? '0.20' : amount, currency }, scheme: 'exact', network: f === 'networkMismatch' ? 'aws:other' : 'aws:base',
    payTo: pid, reference: 'RESOURCE', settlement: { mode: 'immediate', product_id: f === 'payToMismatch' ? 'prod-differs999' : pid }, description: 'Weather',
  }
  if (f === 'noJti') delete payload.jti
  if (f === 'expMissing') delete payload.exp
  const header = { alg, kid: 'mock-seller-1', typ: 'JWT' }
  if (f === 'noKid') delete header.kid
  let token
  if (f === 'algNone') token = b64u(JSON.stringify({ alg: 'none', kid: 'mock-seller-1', typ: 'JWT' })) + '.' + b64u(JSON.stringify(payload)) + '.'
  else if (alg === 'ES512' || alg === 'RS256') {
    const si = b64u(JSON.stringify(header)) + '.' + b64u(JSON.stringify(payload))
    if (f.startsWith('rs256Unsigned')) token = si + '.'
    else token = si + '.' + b64u(alg === 'ES512' ? csign('sha512', Buffer.from(si), { key: p521Key().privateKey, dsaEncoding: 'ieee-p1363' }) : csign('sha256', Buffer.from(si), rsaKey().privateKey))
  } else token = signJwt(header, payload, key)
  if (f === 'badSignature') token = flipLast(token)
  if (f === 'quoteMalformed') token = 'abc'
  const entry = { scheme: 'exact', network: 'aws:base', asset: 'iso4217:' + currency, amount, payTo: f === 'payToLeak' ? PRODUCT : SENTINEL_PAY_TO, maxTimeoutSeconds: f === 'zeroTimeout' ? 0 : 300, extra: { description: 'Weather', settlement: { mode: 'immediate' }, quoteToken: token } }
  if (f === 'noQuote') delete entry.extra.quoteToken
  if (f === 'wrongNetwork') { entry.network = 'eip155:8453'; entry.asset = 'iso4217:USD' }
  return entry
}

function jwksBody(f) {
  const good = jwk(f === 'es384' ? K384 : K256, 'mock-seller-1', f === 'es384' ? 'ES384' : 'ES256')
  if (f === 'es512') return { keys: [pubJwk(p521Key(), 'mock-seller-1', 'ES512')] }
  if (f === 'rs256') return { keys: [pubJwk(rsaKey(), 'mock-seller-1', 'RS256')] }
  if (f === 'rs256UnsignedNoAlg') return { keys: [{ ...K256.publicJwk, kid: 'mock-seller-1', use: 'sig' }] }
  if (f === 'jwksBadValue') return { keys: [good, { kty: 'EC', crv: 'P-256', x: 'a', y: 'a', kid: 'bad-1' }] }
  if (f === 'jwksKeyAlgMismatch') return { keys: [{ ...good, alg: 'RS256' }] }
  if (f === 'jwksWrongKey') return { keys: [jwk(OTHER, 'mock-seller-1', 'ES256')] }
  if (f === 'jwksNoKid') return { keys: [jwk(OTHER, 'some-other-kid', 'ES256')] }
  if (f === 'jwksPrivate') return { keys: [{ ...good, d: 'AAAA' }] }
  if (f === 'jwksDupKid') return { keys: [good, jwk(OTHER, 'mock-seller-1', 'ES256')] }
  if (f === 'jwksBadKey') return { keys: [good, { kty: 'oct', kid: 'sym-1', k: 'AAAA' }] }
  return { keys: [good] }
}

export function startMock(f = 'clean', { canary } = {}) {
  return new Promise((resolve) => {
    let n = 0, un = 0
    const server = http.createServer((req, res) => {
      n++
      const port = server.address().port
      const origin = `http://127.0.0.1:${port}`
      const path = req.url.split('?')[0]
      if (path === '/.well-known/jwks.json') {
        if (f === 'jwks404') { res.writeHead(404).end(); return }
        if (f === 'jwks500') { res.writeHead(500).end('boom'); return }
        if (f === 'jwks402') { res.writeHead(402, { 'cache-control': 'no-store' }).end('payment required'); return }
        if (f === 'jwksRedirect') { res.writeHead(302, { location: '/elsewhere' }).end(); return }
        if (f === 'jwksHtml') { res.writeHead(200, { 'content-type': 'text/html' }).end('<html>this is not a key set</html>'); return }
        if (f === 'jwksNotJson') { res.writeHead(200, { 'content-type': 'application/json' }).end('hello'); return }
        res.writeHead(200, { 'content-type': f === 'jwksContentType' ? 'text/plain' : 'application/json' }).end(JSON.stringify(jwksBody(f)))
        return
      }
      if (path !== '/weather') { res.writeHead(404).end(); return }
      const unpaid = (reason) => {
        const now = Math.floor(Date.now() / 1000)
        un++
        const ef = f === 'sampleTwoNoJti' && un > 1 ? 'noJti' : f
        const accepts = f === 'secondEntryBad' ? [buildEntry('clean', origin, now), buildEntry('amountFormat', origin, now)] : [buildEntry(ef, origin, now, canary)]
        const doc = { x402Version: 2, error: reason, resource: { url: f === 'canary' ? canary + '/weather' : origin + '/weather', description: 'Weather', mimeType: 'application/json' }, accepts }
        const headers = { 'content-type': 'application/json' }
        if (f !== 'noCacheControl') headers['cache-control'] = 'no-store'
        if (f === 'headerNotBase64') headers['payment-required'] = 'not base64!'
        else if (f !== 'x402v1' && f !== 'status200') headers['payment-required'] = b64(doc)
        res.writeHead(f === 'status200' ? 200 : 402, headers).end(f === 'x402v1' ? JSON.stringify(doc) : '{}')
      }
      if (req.method === 'HEAD') { res.writeHead(f === 'headOk' ? 200 : 405, { allow: 'GET' }).end(); return }
      const pay = req.headers['payment-signature']
      if (pay === undefined) return unpaid('Payment required')
      let decoded = null
      try { const d = JSON.parse(Buffer.from(pay, 'base64').toString('utf8')); if (d && typeof d === 'object' && !Array.isArray(d)) decoded = d } catch { /* geen betaling */ }
      if (f === 'acceptsGarbage') { res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}'); return }
      if (decoded === null) {
        if (f === 'garbage500') { res.writeHead(500).end('boom'); return }
        if (f === 'garbage400') { res.writeHead(400, { 'content-type': 'application/json' }).end('{"error":"bad header"}'); return }
        return unpaid('Payment required')
      }
      if (f === 'acceptsForged') { res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}'); return }
      return unpaid('invalid_payment')
    })
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port
      resolve({ url: `http://127.0.0.1:${port}/weather`, origin: `http://127.0.0.1:${port}`, count: () => n, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(() => r()) }) })
    })
  })
}

// naam, verwachte uitslag (id + status), eventuele extra instellingen. 'clean' en de varianten zonder verwachting moeten zonder FAIL en zonder WARN blijven.
export const FAULTS = [
  { name: 'clean' },
  { name: 'es384' },
  { name: 'es512' },
  { name: 'rs256' },
  { name: 'rs256Unsigned', id: 'Q15', status: 'FAIL' },
  { name: 'rs256UnsignedNoAlg', id: 'Q15', status: 'FAIL' },
  { name: 'secondEntryBad', id: 'R05', status: 'FAIL' },
  { name: 'sampleTwoNoJti', id: 'Q11', status: 'SKIP' },
  { name: 'status200', id: 'R01', status: 'FAIL' },
  { name: 'headerNotBase64', id: 'R02', status: 'FAIL' },
  { name: 'x402v1', id: 'R11', status: 'WARN' },
  { name: 'noCacheControl', id: 'R08', status: 'WARN' },
  { name: 'wrongNetwork', id: 'R03', status: 'FAIL' },
  { name: 'wrongAsset', id: 'R04', status: 'FAIL' },
  { name: 'amountFormat', id: 'R05', status: 'FAIL' },
  { name: 'zeroAmount', id: 'R12', status: 'WARN' },
  { name: 'payToLeak', id: 'R06', status: 'WARN' },
  { name: 'zeroTimeout', id: 'R07', status: 'FAIL' },
  { name: 'noQuote', id: 'R10', status: 'FAIL' },
  { name: 'quoteMalformed', id: 'Q01', status: 'FAIL' },
  { name: 'algNone', id: 'Q02', status: 'FAIL' },
  { name: 'noKid', id: 'Q03', status: 'FAIL' },
  { name: 'wrongAud', id: 'Q04', status: 'FAIL' },
  { name: 'issNotUrl', id: 'Q05', status: 'FAIL' },
  { name: 'issMismatch', id: 'Q06', status: 'WARN' },
  { name: 'clean', id: 'Q06', status: 'FAIL', label: 'issMismatchStrict', cfg: () => ({ serviceUrl: 'https://registered.example.com' }) },
  { name: 'expMissing', id: 'Q07', status: 'FAIL' },
  { name: 'lifetimeMismatch', id: 'Q08', status: 'FAIL' },
  { name: 'clockSkew', id: 'Q09', status: 'WARN' },
  { name: 'noJti', id: 'Q10', status: 'FAIL' },
  { name: 'sameJti', id: 'Q11', status: 'WARN' },
  { name: 'priceMismatch', id: 'Q12', status: 'FAIL' },
  { name: 'networkMismatch', id: 'Q13', status: 'FAIL' },
  { name: 'payToMismatch', id: 'Q14', status: 'FAIL' },
  { name: 'productIdFormat', id: 'Q16', status: 'WARN' },
  { name: 'clean', id: 'Q17', status: 'FAIL', label: 'productIdWrong', cfg: () => ({ productId: 'prod-other999' }) },
  { name: 'badSignature', id: 'Q15', status: 'FAIL' },
  { name: 'jwksWrongKey', id: 'Q15', status: 'FAIL' },
  { name: 'jwksNoKid', id: 'J05', status: 'FAIL' },
  { name: 'jwksPrivate', id: 'J02', status: 'FAIL' },
  { name: 'jwksDupKid', id: 'J03', status: 'FAIL' },
  { name: 'jwksBadKey', id: 'J04', status: 'FAIL' },
  { name: 'jwksNotJson', id: 'J07', status: 'FAIL' },
  { name: 'jwksBadValue', id: 'J04', status: 'FAIL' },
  { name: 'jwksKeyAlgMismatch', id: 'J04', status: 'FAIL' },
  { name: 'jwks500', id: 'J01', status: 'WARN' },
  { name: 'jwks402', id: 'J01', status: 'WARN' },
  { name: 'jwksRedirect', id: 'J01', status: 'WARN' },
  { name: 'jwksHtml', id: 'J07', status: 'SKIP', label: 'jwksHtmlCatchAllForKmsSellers' },
  { name: 'jwksHtml', id: 'Q15', status: 'PASS', label: 'jwksHtmlWithPublicJwk', cfg: () => ({ publicJwk: MOCK_PUBLIC_JWK }) },
  { name: 'jwksContentType', id: 'J06', status: 'WARN' },
  { name: 'jwks404', id: 'J01', status: 'SKIP', label: 'jwks404SkippedForKmsSellers' },
  { name: 'jwks404', id: 'Q15', status: 'PASS', label: 'jwks404WithPublicJwk', cfg: () => ({ publicJwk: MOCK_PUBLIC_JWK }) },
  { name: 'clean', id: 'J01', status: 'FAIL', label: 'jwksUrlYouPassedIs404', collect: (m) => ({ jwksUrl: m.origin + '/nope', jwksExplicit: true }) },
  { name: 'headOk', id: 'A01', status: 'FAIL' },
  { name: 'acceptsGarbage', id: 'A02', status: 'FAIL' },
  { name: 'garbage500', id: 'A02', status: 'FAIL' },
  { name: 'garbage400', id: 'A02', status: 'WARN' },
  { name: 'acceptsForged', id: 'A03', status: 'FAIL' },
]
