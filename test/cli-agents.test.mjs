// Proeven voor wat mensen en AI-agents van de opdrachtregel verwachten: JSON op de standaarduitvoer, uitgangscodes, een veilige schrijfactie, bestanden zoals Windows ze opslaat, de hulptekst, en dat de pakketgegevens kloppen met de code.
// Gebruik: node --test test/cli-agents.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn, spawnSync } from 'node:child_process'
import { startMock, MOCK_PUBLIC_JWK } from '../lib/mockseller.mjs'
import { collect, VERSION } from '../lib/sellernet.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(new URL(import.meta.url))), '..')
const CLI = path.join(ROOT, 'tools', 'seller-check.mjs')
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
const cli = (args) => new Promise((resolve) => {
  const p = spawn(process.execPath, [CLI, ...args], { stdio: ['ignore', 'pipe', 'pipe'] })
  let out = '', err = ''
  p.stdout.on('data', (d) => { out += d }); p.stderr.on('data', (d) => { err += d })
  p.on('close', (code) => resolve({ code, out, err }))
})
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cli-agents-'))

test('--json - : alleen een JSON-document op de standaarduitvoer, met zes stand-regels en de uitgangscode 0 voor een goede verkoper', async () => {
  const m = await startMock('clean')
  try {
    const r = await cli(['--url', m.url, '--json', '-'])
    assert.equal(r.code, 0, r.err)
    const d = JSON.parse(r.out)
    assert.equal(d.version, VERSION); assert.equal(d.summary.FAIL, 0); assert.equal(d.info.diagnosis.length, 6); assert.equal(d.info.signatureVerified, true)
    assert.ok(!r.out.includes('Known seller failures'), 'geen tekstrapport tussen de JSON')
    assert.equal(r.err, '')
  } finally { await m.close() }
})
test('--json - bij een verkoper met een fout: uitgangscode 1 en de fout staat in de JSON', async () => {
  const m = await startMock('headOk')
  try {
    const r = await cli(['--url', m.url, '--active', '--json', '-'])
    assert.equal(r.code, 1)
    const d = JSON.parse(r.out)
    assert.equal(d.summary.FAIL, 1); assert.equal(d.info.diagnosis.find((x) => x.id === 'F6').state, 'INDICATED')
  } finally { await m.close() }
})

