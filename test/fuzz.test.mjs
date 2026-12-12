// Worst-case proeven: willekeurig kapotte waarnemingen en argumenten mogen nooit een uitzondering geven, nooit stuurtekens in het rapport zetten en nooit lang duren.
// De toevalsgenerator is vast (zaad), dus elke mislukking is te herhalen. Gebruik: node --test test/fuzz.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { startMock } from '../lib/mockseller.mjs'
import { collect } from '../lib/sellernet.mjs'
import { evaluate, formatReport, summarise } from '../lib/sellercheck.mjs'
import { classify } from '../lib/guardnet.mjs'
import { runCheck } from '../tools/mcp-server.mjs'

function mulberry32(a) { return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 } }
const STAND = new Set(['PASS', 'FAIL', 'WARN', 'SKIP'])
const DIAG = new Set(['INDICATED', 'NOT INDICATED', 'NOT CHECKED', 'CANNOT BE SEEN FROM OUTSIDE'])
// FUZZ_N en FUZZ_SEED maken een grotere zoektocht mogelijk (node --test met FUZZ_N=20000); standaard blijft het vast en snel
const N = Number(process.env.FUZZ_N) || 300
const SEED = Number(process.env.FUZZ_SEED) || 20261212
const klaar = (obs) => { const { results, info } = evaluate(obs, {}); return { results, info } }

function rommel(rnd) {
  const kies = (a) => a[Math.floor(rnd() * a.length)]
  const tekst = () => kies(['', ' ', 'null', 'undefined', '{}', '[]', '0', '-1', '1e999', 'NaN', '\u0000\u0001\u001b[31m', '‮​', 'é'.repeat(50), 'A'.repeat(70000), '../../etc/passwd', '<script>alert(1)</script>', '${jndi:ldap://x}', '%00', '\r\nX-Injected: 1', 'prod-' + 'z'.repeat(500), '🚀'.repeat(30)])
  return kies([() => null, () => undefined, () => tekst(), () => Math.floor(rnd() * 1e9) - 5e8, () => 1.5, () => NaN, () => Infinity, () => true, () => [], () => [tekst()], () => ({}), () => ({ a: tekst() }), () => [[], {}, null]])()
}
function muteer(waarde, rnd, diepte = 0) {
  if (waarde === null || typeof waarde !== 'object') return rnd() < 0.3 ? rommel(rnd) : waarde
  const kopie = Array.isArray(waarde) ? [...waarde] : { ...waarde }
  const sleutels = Object.keys(kopie)
  if (!sleutels.length) return kopie
  const n = 1 + Math.floor(rnd() * 3)
  for (let i = 0; i < n; i++) {
    const k = sleutels[Math.floor(rnd() * sleutels.length)]
    const r = rnd()
    if (r < 0.2) delete kopie[k]
    else if (r < 0.5) kopie[k] = rommel(rnd)
    else if (diepte < 4) kopie[k] = muteer(kopie[k], rnd, diepte + 1)
  }
  return kopie
}
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64')
const b64u = (o) => Buffer.from(JSON.stringify(o)).toString('base64url')

async function basis() {
  const m = await startMock('clean')
  try { return await collect(m.url, { active: true, gapMs: 0 }) } finally { await m.close() }
}

test('300 willekeurig kapotte waarnemingen: nooit een uitzondering, altijd bekende standen, zes stand-regels, een rapport zonder stuurtekens', async () => {
  const obs0 = await basis()
  const rnd = mulberry32(SEED)
  let aantal = 0
  for (let i = 0; i < N; i++) {
    let obs = JSON.parse(JSON.stringify(obs0))
    // eerst op het niveau van de waarneming, dan binnenin de eisen en de quote
    const r = rnd()
    if (r < 0.4) obs = muteer(obs, rnd)
    else {
      const doc = JSON.parse(Buffer.from(obs.unpaid[0].headers['payment-required'], 'base64').toString('utf8'))
      const e = doc.accepts[0]
      if (r < 0.7) obs.unpaid[0].headers['payment-required'] = b64(muteer(doc, rnd))
      else {
        const [h, p, s] = e.extra.quoteToken.split('.')
        const kop = JSON.parse(Buffer.from(h, 'base64url')), last = JSON.parse(Buffer.from(p, 'base64url'))
        const token = rnd() < 0.5 ? [b64u(muteer(kop, rnd)), p, s] : [h, b64u(muteer(last, rnd)), s]
        e.extra.quoteToken = token.join('.')
        obs.unpaid[0].headers['payment-required'] = b64(doc)
      }
    }
    let uit
    try { uit = klaar(obs) } catch (x) { assert.fail(`uitzondering bij geval ${i}: ${x && x.stack}`) }
    for (const row of uit.results) { assert.ok(STAND.has(row.status), `geval ${i}: ${row.status}`); assert.equal(typeof row.message, 'string'); assert.match(row.message, /^[\x20-\x7e]*$/, `geval ${i} ${row.id}`) }
    assert.equal(uit.info.diagnosis.length, 6)
    for (const d of uit.info.diagnosis) assert.ok(DIAG.has(d.state))
    const tekst = formatReport({ target: 'https://x.example', results: uit.results, info: uit.info, date: '2026-12-12', version: '1.0.0' })
    assert.match(tekst, /^[\x20-\x7e\n]*$/, `geval ${i}: stuurtekens of niet-ASCII in het rapport`)
    JSON.stringify({ summary: summarise(uit.results), results: uit.results, info: uit.info })
    aantal++
  }
  assert.equal(aantal, N)
})

