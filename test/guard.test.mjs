// Proeven voor de beveiligde aanvraagfunctie (lib/guardnet.mjs): geen intern adres, ook niet via een naam die er later naar wijst, geen omleiding, grootte- en tijdslimiet.
// Gebruik: node --test test/guard.test.mjs
import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import dns from 'node:dns'
import { classify, isPrivateAddress, isOrganisationAddress, requestGuarded } from '../lib/guardnet.mjs'

const TABEL = [
  // publiek
  ['8.8.8.8', 'public'], ['93.184.216.34', 'public'], ['172.32.0.1', 'public'], ['172.15.0.1', 'public'], ['100.63.255.255', 'public'], ['100.128.0.1', 'public'],
  ['2606:4700:4700::1111', 'public'], ['::ffff:8.8.8.8', 'public'], ['64:ff9b::808:808', 'public'], ['2002:808:808::1', 'public'],
  // loopback
  ['127.0.0.1', 'loopback'], ['127.5.5.5', 'loopback'], ['::1', 'loopback'],
  // privaat, gedeeld, gereserveerd
  ['10.0.0.1', 'private'], ['10.255.255.255', 'private'], ['172.16.5.5', 'private'], ['172.31.255.255', 'private'], ['192.168.1.1', 'private'], ['169.254.169.254', 'private'],
  ['100.64.0.1', 'private'], ['100.127.255.255', 'private'], ['0.0.0.0', 'private'], ['0.1.2.3', 'private'], ['224.0.0.1', 'private'], ['240.0.0.1', 'private'], ['255.255.255.255', 'private'],
  ['198.18.0.1', 'private'], ['198.19.255.255', 'private'], ['192.0.0.1', 'private'], ['192.0.2.1', 'private'], ['198.51.100.7', 'private'], ['203.0.113.9', 'private'],
  ['::', 'private'], ['fe80::1', 'private'], ['fc00::1', 'private'], ['fd12:3456::1', 'private'], ['ff02::1', 'private'], ['2001:db8::1', 'private'], ['2001::1', 'private'],
  ['::ffff:10.0.0.1', 'private'], ['::ffff:127.0.0.1', 'private'], ['::ffff:169.254.169.254', 'private'], ['64:ff9b::a00:1', 'private'], ['2002:a00:1::1', 'private'], ['::10.0.0.1', 'private'],
  ['fe80::1%eth0', 'private'],
  // door de nakijker gevonden: andere schrijfwijzen en gereserveerde reeksen
  ['::ffff:0:a9fe:a9fe', 'private'], ['::ffff:0:10.0.0.1', 'private'], ['::ffff:0:808:808', 'public'], ['fec0::1', 'private'], ['feff::1', 'private'], ['64:ff9b:1::7f00:1', 'private'], ['64:ff9b:1::808:808', 'private'],
  ['100::1', 'private'], ['5f00::1', 'private'], ['3fff::1', 'private'], ['3fff:fff::1', 'private'], ['3fff:1000::1', 'public'], ['2001:1ff::1', 'private'], ['2001:200::1', 'public'], ['2001:0:4136:e378:8000:63bf:3fff:fdd2', 'private'],
  // geen geldig adres: nooit toestaan
  ['abc', 'private'], ['', 'private'], ['999.1.1.1', 'private'], ['1.2.3', 'private'],
]
for (const [ip, want] of TABEL) test(`adres ${JSON.stringify(ip)} is ${want}`, () => assert.equal(classify(ip), want))
test('isPrivateAddress is waar voor alles wat niet publiek is, ook loopback', () => {
  assert.equal(isPrivateAddress('127.0.0.1'), true)
  assert.equal(isPrivateAddress('8.8.8.8'), false)
})

const server = (handler) => new Promise((resolve) => { const s = http.createServer(handler); s.listen(0, '127.0.0.1', () => resolve(s)) })
const close = (s) => new Promise((r) => { s.closeAllConnections?.(); s.close(r) })
const base = (s) => `http://127.0.0.1:${s.address().port}`

test('een adres dat de gebruiker als localhost opgaf wordt bereikt', async () => {
  const s = await server((req, res) => res.writeHead(402, { 'x-test': 'a' }).end('hallo'))
  try {
    const a = await requestGuarded(base(s) + '/p')
    assert.equal(a.status, 402); assert.equal(a.body, 'hallo'); assert.equal(a.headers['x-test'], 'a')
    const b = await requestGuarded(`http://localhost:${s.address().port}/p`)
    // localhost kan ook naar ::1 wijzen waar de proefserver niet luistert; beide uitkomsten zijn geen blokkade
    assert.ok(b.status === 402 || !/not allowed/.test(b.error), String(b.error))
  } finally { await close(s) }
})