test('--json bestand: het tekstrapport komt op het scherm; een eerder resultaat van dit gereedschap wordt vervangen en er blijft geen tijdelijk bestand achter', async () => {
  const dir = tmp()
  const m = await startMock('clean')
  try {
    const f = path.join(dir, 'uit.json')
    assert.equal((await cli(['--url', m.url, '--json', f])).code, 0)
    const r = await cli(['--url', m.url, '--json', f])
    assert.equal(r.code, 0); assert.match(r.out, /Known seller failures/)
    assert.equal(JSON.parse(fs.readFileSync(f, 'utf8')).summary.FAIL, 0)
    assert.deepEqual(fs.readdirSync(dir), ['uit.json'])
  } finally { await m.close(); fs.rmSync(dir, { recursive: true, force: true }) }
})
test('--json: een leeg bestand (zoals mktemp het maakt) en een eerder resultaat dat klein is gemaakt of een BOM heeft worden vervangen', async () => {
  const dir = tmp()
  const m = await startMock('clean')
  try {
    for (const [naam, inhoud] of [['leeg.json', ''], ['klein.json', '{"tool":"agentic-commerce-check seller self-check","version":"0.9"}'], ['bom.json', '\uFEFF{\r\n "tool": "agentic-commerce-check seller self-check", "x": 1}']]) {
      const f = path.join(dir, naam)
      fs.writeFileSync(f, inhoud)
      const r = await cli(['--url', m.url, '--json', f])
      assert.equal(r.code, 0, naam + ' ' + r.err)
      assert.equal(JSON.parse(fs.readFileSync(f, 'utf8')).summary.FAIL, 0, naam)
    }
    assert.deepEqual(fs.readdirSync(dir).sort(), ['bom.json', 'klein.json', 'leeg.json'])
  } finally { await m.close(); fs.rmSync(dir, { recursive: true, force: true }) }
})
test('--json overschrijft nooit een ander bestand en dat wordt gemeld VOOR er iets verstuurd wordt: een ander bestand, een map, een bestand dat er bijna op lijkt', async () => {
  const dir = tmp()
  const m = await startMock('clean')
  try {
    for (const [naam, inhoud] of [['notities.txt', 'mijn belangrijke notities'], ['ander.json', '{"tool": "iets anders"}'], ['script.sh', '#!/bin/sh\necho hallo'], ['bijna.json', '{"toolbox": "agentic-commerce-check seller self-check"}'], ['later.json', '\n\n   {"data": 1, "tool": "agentic-commerce-check seller self-check"}']]) {
      const f = path.join(dir, naam)
      fs.writeFileSync(f, inhoud)
      const r = await cli(['--url', m.url, '--json', f])
      assert.equal(r.code, 2, naam); assert.match(r.err, /not overwritten/, naam)
      assert.equal(fs.readFileSync(f, 'utf8'), inhoud, naam + ' mag niet veranderd zijn')
    }
    const r = await cli(['--url', m.url, '--json', dir])
    assert.equal(r.code, 2); assert.match(r.err, /not a file/)
    assert.equal(m.count(), 0, 'er is niets verstuurd')
    assert.deepEqual(fs.readdirSync(dir).sort(), ['ander.json', 'bijna.json', 'later.json', 'notities.txt', 'script.sh'])
  } finally { await m.close(); fs.rmSync(dir, { recursive: true, force: true }) }
})
test('--json naar een map die niet bestaat: een duidelijke melding, uitgangscode 2, en er is niets verstuurd', async () => {
  const m = await startMock('clean')
  try {
    const r = await cli(['--url', m.url, '--json', path.join(os.tmpdir(), 'bestaat-niet-' + process.pid, 'uit.json')])
    assert.equal(r.code, 2); assert.match(r.err, /does not exist/)
    assert.equal(m.count(), 0)
  } finally { await m.close() }
})
test('een intern adres wordt ook door de opdrachtregel niet bereikt zonder uitdrukkelijke vlag', async () => {
  const r = await cli(['--url', 'https://10.255.255.1/x', '--confirm-own-endpoint', '--json', '-'])
  assert.equal(r.code, 1)
  const d = JSON.parse(r.out)
  assert.match(d.results.find((x) => x.id === 'R01').message, /not allowed/)
})
test('onbekende opties en ontbrekende waarden stoppen met uitgangscode 2 zonder iets te versturen', async () => {
  const m = await startMock('clean')
  try {
    for (const args of [['--url', m.url, '--onzin'], ['--url'], ['--url', m.url, '--json'], ['--url', 'ftp://x'], ['--url', 'https://example.invalid/x']]) {
      const r = await cli(args)
      assert.equal(r.code, 2, args.join(' ')); assert.match(r.err, /STOP/)
    }
    assert.equal(m.count(), 0)
  } finally { await m.close() }
})

