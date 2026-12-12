// Proeven voor de verkopers-zelfcontrole. Elke opzettelijke fout van de nep-verkoper moet bij zijn eigen regel gemeld worden, de goede verkoper mag niets krijgen.
// Gebruik: node --test test/seller-check.test.mjs
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import http from 'node:http'
import { startMock, FAULTS } from '../lib/mockseller.mjs'
import { collect, parseTarget, forgedPaymentHeader } from '../lib/sellernet.mjs'
import { evaluate, clean, summarise } from '../lib/sellercheck.mjs'
import { parseJwt } from '../lib/verify.mjs'

for (const f of FAULTS) {
  const label = f.label || f.name
  test(`nep-verkoper: ${label}`, async () => {
    const m = await startMock(f.name)
    try {
      const obs = await collect(m.url, { active: true, gapMs: 0, ...(f.collect ? f.collect(m) : {}) })
      const { results, info } = evaluate(obs, f.cfg ? f.cfg(m) : {})
      const st = Object.fromEntries(results.map((r) => [r.id, r.status]))
      if (f.id) assert.equal(st[f.id], f.status, `${label}: verwacht ${f.id} ${f.status}, kreeg ${st[f.id]}\n${results.filter((r) => r.status !== 'PASS').map((r) => r.status + ' ' + r.id + ' ' + r.message).join('\n')}`)
      else {
        const slecht = results.filter((r) => r.status === 'FAIL' || r.status === 'WARN')
        assert.deepEqual(slecht, [], 'een goede verkoper mag geen FAIL of WARN krijgen')
        assert.equal(st.Q15, 'PASS', 'de handtekening moet echt gecontroleerd zijn, niet overgeslagen')
        assert.equal(st.A03, 'PASS')
        assert.equal(info.forgedReason, 'invalid_payment')
        assert.ok(m.count() <= 6, `hoogstens 6 verzoeken, kreeg ${m.count()}`)
      }
    } finally { await m.close() }
  })
}

test('nep-verkoper: een sleutelset achter de betaalmuur krijgt een uitleg die de oorzaak noemt', async () => {
  const m = await startMock('jwks402')
  try {
    const obs = await collect(m.url, { active: false, gapMs: 0 })
    const { results } = evaluate(obs, {})
    const j = results.find((r) => r.id === 'J01')
    assert.equal(j.status, 'WARN')
    assert.match(j.message, /payment middleware/)
    assert.match(j.message, /paid routes/)
  } finally { await m.close() }
})

test('zonder --active gaan er alleen twee GET-verzoeken en een JWKS-verzoek heen, en de weigerproeven worden overgeslagen', async () => {
  const m = await startMock('clean')
  try {
    const obs = await collect(m.url, { active: false, gapMs: 0 })
    assert.equal(m.count(), 3)
    const { results } = evaluate(obs, {})
    for (const id of ['A01', 'A02', 'A03']) assert.equal(results.find((r) => r.id === id).status, 'SKIP')
    assert.equal(summarise(results).FAIL, 0)
  } finally { await m.close() }
})

test('een niet-lokaal adres zonder https wordt geweigerd, ook als de zelfcontrole het niet zelf test', async () => {
  const m = await startMock('clean')
  try {
    const obs = await collect(m.url, { gapMs: 0 })
    obs.scheme = 'http'
    const { results } = evaluate(obs, { local: false })
    assert.equal(results.find((r) => r.id === 'R09').status, 'FAIL')
  } finally { await m.close() }
})

test('adressen: alleen http(s), geen gebruikersnaam, http alleen voor localhost', () => {
  for (const x of ['ftp://example.com/x', 'http://example.com/x', 'https://user:pw@example.com/x', 'niet een url', 'file:///etc/passwd', 'javascript:alert(1)']) assert.throws(() => parseTarget(x), undefined, x)
  assert.equal(parseTarget('http://localhost:3000/x').local, true)
  assert.equal(parseTarget('http://127.0.0.1/x').local, true)
  assert.equal(parseTarget('https://api.example.com/w').local, false)
})

test('een omleiding wordt niet gevolgd', async () => {
  let andereKant = 0
  const s = http.createServer((req, res) => { if (req.url === '/elders') { andereKant++; res.writeHead(200).end('x') } else res.writeHead(302, { location: '/elders' }).end() })
  await new Promise((r) => s.listen(0, '127.0.0.1', r))
  try {
    const obs = await collect(`http://127.0.0.1:${s.address().port}/weather`, { gapMs: 0 })
    assert.equal(obs.unpaid[0].status, 302)
    assert.equal(andereKant, 0)
  } finally { s.closeAllConnections?.(); s.close() }
})