for (const url of ['http://10.0.0.1:81/x', 'https://192.168.1.1/x', 'http://169.254.169.254/latest/meta-data/', 'http://[::1]:9/x'.replace('[::1]', '[fd00::1]'), 'http://[::ffff:10.0.0.1]/x', 'http://2130706433.evil.invalid/x'.replace('2130706433.evil.invalid', '10.1.2.3')]) {
  test(`een intern adres wordt geweigerd zonder verbinding: ${url}`, async () => {
    const r = await requestGuarded(url)
    assert.equal(r.status, 0); assert.match(r.error, /not allowed/)
  })
}
test('een adres in een andere schrijfwijze wordt herkend: decimaal en hexadecimaal intern is geweigerd, 127.0.0.1 in decimaal is gewoon localhost', async () => {
  // new URL() maakt van deze schrijfwijzen gewone adressen
  for (const u of ['http://167772161:9/x', 'http://0xa000001:9/x', 'http://0300.0250.0.1:9/x', 'http://169.254.169.254.:9/x'.replace('169.254.169.254.', '2852039166')]) {
    const r = await requestGuarded(u)
    assert.equal(r.status, 0, u); assert.match(r.error, /not allowed/, u)
  }
  const l = await requestGuarded('http://2130706433:9/x')
  assert.doesNotMatch(String(l.error), /not allowed/)
})