test('de hulptekst is alleen het commentaar bovenaan: geen losse ontwikkelaarsopmerkingen, wel het formaat van --from-file, de uitgangscodes en de tijdslimiet', async () => {
  for (const args of [['--help'], []]) {
    const h = await cli(args)
    assert.equal(h.code, 0)
    assert.match(h.out, /--allow-private-address/); assert.match(h.out, /--json -/); assert.match(h.out, /"unpaid":\[/); assert.match(h.out, /Exit code: 0 no FAIL, 1 at least one FAIL, 2 wrong use/)
    assert.match(h.out, /about 40 seconds/); assert.match(h.out, /plain http is only for localhost/)
    assert.doesNotMatch(h.out, /wordt|elke optie|voor er iets/i, 'geen Nederlandse ontwikkelaarsopmerking in de hulp')
    assert.match(h.out, /^[\x20-\x7e\n]*$/)
  }
})
test('--version geeft de versie en niets anders', async () => {
  const r = await cli(['--version'])
  assert.equal(r.code, 0); assert.equal(r.out.trim(), VERSION)
})

// bestanden zoals mensen ze opslaan
const utf16 = (tekst) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(tekst, 'utf16le')])
const utf8Bom = (tekst) => Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(tekst)])
test('--from-file en --public-jwk lezen bestanden met een BOM en bestanden die als UTF-16 zijn opgeslagen (PowerShell 5)', async () => {
  const dir = tmp()
  const m = await startMock('jwks404')
  try {
    const obs = await collect(m.url, { active: true, gapMs: 0 })
    const saved = JSON.stringify({ unpaid: obs.unpaid, jwks: obs.jwks, head: obs.head, garbage: obs.garbage, forged: obs.forged })
    const jwk = JSON.stringify(MOCK_PUBLIC_JWK)
    for (const [naam, maak] of [['utf8', (t) => Buffer.from(t)], ['bom', utf8Bom], ['utf16', utf16]]) {
      const sv = path.join(dir, `saved-${naam}.json`), jf = path.join(dir, `jwk-${naam}.json`)
      fs.writeFileSync(sv, maak(saved)); fs.writeFileSync(jf, maak(jwk))
      const r = await cli(['--url', m.url, '--from-file', sv, '--public-jwk', jf, '--json', '-'])
      assert.equal(r.code, 0, naam + ' ' + r.err)
      assert.equal(JSON.parse(r.out).info.signatureVerified, true, naam)
    }
  } finally { await m.close(); fs.rmSync(dir, { recursive: true, force: true }) }
})
test('--from-file: een leeg of ontbrekend onderdeel (null) is toegestaan en een verkeerd onderdeel geeft een duidelijke melding met uitgangscode 2, nooit een stapel fouten', async () => {
  const dir = tmp()
  const m = await startMock('clean')
  try {
    const obs = await collect(m.url, { active: true, gapMs: 0 })
    const basis = { unpaid: obs.unpaid, jwks: obs.jwks, head: obs.head, garbage: obs.garbage, forged: obs.forged }
    const draai = async (doc, extra = []) => { const f = path.join(dir, 'x.json'); fs.writeFileSync(f, typeof doc === 'string' ? doc : JSON.stringify(doc)); return cli(['--url', m.url, '--from-file', f, ...extra]) }
    const zonder = await draai({ ...basis, jwks: null, head: null, garbage: null, forged: null })
    assert.equal(zonder.code, 0, zonder.err); assert.match(zonder.out, /NOT verified/, 'zonder sleutelset staat er dat de handtekening niet gecontroleerd is')
    for (const [doc, re] of [
      [{ ...basis, jwks: 5 }, /"jwks" must look like/], [{ ...basis, jwks: [] }, /"jwks" must look like/], [{ ...basis, jwks: { explicit: 'ja', resp: obs.jwks.resp } }, /"jwks" must look like/], [{ ...basis, jwks: { explicit: false } }, /saved response/],
      [{ ...basis, head: 'x' }, /saved response/], [{ ...basis, unpaid: [] }, /needs/], [{ ...basis, unpaid: [obs.unpaid[0], obs.unpaid[0], obs.unpaid[0]] }, /needs/], [{ unpaid: [{ status: '402', headers: {}, body: '' }] }, /saved response/],
      [{ unpaid: [{ status: 402, headers: { a: 5 }, body: '' }] }, /headers must be strings/], [[], /needs/], ['geen json', /not readable JSON/], ['', /not readable JSON/],
    ]) { const r = await draai(doc); assert.equal(r.code, 2, JSON.stringify(doc).slice(0, 60)); assert.match(r.err, re, JSON.stringify(doc).slice(0, 60)); assert.doesNotMatch(r.err, /at .*\(file:/, 'geen stapel fouten') }
    const prive = await cli(['--url', m.url, '--from-file', path.join(dir, 'x.json'), '--public-jwk', (() => { const f = path.join(dir, 'p.json'); fs.writeFileSync(f, JSON.stringify({ kty: 'RSA', oth: [] })); return f })()])
    assert.equal(prive.code, 2); assert.match(prive.err, /private key fields/)
    assert.equal((await cli(['--url', m.url, '--from-file', path.join(dir, 'bestaat-niet.json')])).code, 2)
    assert.equal(m.count(), 6, 'alleen het verzamelen aan het begin (met de weigerproeven) heeft verkeer gemaakt, de rest las alleen bestanden')
  } finally { await m.close(); fs.rmSync(dir, { recursive: true, force: true }) }
})

test('de versie in de code is de versie in package.json', () => assert.equal(VERSION, pkg.version))
test('beide opdrachten bestaan, beginnen met een shebang en zijn uitvoerbaar als programma (bin)', () => {
  assert.deepEqual(Object.keys(pkg.bin).sort(), ['agentic-commerce-check', 'agentic-commerce-check-mcp'])
  for (const f of Object.values(pkg.bin)) { const p = path.join(ROOT, f); assert.ok(fs.existsSync(p), f); assert.equal(fs.readFileSync(p, 'utf8').split('\n')[0], '#!/usr/bin/env node', f) }
})
test('de lijst met bestanden in het pakket bevat alles wat de code inlaadt en geen sleutels, bewijsbestanden of proeven', () => {
  const lijst = new Set(pkg.files)
  for (const f of ['lib/sellercheck.mjs', 'lib/sellernet.mjs', 'lib/guardnet.mjs', 'lib/diagnose.mjs', 'lib/verify.mjs', 'lib/testkit.mjs', 'lib/mockseller.mjs', 'tools/seller-check.mjs', 'tools/mcp-server.mjs', 'skills', 'README.md', 'LICENSE']) assert.ok(lijst.has(f), f)
  for (const f of pkg.files) assert.ok(fs.existsSync(path.join(ROOT, f)), `${f} bestaat niet`)
  for (const f of pkg.files) assert.ok(!/(^|\/)(test|tests|evidence|tracker|aws-lokaal|vectors)(\/|$)|\.env|\.pem|\.key|\.json$/i.test(f), `${f} hoort niet in het pakket`)
  // elke relatieve import van de bestanden in het pakket wijst naar een bestand in het pakket
  for (const f of pkg.files.filter((x) => x.endsWith('.mjs'))) {
    for (const m of fs.readFileSync(path.join(ROOT, f), 'utf8').matchAll(/from '(\.[^']+)'/g)) {
      const doel = path.posix.normalize(path.posix.join(path.posix.dirname(f), m[1]))
      assert.ok(lijst.has(doel), `${f} laadt ${doel} in dat niet in het pakket zit`)
    }
  }
  assert.equal(pkg.private, true, 'private blijft aan tot de koning uitdrukkelijk publiceert')
})
test('de licentie in package.json komt overeen met het LICENSE-bestand', () => {
  assert.equal(pkg.license, 'MIT'); assert.match(fs.readFileSync(path.join(ROOT, 'LICENSE'), 'utf8'), /MIT License/)
})

