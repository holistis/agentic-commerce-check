// Proeven voor het verzamelen (lib/sellernet.mjs): stoppen bij het eerste verzoek zonder antwoord, de tijdslimiet over de hele controle, en foutmeldingen die een gebruiker kan gebruiken.
// Gebruik: node --test test/collect.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import net from 'node:net'
import { collect, DEADLINE_MS } from '../lib/sellernet.mjs'
import { evaluate } from '../lib/sellercheck.mjs'

const server = (handler) => new Promise((resolve) => { const s = http.createServer(handler); s.listen(0, '127.0.0.1', () => resolve(s)) })
const close = (s) => new Promise((r) => { s.closeAllConnections?.(); s.close(r) })
const vrijePoort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)) }) })

test('geen antwoord op het eerste verzoek: er wordt niets verder gestuurd en de fout is in gewone woorden', async () => {
  const poort = await vrijePoort()
  const t0 = Date.now()
  const obs = await collect(`http://127.0.0.1:${poort}/weather`, { active: true, gapMs: 1000 })
  assert.ok(Date.now() - t0 < 1500, 'geen pauzes en geen vervolgverzoeken na een mislukt eerste verzoek')
  assert.equal(obs.unpaid.length, 1); assert.equal(obs.jwks, undefined); assert.equal(obs.head, undefined); assert.equal(obs.garbage, undefined); assert.equal(obs.forged, undefined)
  assert.equal(obs.unpaid[0].error, 'connection refused (nothing listens there)')
  const { results } = evaluate(obs, {})
  assert.match(results.find((r) => r.id === 'R01').message, /got: connection refused/)
})

test('een verkoper die nooit antwoordt: een enkel verzoek duurt hoogstens zo lang als de time-out en daarna stopt alles', async () => {
  const s = await server(() => { /* nooit antwoorden */ })
  try {
    const t0 = Date.now()
    const obs = await collect(`http://127.0.0.1:${s.address().port}/weather`, { active: true, gapMs: 0, timeoutMs: 300 })
    assert.ok(Date.now() - t0 < 2500)
    assert.equal(obs.unpaid.length, 1); assert.equal(obs.unpaid[0].error, 'timeout')
  } finally { await close(s) }
})

test('de hele controle heeft een tijdslimiet: een verkoper die na het eerste verzoek stilvalt houdt de controle niet langer op dan de limiet, en wat niet meer past wordt niet verstuurd', async () => {
  let n = 0
  const s = await server((req, res) => { n++; if (n === 1) res.writeHead(402, { 'payment-required': Buffer.from('{}').toString('base64') }).end('{}') })
  try {
    const t0 = Date.now()
    const obs = await collect(`http://127.0.0.1:${s.address().port}/weather`, { active: true, gapMs: 0, deadlineMs: 2500, timeoutMs: 10000 })
    const duur = Date.now() - t0
    assert.ok(duur < 4000, `de controle duurde ${duur} ms bij een limiet van 2500`)
    assert.equal(obs.unpaid[1].error, 'timeout', 'het tweede verzoek kreeg hoogstens de resterende tijd')
    for (const r of [obs.jwks.resp, obs.head, obs.garbage]) { assert.equal(r.error, 'time limit of the check reached'); assert.equal(r.status, 0) }
    assert.equal(n, 2, 'na de limiet is er niets meer verstuurd')
  } finally { await close(s) }
})

test('de standaardlimiet blijft onder de 60 seconden die veel MCP-clients toestaan', () => {
  assert.ok(DEADLINE_MS <= 45_000 && DEADLINE_MS >= 20_000, String(DEADLINE_MS))
})

test('https naar een server die alleen http spreekt geeft een melding die zegt wat er aan de hand is, niet een stuk van een OpenSSL-fout', async () => {
  const s = await server((req, res) => res.writeHead(200).end('x'))
  try {
    const obs = await collect(`https://127.0.0.1:${s.address().port}/weather`, { gapMs: 0, timeoutMs: 3000 })
    assert.equal(obs.unpaid[0].error, 'the server does not speak TLS (is it plain http?)')
  } finally { await close(s) }
})

test('een naam die niet bestaat geeft "host name not found" en een adres dat niet bereikbaar is een leesbare fout', async () => {
  const obs = await collect('https://bestaat-niet.invalid/weather', { gapMs: 0, timeoutMs: 5000 })
  assert.ok(['host name not found', 'host name lookup failed'].includes(obs.unpaid[0].error), obs.unpaid[0].error)
})

test('een te groot antwoord op het eerste verzoek stopt de controle met een duidelijke fout', async () => {
  const s = await server((req, res) => { res.writeHead(200); res.end('x'.repeat(300 * 1024)) })
  try {
    const obs = await collect(`http://127.0.0.1:${s.address().port}/weather`, { gapMs: 0 })
    assert.match(obs.unpaid[0].error, /larger than 262144 bytes/); assert.equal(obs.unpaid.length, 1)
  } finally { await close(s) }
})