test('een naam die bij het verbinden naar een intern adres wijst wordt geweigerd (DNS-rebinding)', async () => {
  const s = await server((req, res) => res.writeHead(200).end('nooit zien'))
  const m = mock.method(dns, 'lookup', (host, opts, cb) => { if (typeof opts === 'function') cb = opts; cb(null, opts && opts.all ? [{ address: '127.0.0.1', family: 4 }] : '127.0.0.1', 4) })
  try {
    const r = await requestGuarded(`http://rebind.test:${s.address().port}/x`)
    assert.equal(r.status, 0); assert.match(r.error, /not allowed/)
    // ook met toestemming voor privaat blijft loopback via een gewone naam dicht
    const r2 = await requestGuarded(`http://rebind.test:${s.address().port}/x`, { allowPrivate: true })
    assert.equal(r2.status, 0); assert.match(r2.error, /not allowed/)
  } finally { m.mock.restore(); await close(s) }
})
test('een naam met een publiek en een intern adres wordt geweigerd', async () => {
  const m = mock.method(dns, 'lookup', (host, opts, cb) => { if (typeof opts === 'function') cb = opts; cb(null, [{ address: '8.8.8.8', family: 4 }, { address: '10.0.0.5', family: 4 }]) })
  try {
    const r = await requestGuarded('http://mixed.test/x')
    assert.equal(r.status, 0); assert.match(r.error, /not allowed/)
  } finally { m.mock.restore() }
})
test('een naam die naar een privaat adres wijst kan alleen met uitdrukkelijke toestemming; een naamopzoeking die faalt geeft een nette fout', async () => {
  const m = mock.method(dns, 'lookup', (host, opts, cb) => { if (typeof opts === 'function') cb = opts; cb(Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' })) })
  try {
    const r = await requestGuarded('http://nergens.test/x')
    assert.equal(r.status, 0); assert.ok(r.error)
  } finally { m.mock.restore() }
})

test('een omleiding wordt niet gevolgd', async () => {
  const s = await server((req, res) => res.writeHead(302, { location: 'http://10.0.0.1/x' }).end())
  try {
    const r = await requestGuarded(base(s) + '/p')
    assert.equal(r.status, 302); assert.equal(r.headers.location, 'http://10.0.0.1/x')
  } finally { await close(s) }
})
test('een te groot antwoord wordt afgebroken en gemeld', async () => {
  const s = await server((req, res) => { res.writeHead(200); res.write('x'.repeat(2000)); res.write('x'.repeat(2000)) })
  try {
    const r = await requestGuarded(base(s) + '/p', { maxBody: 1000 })
    assert.match(r.error, /larger than 1000 bytes/); assert.equal(r.body, '')
  } finally { await close(s) }
})
test('een verkoper die niet antwoordt geeft een time-out', async () => {
  const s = await server(() => { /* nooit antwoorden */ })
  try {
    const t0 = Date.now()
    const r = await requestGuarded(base(s) + '/p', { timeoutMs: 250 })
    assert.equal(r.error, 'timeout'); assert.ok(Date.now() - t0 < 3000)
  } finally { await close(s) }
})
test('een verkoper die na de kop stilvalt geeft een time-out', async () => {
  const s = await server((req, res) => { res.writeHead(200); res.write('begin') })
  try {
    const r = await requestGuarded(base(s) + '/p', { timeoutMs: 250 })
    assert.equal(r.error, 'timeout')
  } finally { await close(s) }
})
test('HEAD geeft geen inhoud en een ongeldig adres of schema wordt geweigerd', async () => {
  const s = await server((req, res) => res.writeHead(200, { 'x-m': req.method }).end('niet te zien'))
  try {
    const r = await requestGuarded(base(s) + '/p', { method: 'HEAD' })
    assert.equal(r.status, 200); assert.equal(r.body, ''); assert.equal(r.headers['x-m'], 'HEAD')
  } finally { await close(s) }
  assert.match((await requestGuarded('ftp://example.com/x')).error, /only http and https/)
  assert.match((await requestGuarded('geen adres')).error, /not valid/)
})
test('de user-agent en eigen kopteksten worden meegestuurd', async () => {
  let seen
  const s = await server((req, res) => { seen = req.headers; res.writeHead(200).end('{}') })
  try {
    await requestGuarded(base(s) + '/p', { headers: { 'payment-signature': 'abc' }, userAgent: 'test-agent/1' })
    assert.equal(seen['user-agent'], 'test-agent/1'); assert.equal(seen['payment-signature'], 'abc')
  } finally { await close(s) }
})

// De naamopzoeking in deze proeven antwoordt asynchroon (setImmediate) zoals een echte opzoeking; een synchroon antwoord laat een mislukte verbinding ontstaan voor de foutafhandeling klaar staat, en dat gebeurt alleen in de proef.
// --allow-private-address opent alleen de netwerken van een organisatie, nooit link-local (cloud-metadata), multicast of gereserveerde adressen
const ORG = [['10.0.0.1', true], ['10.255.255.255', true], ['172.16.0.1', true], ['172.31.255.255', true], ['172.32.0.1', false], ['172.15.255.255', false], ['192.168.0.1', true], ['192.169.0.1', false], ['100.64.0.1', true], ['100.127.255.255', true], ['100.128.0.1', false],
  ['fc00::1', true], ['fd12:3456::1', true], ['fe80::1', false], ['::ffff:10.0.0.1', true], ['::ffff:169.254.169.254', false], ['::ffff:192.168.1.1', true], ['169.254.169.254', false], ['169.254.0.1', false], ['224.0.0.1', false], ['240.0.0.1', false], ['0.0.0.0', false],
  ['192.0.2.1', false], ['198.18.0.1', false], ['ff02::1', false], ['::', false], ['2001:db8::1', false], ['8.8.8.8', false], ['127.0.0.1', false], ['::1', false], ['abc', false]]
for (const [ip, wil] of ORG) test(`netwerk van een organisatie? ${ip} is ${wil}`, () => assert.equal(isOrganisationAddress(ip), wil))

for (const [ip, naam] of [['10.0.0.7', 'RFC 1918'], ['192.168.1.9', 'RFC 1918'], ['100.64.1.1', 'gedeeld'], ['fd00::7', 'ULA']]) {
  test(`met toestemming voor privaat wordt ${ip} (${naam}) wel geprobeerd en niet geweigerd`, async () => {
    const m = mock.method(dns, 'lookup', (host, opts, cb) => { if (typeof opts === 'function') cb = opts; const fam = ip.includes(':') ? 6 : 4; setImmediate(() => cb(null, opts && opts.all ? [{ address: ip, family: fam }] : ip, fam)) })
    try {
      const zonder = await requestGuarded('http://staging.test:9/x', { timeoutMs: 400 })
      assert.match(zonder.error, /not allowed/, 'zonder toestemming geweigerd')
      const met = await requestGuarded('http://staging.test:9/x', { timeoutMs: 400, allowPrivate: true })
      assert.doesNotMatch(String(met.error), /not allowed/, 'met toestemming wordt er verbonden (en mislukt hier omdat er niets luistert): ' + met.error)
    } finally { m.mock.restore() }
  })
}
for (const ip of ['169.254.169.254', '169.254.1.1', 'fe80::1', '224.0.0.1', 'ff02::1', '0.0.0.0', '240.0.0.1', '192.0.2.1', '::ffff:169.254.169.254']) {
  test(`ook met toestemming voor privaat blijft ${ip} dicht (link-local, cloud-metadata, multicast, gereserveerd)`, async () => {
    const lit = ip.includes(':') ? `http://[${ip}]:9/x` : `http://${ip}:9/x`
    const a = await requestGuarded(lit, { allowPrivate: true, timeoutMs: 400 })
    assert.match(a.error, /not allowed/, 'adres als letterlijk IP')
    const m = mock.method(dns, 'lookup', (host, opts, cb) => { if (typeof opts === 'function') cb = opts; const fam = ip.includes(':') ? 6 : 4; setImmediate(() => cb(null, opts && opts.all ? [{ address: ip, family: fam }] : ip, fam)) })
    try { assert.match((await requestGuarded('http://naam.test:9/x', { allowPrivate: true, timeoutMs: 400 })).error, /not allowed/, 'adres via een naam') } finally { m.mock.restore() }
  })
}
