// Het netwerkdeel van de verkopers-zelfcontrole. Bewust klein en streng: alleen de URL die de eigenaar zelf opgeeft (nooit een adres uit een antwoord), geen omleidingen, vaste tijdslimiet en grootte-limiet,
// hoogstens 6 verzoeken, een pauze tussen verzoeken, en voor een niet-lokaal adres alleen na een uitdrukkelijke bevestiging van de eigenaar.
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { signJwt, kopie } from './testkit.mjs'

export const VERSION = '1.0.0'
export const UA = `agentic-commerce-check/${VERSION} (+https://github.com/holistis/agentic-commerce-check)`
const MAX_BODY = 256 * 1024
const TIMEOUT_MS = 10_000

export function parseTarget(raw) {
  let u
  try { u = new URL(raw) } catch { throw new Error('the URL is not valid') }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('only http and https URLs are allowed')
  if (u.username || u.password) throw new Error('a URL with a user name or password is not allowed')
  const host = u.hostname.replace(/^\[|\]$/g, '')
  const local = host === 'localhost' || host === '127.0.0.1' || host === '::1'
  if (u.protocol === 'http:' && !local) throw new Error('plain http is only allowed for localhost, a paid route must use https')
  u.hash = ''
  return { url: u.toString(), origin: u.origin, scheme: u.protocol.slice(0, -1), local }
}

async function request(url, { method = 'GET', headers = {}, fetchImpl = fetch, timeoutMs = TIMEOUT_MS } = {}) {
  try {
    const res = await fetchImpl(url, { method, redirect: 'manual', headers: { 'user-agent': UA, accept: 'application/json', ...headers }, signal: AbortSignal.timeout(timeoutMs) })
    const hs = {}
    res.headers.forEach((v, k) => { hs[k.toLowerCase()] = v })
    let body = ''
    if (res.body && method !== 'HEAD') {
      const chunks = []
      let n = 0
      for await (const ch of res.body) { n += ch.length; if (n > MAX_BODY) { try { await res.body.cancel() } catch { /* al gesloten */ } return { status: res.status, headers: hs, body: '', error: `the response is larger than ${MAX_BODY} bytes` } } chunks.push(ch) }
      body = Buffer.concat(chunks).toString('utf8')
    }
    return { status: res.status, headers: hs, body }
  } catch (e) { return { status: 0, headers: {}, body: '', error: e && e.name === 'TimeoutError' ? 'timeout' : String(e && e.message || e).slice(0, 80) } }
}
const pause = (ms) => new Promise((r) => setTimeout(r, ms))

// een betaaltoken dat NIET van de betaaldienst komt: een wegwerpsleutel, een uitgever die niet bestaat, de echte quote van de verkoper erin. Een verkoper die dit doorlaat, controleert niets.
export function forgedPaymentHeader(quoteEntry, now = Math.floor(Date.now() / 1000)) {
  const key = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const quote = quoteEntry && quoteEntry.extra && quoteEntry.extra.quoteToken
  let aud = 'https://selfcheck.invalid'
  try { aud = JSON.parse(Buffer.from(String(quote).split('.')[1], 'base64url').toString('utf8')).iss || aud } catch { /* standaardwaarde */ }
  const token = signJwt({ alg: 'ES256', kid: 'selfcheck-throwaway', typ: 'JWT' }, { iss: 'https://selfcheck.invalid/not-the-payment-service', aud, sub: 'agentic-commerce-check self-check, not a payment', iat: now, exp: now + 60, payment_id: 'selfcheck-' + randomBytes(6).toString('hex'), quote_token: quote }, { privateKey: key.privateKey })
  const payload = { x402Version: 2, accepted: kopie(quoteEntry), payload: { paymentToken: token } }
  return Buffer.from(JSON.stringify(payload)).toString('base64')
}

export async function collect(target, { active = false, jwksUrl, jwksExplicit = false, fetchImpl, gapMs = 1000, timeoutMs } = {}) {
  const t = typeof target === 'string' ? parseTarget(target) : target
  const opt = { fetchImpl, timeoutMs }
  const obs = { url: t.url, origin: t.origin, scheme: t.scheme, local: t.local, now: Date.now(), unpaid: [] }
  obs.unpaid.push(await request(t.url, opt))
  await pause(gapMs)
  obs.unpaid.push(await request(t.url, opt))
  const jurl = jwksUrl || `${t.origin}/.well-known/jwks.json`
  await pause(gapMs)
  obs.jwks = { explicit: jwksExplicit, resp: await request(jurl, opt) }
  if (active) {
    await pause(gapMs)
    obs.head = await request(t.url, { ...opt, method: 'HEAD' })
    await pause(gapMs)
    obs.garbage = await request(t.url, { ...opt, headers: { 'payment-signature': 'selfcheck-this-is-not-a-payment' } })
    // het verzoek met een vervalst betaaltoken heeft de echte vereisten nodig die de verkoper zelf gaf
    const first = obs.unpaid[0]
    let entry = null
    try { const d = JSON.parse(Buffer.from(first.headers['payment-required'] || '', 'base64').toString('utf8')); entry = (d.accepts || []).find((e) => e && e.scheme === 'exact' && e.network === 'aws:base') } catch { /* geen leesbare vereisten */ }
    await pause(gapMs)
    obs.forged = entry ? await request(t.url, { ...opt, headers: { 'payment-signature': forgedPaymentHeader(entry) } }) : undefined
  }
  return obs
}
