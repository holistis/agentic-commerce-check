// Proeven voor tools/tracker.mjs, inclusief geplante fouten: de tracker moet slechte invoer weigeren en mag zonder verandering geen nieuwe rij maken.
// Gebruik: node --test test/tracker.test.mjs
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const ROOT = path.resolve(path.dirname(fileURLToPath(new URL(import.meta.url))), '..')
const goed = (extra = {}) => ({ sdk: '@aws/fiat-extension-for-x402', version: '1.0.3', total: 27, agree: 26, differs: ['D09 proof: iat is a string of digits'], ...extra })
const py = (extra = {}) => ({ sdk: 'fiat-extension-for-x402', version: '1.0.2', total: 27, agree: 26, differs: ['D09 proof: iat is a string of digits'], ...extra })

function omgeving(ts, pyj) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tracker-proef-'))
  fs.mkdirSync(path.join(root, 'tracker'), { recursive: true })
  if (ts) fs.writeFileSync(path.join(root, 'tracker', 'ts.json'), typeof ts === 'string' ? ts : JSON.stringify(ts))
  if (pyj) fs.writeFileSync(path.join(root, 'tracker', 'py.json'), typeof pyj === 'string' ? pyj : JSON.stringify(pyj))
  return root
}
const draai = (root) => spawnSync(process.execPath, [path.join(ROOT, 'tools', 'tracker.mjs'), path.join(root, 'tracker')], { env: { ...process.env, TRACKER_ROOT: root }, encoding: 'utf8' })
const hist = (root) => JSON.parse(fs.readFileSync(path.join(root, 'tracker', 'history.json'), 'utf8'))

test('geldige metingen geven een rij en een TRACKER.md', () => {
  const root = omgeving(goed(), py())
  const r = draai(root)
  assert.equal(r.status, 0)
  assert.equal(hist(root).length, 1)
  const md = fs.readFileSync(path.join(root, 'TRACKER.md'), 'utf8')
  assert.match(md, /1\.0\.3: 26 of 27/)
  assert.match(md, /1\.0\.2: 26 of 27/)
  assert.match(md, /- TypeScript 1\.0\.3: D09/)
  assert.match(md, /- Python 1\.0\.2: D09/)
})

test('dezelfde metingen nog een keer geven geen nieuwe rij', () => {
  const root = omgeving(goed(), py())
  draai(root)
  const r = draai(root)
  assert.equal(r.status, 0)
  assert.equal(hist(root).length, 1)
})

test('een nieuwe versie of uitkomst geeft wel een nieuwe rij', () => {
  const root = omgeving(goed(), py())
  draai(root)
  fs.writeFileSync(path.join(root, 'tracker', 'ts.json'), JSON.stringify(goed({ version: '1.0.4', agree: 27, differs: [] })))
  assert.equal(draai(root).status, 0)
  assert.equal(hist(root).length, 2)
  assert.match(fs.readFileSync(path.join(root, 'TRACKER.md'), 'utf8'), /1\.0\.4: 27 of 27/)
})

for (const [naam, ts] of [
  ['agree groter dan total', goed({ agree: 30 })],
  ['differs past niet bij agree', goed({ differs: [] })],
  ['sdk-naam met een opdrachtteken', goed({ sdk: 'x; rm -rf /' })],
  ['versie met spaties en haakjes', goed({ version: '1.0 (evil)' })],
  ['een verschil dat geen tekst is', goed({ differs: [{ a: 1 }] })],
  ['een verschil van 5000 tekens', goed({ differs: ['x'.repeat(5000)] })],
  ['een versie met een regeleinde', goed({ version: '1.0.3\n## injected' })],
  ['geen JSON-object maar een lijst', '[1,2,3]'],
]) {
  test(`gepland: ${naam} wordt geweigerd en schrijft niets`, () => {
    const root = omgeving(ts, null)
    const r = draai(root)
    assert.equal(r.status, 2)
    assert.equal(fs.existsSync(path.join(root, 'TRACKER.md')), false)
    assert.equal(fs.existsSync(path.join(root, 'tracker', 'history.json')), false)
  })
}

test('gepland: geen metingen is een fout', () => {
  const root = omgeving(null, null)
  assert.equal(draai(root).status, 2)
})
