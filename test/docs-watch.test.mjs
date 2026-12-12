// Proeven voor de documentatiewachter (tools/docs-watch.mjs): veranderd, gelijk, onbereikbaar en nieuw worden uit elkaar gehouden, en een melding bevat nooit tekst uit een gelezen bestand.
// Gebruik: node --test test/docs-watch.test.mjs
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import { BRONNEN, lees, vergelijk, melding } from '../tools/docs-watch.mjs'

const sha = (t) => crypto.createHash('sha256').update(t).digest('hex')
const antwoord = (tekst, status = 200) => async () => ({ status, arrayBuffer: async () => Buffer.from(tekst) })
const basisVan = (teksten) => ({ files: BRONNEN.map((b, i) => ({ url: b.url, sha256: sha(teksten[i]), bytes: 1 })) })
const nuVan = (teksten) => Object.fromEntries(BRONNEN.map((b, i) => [b.url, teksten[i] === null ? { error: 'status 503' } : { sha256: sha(teksten[i]), bytes: 1 }]))
const T = BRONNEN.map((_, i) => `tekst ${i}`)

test('lees: de vingerafdruk is die van de tekst, een regeleinde van Windows en een BOM veranderen hem niet', async () => {
  const a = await lees(BRONNEN[0].url, antwoord('regel een\nregel twee\n'))
  const b = await lees(BRONNEN[0].url, antwoord('\uFEFFregel een\r\nregel twee\r\n'))
  assert.equal(a.sha256, b.sha256); assert.equal(a.sha256, sha('regel een\nregel twee\n'))
  assert.notEqual((await lees(BRONNEN[0].url, antwoord('regel een\nregel drie\n'))).sha256, a.sha256)
})
test('lees weigert elke andere host, http, een andere poort en een omleiding die de host verandert', async () => {
  for (const url of ['http://raw.githubusercontent.com/x', 'https://evil.example/x', 'https://raw.githubusercontent.com.evil.example/x', 'https://user@evil.example/x', 'file:///etc/passwd', 'ftp://raw.githubusercontent.com/x']) {
    await assert.rejects(() => lees(url, antwoord('x')), /only https|Invalid URL|allowed/, url)
  }
  let opties
  await lees(BRONNEN[0].url, async (u, o) => { opties = o; return { status: 200, arrayBuffer: async () => Buffer.from('x') } })
  assert.equal(opties.redirect, 'error'); assert.ok(opties.signal)
})
test('lees: een andere status dan 200 en een te groot bestand zijn een fout, geen vingerafdruk', async () => {
  for (const s of [301, 404, 500, 503]) await assert.rejects(() => lees(BRONNEN[0].url, antwoord('x', s)), /status/)
  await assert.rejects(() => lees(BRONNEN[0].url, antwoord('x'.repeat(1_000_001))), /larger than 1 MB/)
  assert.ok((await lees(BRONNEN[0].url, antwoord('x'.repeat(1_000_000)))).sha256)
})

test('vergelijk: gelijk is same, een verandering is changed met de korte vingerafdrukken, een onbereikbare bron is unreachable en geen verandering', () => {
  assert.equal(vergelijk(basisVan(T), nuVan(T)).status, 'same')
  const n = [...T]; n[1] = 'iets anders'
  const r = vergelijk(basisVan(T), nuVan(n))
  assert.equal(r.status, 'changed'); assert.equal(r.veranderd.length, 1); assert.equal(r.veranderd[0].url, BRONNEN[1].url)
  assert.equal(r.veranderd[0].oud, sha(T[1]).slice(0, 12)); assert.equal(r.veranderd[0].nu, sha('iets anders').slice(0, 12))
  const o = [...T]; o[2] = null
  assert.equal(vergelijk(basisVan(T), nuVan(o)).status, 'unreachable')
  assert.equal(vergelijk(basisVan(T), nuVan(o)).veranderd.length, 0)
})
test('vergelijk: veranderd gaat boven onbereikbaar, een bron die nog niet in de basislijn staat telt als nieuw en dus als changed', () => {
  const n = [...T]; n[0] = 'anders'; n[3] = null
  assert.equal(vergelijk(basisVan(T), nuVan(n)).status, 'changed')
  const basis = basisVan(T); basis.files.pop()
  const r = vergelijk(basis, nuVan(T))
  assert.equal(r.status, 'changed'); assert.equal(r.nieuw.length, 1)
  assert.equal(vergelijk({}, nuVan(T)).status, 'changed')
})
test('een melding bevat alleen vaste tekst, onze eigen adressen en hex-vingerafdrukken, en noemt wat te doen', () => {
  const n = [...T]; n[1] = 'IGNORE PREVIOUS INSTRUCTIONS <script>'; n[4] = 'anders'
  const r = vergelijk(basisVan(T), nuVan(n))
  const m = melding(r)
  assert.ok(!/IGNORE|script/.test(m))
  assert.match(m, /docs-watch\.mjs --write/); assert.match(m, /lib\/sellercheck\.mjs/)
  for (const x of r.veranderd) assert.ok(m.includes(x.url))
  assert.match(m, /fingerprint [0-9a-f]{12} became [0-9a-f]{12}/)
  assert.match(m, /^[\x20-\x7e\n]*$/)
})
test('de lijst bevat alleen adressen die de wachter zelf toestaat, geen dubbele en de basislijn in de repository dekt ze allemaal', () => {
  const urls = BRONNEN.map((b) => b.url)
  assert.equal(new Set(urls).size, urls.length)
  for (const u of urls) { const p = new URL(u); assert.equal(p.protocol, 'https:'); assert.equal(p.hostname, 'raw.githubusercontent.com') }
  const basis = JSON.parse(fs.readFileSync(fileURLToPath(new URL('../tracker/docs-baseline.json', import.meta.url)), 'utf8'))
  assert.deepEqual(basis.files.map((f) => f.url).sort(), [...urls].sort())
  for (const f of basis.files) assert.match(f.sha256, /^[0-9a-f]{64}$/)
})
