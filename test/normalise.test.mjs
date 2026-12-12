// Proeven voor de normalisatielaag van de beoordeling (cleanResp en evaluate): elke vorm van kapotte waarneming geeft een nette uitslag in plaats van een uitzondering.
// Gebruik: node --test test/normalise.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { startMock } from '../lib/mockseller.mjs'
import { collect } from '../lib/sellernet.mjs'
import { cleanResp, evaluate } from '../lib/sellercheck.mjs'

test('cleanResp: alles wat geen antwoord is wordt een antwoord zonder inhoud met een fout', () => {
  for (const x of [undefined, null, 5, 'tekst', [], true]) assert.deepEqual(cleanResp(x), { status: 0, headers: {}, body: '', error: 'no usable response' })
})
test('cleanResp: de status moet een geheel getal zijn, anders status 0 met een fout', () => {
  for (const status of ['402', 402.5, NaN, null, undefined, {}, 0, 99, 600, -1, 1e9, Infinity]) { const r = cleanResp({ status, headers: {}, body: '' }); assert.equal(r.status, 0); assert.equal(r.error, 'no usable response') }
  const goed = cleanResp({ status: 402, headers: {}, body: 'x' })
  assert.equal(goed.status, 402); assert.equal(goed.error, undefined)
  for (const status of [100, 599]) assert.equal(cleanResp({ status, headers: {}, body: '' }).status, status)
})
test('cleanResp: kopteksten worden klein geschreven, alleen tekstwaarden blijven, een ander type of een lijst valt weg', () => {
  const r = cleanResp({ status: 402, headers: { 'Payment-Required': 'abc', 'X-N': 5, 'X-L': ['a'], 'X-O': {}, 'x-null': null }, body: '' })
  assert.deepEqual(r.headers, { 'payment-required': 'abc' })
  assert.deepEqual(cleanResp({ status: 402, headers: 'tekst', body: '' }).headers, {})
  assert.deepEqual(cleanResp({ status: 402, headers: [1, 2], body: '' }).headers, {})
})
test('cleanResp: de inhoud is altijd tekst en een fout alleen als tekst; een eigen foutmelding blijft staan', () => {
  assert.equal(cleanResp({ status: 200, headers: {}, body: 5 }).body, '')
  assert.equal(cleanResp({ status: 200, headers: {}, body: { a: 1 } }).body, '')
  assert.equal(cleanResp({ status: 200, headers: {}, body: 'tekst' }).body, 'tekst')
  assert.equal(cleanResp({ status: 0, headers: {}, body: '', error: 'timeout' }).error, 'timeout')
  assert.equal(cleanResp({ status: 0, headers: {}, body: '', error: 5 }).error, 'no usable response')
})
test('cleanResp wijzigt het origineel niet', () => {
  const o = { status: 402, headers: { A: 'b' }, body: 'x' }
  const kopie = JSON.stringify(o)
  cleanResp(o)
  assert.equal(JSON.stringify(o), kopie)
})

test('evaluate met een waarneming die geen waarneming is: R01 FAIL, zes stand-regels, geen uitzondering', () => {
  for (const x of [undefined, null, 5, 'tekst', [], {}, { unpaid: 5 }, { unpaid: [] }, { unpaid: [null] }, { unpaid: [{}] }, { unpaid: ['x', 'y'] }]) {
    const { results, info } = evaluate(x, {})
    const r01 = results.find((r) => r.id === 'R01')
    assert.equal(r01.status, 'FAIL', JSON.stringify(x))
    assert.equal(info.diagnosis.length, 6)
  }
})
test('evaluate met een ongeldige instelling gebruikt de standaard in plaats van te vallen', async () => {
  const m = await startMock('clean')
  try {
    const obs = await collect(m.url, { gapMs: 0 })
    for (const cfg of [null, undefined, 5, 'x', []]) assert.equal(evaluate(obs, cfg).results.find((r) => r.id === 'R01').status, 'PASS')
  } finally { await m.close() }
})
test('evaluate kijkt hoogstens naar twee monsters, hoeveel er ook meekomen', async () => {
  const m = await startMock('clean')
  try {
    const obs = await collect(m.url, { gapMs: 0 })
    const veel = { ...obs, unpaid: Array.from({ length: 5000 }, () => obs.unpaid[0]) }
    const t0 = Date.now()
    const { results } = evaluate(veel, {})
    assert.ok(Date.now() - t0 < 2000)
    assert.equal(results.find((r) => r.id === 'Q11').status, 'WARN', 'twee gelijke monsters geven dezelfde jti')
  } finally { await m.close() }
})
test('een waarneming met onbruikbare onderdelen: de sleutelset en de weigerproeven worden overgeslagen of gemeld, niet gebruikt', async () => {
  const m = await startMock('clean')
  try {
    const obs = await collect(m.url, { gapMs: 0, active: true })
    const stuk = { ...obs, jwks: { explicit: 'ja', resp: 5 }, head: 'x', garbage: [], forged: null }
    const { results } = evaluate(stuk, {})
    const st = Object.fromEntries(results.map((r) => [r.id, r.status]))
    assert.equal(st.A01, 'WARN'); assert.equal(st.A02, 'WARN')
    assert.equal(st.A03, 'SKIP')
    assert.notEqual(st.Q15, 'PASS', 'zonder bruikbare sleutelset is de handtekening niet gecontroleerd')
  } finally { await m.close() }
})