test('de sleutelset en de weigerproeven met willekeurige rommel: geen uitzondering, ook niet met een enorme of vreemde inhoud', async () => {
  const obs0 = await basis()
  const rnd = mulberry32(SEED + 1)
  for (let i = 0; i < N; i++) {
    const obs = JSON.parse(JSON.stringify(obs0))
    const k = ['jwks', 'head', 'garbage', 'forged'][i % 4]
    if (k === 'jwks') {
      const sleutels = JSON.parse(obs.jwks.resp.body).keys
      obs.jwks.resp.body = rnd() < 0.5 ? JSON.stringify(muteer({ keys: sleutels }, rnd)) : JSON.stringify(rommel(rnd))
      obs.jwks.resp.headers['content-type'] = rnd() < 0.5 ? 'application/json' : String(rommel(rnd))
      obs.jwks.explicit = rnd() < 0.5
    } else obs[k] = muteer(obs[k], rnd)
    let uit
    try { uit = klaar(obs) } catch (x) { assert.fail(`uitzondering bij geval ${i} (${k}): ${x && x.stack}`) }
    for (const row of uit.results) assert.match(row.message, /^[\x20-\x7e]*$/)
  }
})

test('worst case omvang: 500 aanbiedingen in een antwoord, 1500 sleutels in een sleutelset en een quote van 200 kB blijven snel en geven geen uitzondering', async () => {
  const obs0 = await basis()
  const doc = JSON.parse(Buffer.from(obs0.unpaid[0].headers['payment-required'], 'base64').toString('utf8'))
  const veel = JSON.parse(JSON.stringify(obs0))
  veel.unpaid[0].headers['payment-required'] = b64({ ...doc, accepts: Array.from({ length: 500 }, () => doc.accepts[0]) })
  veel.unpaid[1].headers['payment-required'] = veel.unpaid[0].headers['payment-required']
  let t0 = Date.now()
  const a = klaar(veel)
  assert.ok(Date.now() - t0 < 5000, `500 aanbiedingen duurden ${Date.now() - t0} ms`)
  assert.ok(a.results.length > 0)

  const sleutels = JSON.parse(obs0.jwks.resp.body).keys
  const keys = Array.from({ length: 1500 }, (_, i) => ({ ...sleutels[0], kid: 'k' + i }))
  const jw = JSON.parse(JSON.stringify(obs0)); jw.jwks.resp.body = JSON.stringify({ keys })
  t0 = Date.now()
  const b = klaar(jw)
  assert.ok(Date.now() - t0 < 5000, `1500 sleutels duurden ${Date.now() - t0} ms`)
  assert.ok(b.results.length > 0)

  const groot = JSON.parse(JSON.stringify(obs0))
  const d2 = JSON.parse(JSON.stringify(doc)); d2.accepts[0].extra.quoteToken = 'a.' + 'B'.repeat(200000) + '.c'
  groot.unpaid[0].headers['payment-required'] = b64(d2)
  t0 = Date.now()
  klaar(groot)
  assert.ok(Date.now() - t0 < 3000, `een quote van 200 kB duurde ${Date.now() - t0} ms`)
})

test('classify met willekeurige tekst: nooit een uitzondering en altijd een van de drie uitkomsten', () => {
  const rnd = mulberry32(5)
  const tekens = '0123456789abcdef:.%[]xX '
  for (let i = 0; i < 3000; i++) {
    let s = ''; const n = Math.floor(rnd() * 40)
    for (let j = 0; j < n; j++) s += tekens[Math.floor(rnd() * tekens.length)]
    assert.ok(['public', 'loopback', 'private'].includes(classify(s)), s)
  }
  for (const x of [null, undefined, 5, {}, [], NaN]) assert.ok(['public', 'loopback', 'private'].includes(classify(x)))
})

test('runCheck met willekeurige argumenten: nooit een uitzondering, altijd een resultaat met isError, nooit netwerkverkeer zonder toestemming', async () => {
  const m = await startMock('clean')
  try {
    const rnd = mulberry32(99)
    for (let i = 0; i < 400; i++) {
      const args = rnd() < 0.5 ? rommel(rnd) : muteer({ url: m.url, active: false, confirm_own_endpoint: false, product_id: 'prod-abc123', service_url: 'https://x.example', jwks_url: m.url + '/j', public_jwk: { kty: 'EC' } }, rnd)
      if (args && typeof args === 'object' && args.confirm_own_endpoint === true) continue
      const r = await runCheck(args, { gapMs: 0 })
      assert.equal(typeof r.isError, 'boolean'); assert.ok(Array.isArray(r.content))
    }
    assert.equal(m.count(), 0, 'er mocht niets verstuurd worden zonder toestemming')
  } finally { await m.close() }
})