test('een te groot antwoord wordt afgekapt en gemeld', async () => {
  const s = http.createServer((req, res) => { res.writeHead(402, { 'content-type': 'application/json' }); res.end(Buffer.alloc(300 * 1024, 97)) })
  await new Promise((r) => s.listen(0, '127.0.0.1', r))
  try {
    const obs = await collect(`http://127.0.0.1:${s.address().port}/weather`, { gapMs: 0 })
    assert.match(obs.unpaid[0].error, /larger than/)
  } finally { s.closeAllConnections?.(); s.close() }
})

test('tekst van de verkoper kan geen stuurtekens in het rapport zetten', () => {
  assert.equal(clean('a\u001b[31mb\u0007\n'), 'a?[31mb??')
  assert.equal(clean('x'.repeat(500)).length, 60)
})

test('het vervalste betaaltoken komt niet van de betaaldienst en draagt de quote van de verkoper', async () => {
  const m = await startMock('clean')
  try {
    const obs = await collect(m.url, { gapMs: 0 })
    const doc = JSON.parse(Buffer.from(obs.unpaid[0].headers['payment-required'], 'base64').toString('utf8'))
    const entry = doc.accepts[0]
    const payment = JSON.parse(Buffer.from(forgedPaymentHeader(entry), 'base64').toString('utf8'))
    assert.deepEqual(payment.accepted, entry)
    const t = parseJwt(payment.payload.paymentToken)
    assert.match(t.payload.iss, /^https:\/\/selfcheck\.invalid\//)
    assert.equal(t.payload.quote_token, entry.extra.quoteToken)
    assert.equal(t.payload.aud, m.origin)
    assert.match(t.payload.sub, /not a payment/)
  } finally { await m.close() }
})

test('vijandige of rare antwoorden laten de beoordeling nooit crashen', () => {
  const mk = (accepts, headers = {}, status = 402) => ({ now: Date.now(), scheme: 'https', origin: 'https://x.example', unpaid: [{ status, headers, body: '{}' }, null], local: false, ...(accepts === undefined ? {} : { }) })
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64')
  const zaken = [
    { 'payment-required': b64({ accepts: 'x' }) }, { 'payment-required': b64({ accepts: [null, 1, 'x', []] }) },
    { 'payment-required': b64({ accepts: [{ scheme: 'exact', network: 'aws:base', extra: null }] }) },
    { 'payment-required': b64({ accepts: [{ scheme: 'exact', network: 'aws:base', amount: {}, extra: { quoteToken: 5 } }] }) },
    { 'payment-required': b64({ accepts: [{ scheme: 'exact', network: 'aws:base', amount: '1', extra: { quoteToken: 'a.b.c' } }] }) },
    { 'payment-required': b64({ accepts: [{ scheme: 'exact', network: 'aws:base', amount: '1', extra: { quoteToken: '__proto__.__proto__.x' } }] }) },
    { 'payment-required': b64(['a']) }, { 'payment-required': '!!!' }, { 'payment-required': b64(null) }, {},
  ]
  for (const h of zaken) { const o = mk(undefined, h); assert.doesNotThrow(() => evaluate(o, {})); assert.doesNotThrow(() => evaluate({ ...o, unpaid: [] }, {})) }
  assert.doesNotThrow(() => evaluate({ unpaid: [{ error: 'timeout', status: 0, headers: {}, body: '' }] }, {}))
})

test('met --active gaan er precies zes verzoeken heen, en elke regel van een goede verkoper noemt zijn bron', async () => {
  const m = await startMock('clean')
  try {
    const obs = await collect(m.url, { active: true, gapMs: 0 })
    assert.equal(m.count(), 6)
    const { results } = evaluate(obs, { productId: 'prod-mock12345' })
    for (const r of results.filter((x) => x.status !== 'SKIP')) assert.notEqual(r.source, '', `regel ${r.id} noemt geen bron`)
  } finally { await m.close() }
})

test('een adres uit een antwoord wordt nooit opgehaald', async () => {
  let kanarie = 0
  const k = http.createServer((req, res) => { kanarie++; res.writeHead(200).end('{}') })
  await new Promise((r) => k.listen(0, '127.0.0.1', r))
  const canary = `http://127.0.0.1:${k.address().port}`
  const m = await startMock('canary', { canary })
  try {
    const obs = await collect(m.url, { active: true, gapMs: 0 })
    evaluate(obs, {})
    assert.equal(kanarie, 0, 'de zelfcontrole haalde een adres op dat in het antwoord van de verkoper stond')
  } finally { await m.close(); k.closeAllConnections?.(); k.close() }
})

test('een verkoper die nooit antwoordt geeft een time-out in plaats van te blijven hangen', async () => {
  const s = http.createServer(() => { /* antwoordt nooit */ })
  await new Promise((r) => s.listen(0, '127.0.0.1', r))
  try {
    const t0 = Date.now()
    const obs = await collect(`http://127.0.0.1:${s.address().port}/weather`, { gapMs: 0, timeoutMs: 300 })
    assert.equal(obs.unpaid[0].error, 'timeout')
    assert.ok(Date.now() - t0 < 5000)
    assert.doesNotThrow(() => evaluate(obs, {}))
  } finally { s.closeAllConnections?.(); s.close() }
})

import { spawnSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const CLI = path.join(path.dirname(fileURLToPath(new URL(import.meta.url))), '..', 'tools', 'seller-check.mjs')
const cli = (...a) => spawnSync(process.execPath, [CLI, ...a], { encoding: 'utf8', timeout: 60000 })
// een kindproces dat een server in DIT proces aanspreekt moet asynchroon draaien, anders staat de server stil terwijl het kind wacht
const cliAsync = (...a) => new Promise((res) => { const p = spawn(process.execPath, [CLI, ...a]); let o = '', e = ''; p.stdout.on('data', (d) => { o += d }); p.stderr.on('data', (d) => { e += d }); p.on('close', (status) => res({ status, stdout: o, stderr: e })) })
const tmpFile = (name, text) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'sellercli-')); const f = path.join(d, name); fs.writeFileSync(f, text); return f }

