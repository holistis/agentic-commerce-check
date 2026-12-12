// Proeven voor tools/drift.mjs: de stap die zonder code van derden een melding maakt uit twee kleine bestanden. Vijandige inhoud moet worden geweigerd.
// Gebruik: node --test test/drift.test.mjs
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const TOOL = fileURLToPath(new URL('../tools/drift.mjs', import.meta.url))
const GOED = { '@aws/fiat-extension-for-x402': '1.0.3', '@x402/core': '2.34.0', '@x402/express': '2.34.0', express: '5.3.0' }
function draai({ exit = '0\n', versions = GOED, raw, laatWeg = [] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drift-'))
  try {
    if (!laatWeg.includes('exit')) fs.writeFileSync(path.join(dir, 'exit.txt'), exit)
    if (!laatWeg.includes('versions')) fs.writeFileSync(path.join(dir, 'versions.json'), raw ?? JSON.stringify(versions))
    const out = path.join(dir, 'github-output.txt')
    const r = spawnSync(process.execPath, [TOOL, dir], { encoding: 'utf8', env: { ...process.env, GITHUB_OUTPUT: out } })
    return { code: r.status, err: r.stderr, out: r.stdout, body: fs.existsSync(path.join(dir, 'body.md')) ? fs.readFileSync(path.join(dir, 'body.md'), 'utf8') : null, gh: fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : '' }
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
}

test('een geslaagde meting geeft status pass en een vaste tekst met de vier versies', () => {
  const r = draai()
  assert.equal(r.code, 0); assert.equal(r.gh, 'status=pass\n')
  assert.match(r.body, /passed again/); assert.match(r.body, /`@aws\/fiat-extension-for-x402` 1\.0\.3, `@x402\/core` 2\.34\.0, `@x402\/express` 2\.34\.0, `express` 5\.3\.0/)
})
test('een mislukte meting geeft status fail en een tekst die zegt wat te doen', () => {
  const r = draai({ exit: '1' })
  assert.equal(r.code, 0); assert.equal(r.gh, 'status=fail\n')
  assert.match(r.body, /no longer passes/); assert.match(r.body, /reference-seller\.mjs --no-evidence/)
})
test('een voorlopige versie (rc) wordt geaccepteerd', () => assert.equal(draai({ versions: { ...GOED, express: '6.0.0-rc.1' } }).code, 0))

for (const [naam, opt] of [
  ['een ontbrekend exit-bestand', { laatWeg: ['exit'] }], ['een ontbrekend versiebestand', { laatWeg: ['versions'] }],
  ['een exitcode die niet 0 of 1 is', { exit: '2' }], ['een exitcode met tekst', { exit: '0; rm -rf /' }], ['een lege exitcode', { exit: '' }],
  ['versiebestand dat geen JSON is', { raw: 'geen json' }], ['versiebestand dat een lijst is', { raw: '[]' }], ['versiebestand dat null is', { raw: 'null' }],
  ['een extra pakket in het versiebestand', { versions: { ...GOED, extra: '1.0.0' } }], ['een ontbrekend pakket', { versions: { express: '5.3.0' } }],
  ['een versie met een regeleinde en een opdracht', { versions: { ...GOED, express: '5.3.0\n$(curl evil)' } }],
  ['een versie met markdown of een link', { versions: { ...GOED, express: '5.3.0 [klik](https://evil.example)' } }],
  ['een versie die een getal is', { versions: { ...GOED, express: 5 } }], ['een versie met een voorloop-v', { versions: { ...GOED, express: 'v5.3.0' } }],
  ['een versie van 5000 tekens', { versions: { ...GOED, express: '1.0.0-' + 'a'.repeat(5000) } }], ['een te groot versiebestand', { raw: ' '.repeat(5000) + JSON.stringify(GOED) }],
]) {
  test(`weigert ${naam}`, () => {
    const r = draai(opt)
    assert.equal(r.code, 2, r.err); assert.match(r.err, /STOP/); assert.equal(r.body, null); assert.equal(r.gh, '')
  })
}
test('zonder map stopt hij met uitleg', () => {
  const r = spawnSync(process.execPath, [TOOL], { encoding: 'utf8' })
  assert.equal(r.status, 2); assert.match(r.stderr, /usage/)
})