test('de resultatenpoort werkt ook als de map een spatie en een niet-ASCII teken bevat (de pathname-truc brak daarop)', () => {
  const dir = path.join(tmp(), 'map met spatie é')
  try {
    fs.mkdirSync(dir)
    for (const d of ['lib', 'tools', 'evidence', 'vectors']) fs.cpSync(path.join(ROOT, d), path.join(dir, d), { recursive: true })
    fs.mkdirSync(path.join(dir, 'test')); fs.copyFileSync(path.join(ROOT, 'test', 'agent-mutatie.mjs'), path.join(dir, 'test', 'agent-mutatie.mjs'))
    fs.copyFileSync(path.join(ROOT, 'README.md'), path.join(dir, 'README.md'))
    const r = spawnSync(process.execPath, [path.join(dir, 'tools', 'claims.mjs')], { encoding: 'utf8' })
    assert.equal(r.status, 0, r.stdout + r.stderr); assert.match(r.stdout, /GROEN/)
  } finally { fs.rmSync(path.dirname(dir), { recursive: true, force: true }) }
})

test('de documentatie noemt altijd de vaste versie van het pakket: een npx-opdracht zonder die versie draait wat er op dat moment in main staat', () => {
  for (const f of ['README.md', 'skills/agentic-commerce-check/SKILL.md']) {
    const t = fs.readFileSync(path.join(ROOT, f), 'utf8')
    const alle = [...t.matchAll(/github:holistis\/agentic-commerce-check(#[^\s"`]*)?/g)]
    assert.ok(alle.length >= 3, `${f} noemt de opdrachten met npx`)
    for (const m of alle) assert.equal(m[1], '#v' + pkg.version, `${f}: ${m[0]}`)
  }
})