test('opdrachtregel: een adres buiten localhost wordt zonder bevestiging niet benaderd', () => {
  const r = cli('--url', 'https://seller.invalid/weather')
  assert.equal(r.status, 2)
  assert.match(r.stderr, /--confirm-own-endpoint/)
})

test('opdrachtregel: een sleutelbestand met privevelden wordt geweigerd', () => {
  const f = tmpFile('key.json', JSON.stringify({ kty: 'EC', crv: 'P-256', x: 'AAAA', y: 'AAAA', d: 'AAAA' }))
  const r = cli('--url', 'http://127.0.0.1:9/weather', '--public-jwk', f)
  assert.equal(r.status, 2)
  assert.match(r.stderr, /private key/)
})

test('opdrachtregel: onbekende opties en slechte waarden stoppen met code 2', () => {
  assert.equal(cli('--url', 'http://127.0.0.1:9/x', '--nope').status, 2)
  assert.equal(cli('--url', 'http://127.0.0.1:9/x', '--product-id', 'x; rm -rf').status, 2)
  assert.equal(cli('--url', 'http://127.0.0.1:9/x', '--from-file', tmpFile('x.json', '{"unpaid":"nee"}')).status, 2)
})

test('opdrachtregel: exitcode 1 bij een FAIL en 0 bij een goede verkoper, met een leesbaar JSON-bestand', async () => {
  const goed = await startMock('clean'), fout = await startMock('wrongAud')
  try {
    const uit = tmpFile('uit.json', '')
    const a = await cliAsync('--url', goed.url, '--json', uit)
    assert.equal(a.status, 0, a.stdout)
    assert.equal(JSON.parse(fs.readFileSync(uit, 'utf8')).summary.FAIL, 0)
    const b = await cliAsync('--url', fout.url)
    assert.equal(b.status, 1)
    assert.match(b.stdout, /FAIL Q04/)
  } finally { await goed.close(); await fout.close() }
})

test('opdrachtregel: een opgeslagen antwoord wordt zonder netwerk beoordeeld', async () => {
  const m = await startMock('clean')
  let obs
  try { obs = await collect(m.url, { gapMs: 0 }) } finally { await m.close() }
  const f = tmpFile('saved.json', JSON.stringify({ unpaid: obs.unpaid, jwks: { resp: obs.jwks.resp } }))
  const r = cli('--url', m.url, '--from-file', f)
  assert.equal(r.status, 0, r.stdout)
  assert.match(r.stdout, /FAIL 0 \| WARN 0/)
})

test('opdrachtregel: de ingebouwde zelftest slaagt', () => {
  const r = cli('--self-test')
  assert.equal(r.status, 0, r.stdout.slice(-400))
  assert.match(r.stdout, /SELF-TEST OK/)
})

test('opdrachtregel: een JWKS-adres op een andere plek vraagt dezelfde bevestiging, ook vanaf een lokaal adres', () => {
  const r = cli('--url', 'http://127.0.0.1:9/weather', '--jwks-url', 'https://keys.invalid/jwks.json')
  assert.equal(r.status, 2)
  assert.match(r.stderr, /another origin/)
  assert.equal(cli('--url', 'http://127.0.0.1:9/weather', '--jwks-url', 'ftp://keys.invalid/x').status, 2)
})

test('een verkoper die na de kop stilvalt geeft een time-out in plaats van te blijven hangen', async () => {
  const s = http.createServer((req, res) => { res.writeHead(402, { 'content-type': 'application/json' }); res.write('{"x":'); /* de rest komt nooit */ })
  await new Promise((r) => s.listen(0, '127.0.0.1', r))
  try {
    const t0 = Date.now()
    const obs = await collect(`http://127.0.0.1:${s.address().port}/weather`, { gapMs: 0, timeoutMs: 400 })
    assert.equal(obs.unpaid[0].error, 'timeout')
    assert.ok(Date.now() - t0 < 6000)
  } finally { s.closeAllConnections?.(); s.close() }
})
