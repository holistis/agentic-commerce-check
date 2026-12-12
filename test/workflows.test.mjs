// Vaste regels voor de werkstromen (.github/workflows): acties vastgezet op een commit, geen gevaarlijke triggers, geen invoer van buiten in een opdrachtregel, geen schrijfrechten naast code van derden.
// De controle wordt zelf getest met opzettelijk foute voorbeelden (test de tester). Gebruik: node --test test/workflows.test.mjs
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const DIR = path.resolve(path.dirname(fileURLToPath(new URL(import.meta.url))), '..', '.github', 'workflows')

export function controleer(tekst) {
  const fouten = []
  const regels = tekst.split('\n')
  if (/^\s*pull_request_target\s*:/m.test(tekst)) fouten.push('pull_request_target is not allowed')
  if (!/^permissions:\s*\n\s+contents:\s*read\s*$/m.test(tekst)) fouten.push('the top level permissions must be contents: read')
  for (const [i, r] of regels.entries()) {
    const m = r.match(/uses:\s*([^\s#]+)/)
    if (m && !m[1].startsWith('./') && !/@[0-9a-f]{40}$/.test(m[1])) fouten.push(`line ${i + 1}: ${m[1]} is not pinned to a commit`)
  }
  // geen ${{ }} in een opdrachtregel: invoer van buiten hoort via env
  let inRun = false, runIndent = 0
  for (const [i, r] of regels.entries()) {
    const ind = r.match(/^\s*/)[0].length
    const run = r.match(/^(\s*)(?:- )?run:\s*(.*)$/)
    if (run) { inRun = run[2] === '|' || run[2] === '>' || run[2] === '|-'; runIndent = run[1].length; if (!inRun && r.includes('${{')) fouten.push(`line ${i + 1}: an expression inside a run line`); continue }
    if (inRun) { if (r.trim() && ind <= runIndent) inRun = false; else if (r.includes('${{')) fouten.push(`line ${i + 1}: an expression inside a run block (use env)`) }
  }
  // per taak: code van derden (npm install of pip install) en schrijfrechten gaan nooit samen
  const delen = tekst.split(/^ {2}[A-Za-z0-9_-]+:\s*$/m)
  for (const d of delen.slice(1)) {
    const draaitDerden = /npm install|pip install/.test(d)
    if (draaitDerden && /(contents|issues|pull-requests|actions|packages):\s*write/.test(d)) fouten.push('a job that installs third party packages has write permission')
  }
  // elke checkout laat geen sleutel achter, behalve in een taak die zelf moet pushen
  for (const d of tekst.split(/^ {2}[A-Za-z0-9_-]+:\s*$/m).slice(1)) {
    if (/actions\/checkout@/.test(d) && !/contents:\s*write/.test(d) && !/persist-credentials:\s*false/.test(d)) fouten.push('a checkout keeps its credentials in a job that does not push')
  }
  return fouten
}

for (const f of fs.readdirSync(DIR).filter((x) => x.endsWith('.yml'))) {
  test(`werkstroom ${f} houdt zich aan de vaste regels`, () => assert.deepEqual(controleer(fs.readFileSync(path.join(DIR, f), 'utf8')), []))
}

const GOED = 'name: x\non:\n  push:\npermissions:\n  contents: read\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4\n        with:\n          persist-credentials: false\n      - run: echo hallo\n'
test('de controle zelf: een goed voorbeeld geeft niets, elke opzettelijke fout wordt gevonden', () => {
  assert.deepEqual(controleer(GOED), [])
  const fout = (tekst, re) => assert.match(controleer(tekst).join('|'), re)
  fout(GOED.replace('@11d5960a326750d5838078e36cf38b85af677262 # v4', '@v4'), /not pinned/)
  fout(GOED.replace('@11d5960a326750d5838078e36cf38b85af677262', '@11d5960a326750d5838078e36cf38b85af67726'), /not pinned/)
  fout(GOED.replace('on:\n  push:', 'on:\n  pull_request_target:'), /pull_request_target/)
  fout(GOED.replace('contents: read', 'contents: write'), /top level permissions/)
  fout(GOED.replace('permissions:\n  contents: read\n', ''), /top level permissions/)
  fout(GOED.replace('      - run: echo hallo', '      - run: echo ${{ github.event.issue.title }}'), /expression inside a run line/)
  fout(GOED.replace('      - run: echo hallo', '      - run: |\n          echo ${{ github.head_ref }}'), /expression inside a run block/)
  fout(GOED.replace('        with:\n          persist-credentials: false\n', ''), /keeps its credentials/)
  fout(GOED.replace('      - run: echo hallo', '      - run: npm install iets').replace('runs-on: ubuntu-latest', 'runs-on: ubuntu-latest\n    permissions:\n      issues: write'), /third party packages has write permission/)
})
test('de controle laat toe wat hoort: een uitdrukking in with of env, een taak die zelf pusht en een lokale actie', () => {
  assert.deepEqual(controleer(GOED.replace('persist-credentials: false', 'persist-credentials: false\n          x: ${{ matrix.node }}')), [])
  assert.deepEqual(controleer(GOED.replace('    runs-on: ubuntu-latest\n', '    runs-on: ubuntu-latest\n    permissions:\n      contents: write\n').replace('        with:\n          persist-credentials: false\n', '')), [])
  assert.deepEqual(controleer(GOED + '      - uses: ./lokaal\n'), [])
})


test('de publicatiewerkstroom is alleen met de hand te starten, vraagt om bevestiging, publiceert pas na de proeven en de controle van de versie, en gebruikt herkomstbewijs', () => {
  const t = fs.readFileSync(path.join(DIR, 'npm-publish.yml'), 'utf8')
  const triggers = t.split('\njobs:')[0]
  assert.match(triggers, /workflow_dispatch:/); assert.doesNotMatch(triggers, /\n  (push|pull_request|schedule|release|workflow_run):/)
  assert.match(t, /Type publish to confirm/); assert.ok(t.includes('"$CONFIRM" != "publish"'))
  assert.match(t, /npm publish --provenance --access public/); assert.match(t, /id-token: write/)
  const volgorde = ['Refuse unless the dispatch', 'The package must be ready', 'The suite and the claims gate', 'The packed package must install cleanly', 'Read the version, and refuse', 'Publish (with the one-time token', 'Check from outside']
  let vorige = -1
  for (const stap of volgorde) { const i = t.indexOf(stap); assert.ok(i > vorige, stap + ' staat niet op zijn plaats'); vorige = i }
  assert.ok(!/registry-url/.test(t.replace(/#[^\n]*/g, '')), 'geen registry-url: die zet een leeg token neer en breekt de route zonder token')
})
