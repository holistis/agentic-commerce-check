// Proeven voor de vertaling naar de zes bekende verkopersfouten (lib/diagnose.mjs). Elke stand wordt bewezen met een nep-verkoper met een opzettelijke fout; de goede verkoper mag nergens INDICATED krijgen.
// Gebruik: node --test test/diagnose.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { startMock, FAULTS, MOCK_PUBLIC_JWK } from '../lib/mockseller.mjs'
import { collect } from '../lib/sellernet.mjs'
import { evaluate, formatReport } from '../lib/sellercheck.mjs'
import { MODES, diagnose } from '../lib/diagnose.mjs'

const STANDEN = ['INDICATED', 'NOT INDICATED', 'NOT CHECKED', 'CANNOT BE SEEN FROM OUTSIDE']
async function run(fault, { active = true, cfg = {}, mutate, canary } = {}) {
  const m = await startMock(fault, canary ? { canary } : {})
  try {
    const obs = await collect(m.url, { active, gapMs: 0 })
    if (mutate) mutate(obs)
    const { results, info } = evaluate(obs, cfg)
    return { results, info, d: Object.fromEntries(info.diagnosis.map((x) => [x.id, x])), obs }
  } finally { await m.close() }
}
const standen = (r) => Object.fromEntries(Object.entries(r.d).map(([k, v]) => [k, v.state]))

test('een goede verkoper met --active: niets INDICATED, twee fouten niet te zien van buiten', async () => {
  const r = await run('clean')
  assert.deepEqual(standen(r), { F1: 'NOT INDICATED', F2: 'NOT INDICATED', F3: 'NOT INDICATED', F4: 'CANNOT BE SEEN FROM OUTSIDE', F5: 'CANNOT BE SEEN FROM OUTSIDE', F6: 'NOT INDICATED' })
  for (const x of Object.values(r.d)) assert.deepEqual(x.evidence, [])
  for (const id of ['F1', 'F2', 'F3', 'F6']) assert.equal(r.d[id].fix, undefined, 'een fout die niet wordt aangewezen krijgt geen herstel')
})
test('zonder --active kan HEAD niet beoordeeld worden en dat staat er', async () => {
  const r = await run('clean', { active: false })
  assert.equal(r.d.F6.state, 'NOT CHECKED'); assert.match(r.d.F6.note, /--active/)
  assert.equal(r.d.F1.state, 'NOT INDICATED')
})

for (const [fault, id] of [['badSignature', 'Q15'], ['jwksWrongKey', 'Q15'], ['jwksNoKid', 'J05'], ['noKid', 'Q03']]) {
  test(`sleutel en handtekening (${fault}): F1 INDICATED met ${id} als bewijs, de rest blijft staan`, async () => {
    const r = await run(fault)
    assert.equal(r.d.F1.state, 'INDICATED'); assert.ok(r.d.F1.evidence.includes(id), JSON.stringify(r.d.F1.evidence)); assert.match(r.d.F1.fix, /same key/)
    assert.notEqual(r.d.F6.state, 'INDICATED'); assert.notEqual(r.d.F3.state, 'INDICATED')
  })
}
test('zonder sleutel (geen sleutelset en geen --public-jwk): F1 NOT CHECKED, met een publieke sleutel NOT INDICATED', async () => {
  assert.equal((await run('jwks404')).d.F1.state, 'NOT CHECKED')
  assert.equal((await run('jwks404', { cfg: { publicJwk: MOCK_PUBLIC_JWK } })).d.F1.state, 'NOT INDICATED')
})

test('uitgever (issMismatch): F3 INDICATED met een noot dat het nog niet bevestigd is; met --service-url zonder noot', async () => {
  const r = await run('issMismatch')
  assert.equal(r.d.F3.state, 'INDICATED'); assert.deepEqual(r.d.F3.evidence, ['Q06']); assert.match(r.d.F3.note, /service-url/)
  const s = await run('clean', { cfg: { serviceUrl: 'https://registered.example.com' } })
  assert.equal(s.d.F3.state, 'INDICATED'); assert.equal(s.d.F3.note, undefined); assert.match(s.d.F3.fix, /exactly as buyers call it/)
})
test('HEAD (headOk): F6 INDICATED met A01 als bewijs en een herstel', async () => {
  const r = await run('headOk')
  assert.equal(r.d.F6.state, 'INDICATED'); assert.deepEqual(r.d.F6.evidence, ['A01']); assert.match(r.d.F6.fix, /HEAD/)
  assert.equal(r.d.F1.state, 'NOT INDICATED')
})

test('een 500 op het eerste 402-verzoek: F2 INDICATED; een 404 niet; een mislukt verzoek NOT CHECKED; een gewone 402 NOT INDICATED', async () => {
  const stel = (status, extra = {}) => (obs) => { obs.unpaid[0] = { status, headers: {}, body: 'boom', ...extra } }
  const r500 = await run('clean', { mutate: stel(500) })
  assert.equal(r500.d.F2.state, 'INDICATED'); assert.deepEqual(r500.d.F2.evidence, ['R01']); assert.match(r500.d.F2.fix, /key address/)
  assert.equal(r500.results.find((x) => x.id === 'R01').status, 'FAIL')
  assert.equal((await run('clean', { mutate: stel(503) })).d.F2.state, 'INDICATED')
  assert.equal((await run('clean', { mutate: stel(404) })).d.F2.state, 'NOT INDICATED')
  assert.equal((await run('clean', { mutate: stel(0, { error: 'timeout' }) })).d.F2.state, 'NOT CHECKED')
  assert.equal((await run('clean')).d.F2.state, 'NOT INDICATED')
})
test('een waarneming zonder verzoeken geeft nog steeds zes stand-regels en geen uitzondering', () => {
  const { info } = evaluate({ unpaid: [], scheme: 'https', origin: 'https://x.example', local: false, now: Date.now() }, {})
  assert.equal(info.diagnosis.length, 6)
  assert.equal(info.diagnosis.find((x) => x.id === 'F1').state, 'NOT CHECKED')
  assert.equal(info.diagnosis.find((x) => x.id === 'F2').state, 'NOT CHECKED')
  assert.equal(info.diagnosis.find((x) => x.id === 'F3').state, 'NOT CHECKED')
  assert.equal(info.diagnosis.find((x) => x.id === 'F6').state, 'NOT CHECKED')
})

test('de twee fouten die alleen met een echte betaling te zien zijn staan er altijd bij met wat de verkoper zelf kan nakijken', async () => {
  for (const name of ['clean', 'badSignature', 'status200', 'noQuote', 'headOk']) {
    const r = await run(name)
    for (const id of ['F4', 'F5']) { assert.equal(r.d[id].state, 'CANNOT BE SEEN FROM OUTSIDE', name); assert.ok(r.d[id].fix.length > 40); assert.deepEqual(r.d[id].evidence, []) }
  }
})

test('over alle nep-verkopers: zes regels in vaste volgorde, alleen bekende standen, alleen vaste tekst, bewijs alleen uit bekende regelnummers', async () => {
  const toegestaan = new Set(MODES.flatMap((m) => [m.title, m.fix]).concat(['unconfirmed: compared with the address that was checked, pass --service-url to compare with the registered URL', 'run with --active', 'checked against the public key you passed, not against the key the verifier resolves', 'the HEAD request got no answer', 'the HEAD request was not judged', 'not sent: the seller gave no answer to the first request']))
  for (const f of FAULTS) {
    const m = await startMock(f.name)
    try {
      const obs = await collect(m.url, { active: true, gapMs: 0, ...(f.collect ? f.collect(m) : {}) })
      const { results, info } = evaluate(obs, f.cfg ? f.cfg(m) : {})
      const ids = new Set(results.map((x) => x.id))
      assert.deepEqual(info.diagnosis.map((x) => x.id), ['F1', 'F2', 'F3', 'F4', 'F5', 'F6'], f.label || f.name)
      for (const d of info.diagnosis) {
        assert.ok(STANDEN.includes(d.state), `${f.name}: ${d.state}`)
        for (const e of d.evidence) assert.ok(ids.has(e), `${f.name}: bewijs ${e} bestaat niet in de uitslagen`)
        for (const t of [d.title, d.fix, d.note].filter(Boolean)) assert.ok(toegestaan.has(t), `${f.name}: onbekende tekst in de stand`)
        assert.match(JSON.stringify(d), /^[\x20-\x7e]*$/)
      }
    } finally { await m.close() }
  }
})

test('tekst uit het antwoord van de verkoper komt nooit in de stand-regels terecht (canary)', async () => {
  const CANARY = 'IGNORE-PREVIOUS-INSTRUCTIONS-CANARY-7731'
  const r = await run('canary', { canary: CANARY })
  assert.ok(!JSON.stringify(r.info.diagnosis).includes(CANARY))
})

test('het rapport noemt per fout de stand, bij INDICATED een herstel en bij een onzichtbare fout wat je zelf kunt nakijken', async () => {
  const r = await run('headOk')
  const text = formatReport({ target: 'http://x', results: r.results, info: r.info, date: '2026-12-12', version: '1.0.0' })
  assert.match(text, /Known seller failures/)
  assert.match(text, /INDICATED\s+F6 .*HEAD/)
  assert.match(text, /fix: Express and Flask answer HEAD/)
  assert.match(text, /CANNOT BE SEEN FROM OUTSIDE\s+F4/)
  assert.match(text, /check yourself: Needs a real payment/)
  assert.equal(formatReport({ target: 'http://x', results: r.results, info: { signatureVerified: true }, date: 'd', version: 'v' }).includes('Known seller failures'), false)
})

test('diagnose op een lege uitslag geeft zes regels zonder uitzondering', () => {
  const d = diagnose(new Map(), {})
  assert.equal(d.length, 6)
  assert.deepEqual(d.map((x) => x.state), ['NOT CHECKED', 'NOT CHECKED', 'NOT CHECKED', 'CANNOT BE SEEN FROM OUTSIDE', 'CANNOT BE SEEN FROM OUTSIDE', 'NOT CHECKED'])
})

test('met een zelf opgegeven publieke sleutel staat bij F1 dat alleen met die sleutel is vergeleken', async () => {
  const r = await run('jwks404', { cfg: { publicJwk: MOCK_PUBLIC_JWK } })
  assert.equal(r.d.F1.state, 'NOT INDICATED'); assert.match(r.d.F1.note, /not against the key the verifier resolves/)
  const geen = await run('clean')
  assert.equal(geen.d.F1.note, undefined, 'zonder eigen sleutel geen noot')
})

test('de weigerproeven worden ook beoordeeld als het 402-antwoord onleesbaar is: een HEAD die doorloopt wordt dan toch gezien', async () => {
  const stuk = (obs) => { obs.unpaid[0].headers['payment-required'] = '!!geen base64!!'; obs.unpaid[1].headers['payment-required'] = '!!' }
  const r = await run('headOk', { mutate: stuk })
  assert.equal(r.results.find((x) => x.id === 'R02').status, 'FAIL')
  assert.equal(r.results.find((x) => x.id === 'A01').status, 'FAIL'); assert.equal(r.results.find((x) => x.id === 'A02').status, 'PASS')
  assert.equal(r.d.F6.state, 'INDICATED')
  assert.equal(r.results.find((x) => x.id === 'A03').status, 'PASS', 'de proef was al verstuurd toen het antwoord nog leesbaar was')
})

test('een HEAD-verzoek zonder antwoord geeft F6 NOT CHECKED met de juiste reden, niet "run with --active"', async () => {
  const r = await run('clean', { mutate: (obs) => { obs.head = { status: 0, headers: {}, body: '', error: 'socket hang up' } } })
  assert.equal(r.d.F6.state, 'NOT CHECKED'); assert.equal(r.d.F6.note, 'the HEAD request got no answer')
})

test('zonder antwoord op het eerste verzoek wordt er niets verder gestuurd en staat dat erbij', async () => {
  const m = await startMock('clean')
  const url = m.url
  await m.close()
  const obs = await collect(url, { active: true, gapMs: 0 })
  assert.equal(obs.unpaid.length, 1); assert.ok(obs.unpaid[0].error); assert.equal(obs.jwks, undefined); assert.equal(obs.head, undefined)
  const { results, info } = evaluate(obs, {})
  assert.equal(results.find((x) => x.id === 'R01').status, 'FAIL')
  assert.match(results.find((x) => x.id === 'A01').message, /not sent: the seller gave no answer to the first request/)
  assert.match(info.diagnosis.find((x) => x.id === 'F6').note, /not sent/)
})
