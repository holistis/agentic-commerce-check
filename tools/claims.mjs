// Resultatenpoort: de getallen in README.md moeten gelijk zijn aan het bewijs (evidence/*.json en vectors/gap-vectors.json). Rood bij elk verschil.
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { FAULTS } from '../lib/mockseller.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(new URL(import.meta.url))), '..')
const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8')
const ev = JSON.parse(fs.readFileSync(path.join(ROOT, 'evidence', '2026-12-11-run.json'), 'utf8'))
const vec = JSON.parse(fs.readFileSync(path.join(ROOT, 'vectors', 'gap-vectors.json'), 'utf8'))
const claims = [...readme.matchAll(/<!-- claim:(\w+) ([^>]*?) -->/g)].map((m) => ({ naam: m[1], waarden: Object.fromEntries(m[2].trim().split(/\s+/).map((kv) => kv.split('='))) }))
const sm = JSON.parse(fs.readFileSync(path.join(ROOT, 'evidence', 'seller-mutation.json'), 'utf8'))
const am = JSON.parse(fs.readFileSync(path.join(ROOT, 'evidence', 'agent-mutation.json'), 'utf8'))
// het bewijs mag nooit meer verzwakkingen noemen dan er in de mutatieproef staan
const agentBron = fs.readFileSync(path.join(ROOT, 'test', 'agent-mutatie.mjs'), 'utf8')
const agentLijst = (agentBron.match(/^m\('/gm) || []).length
const agentGelijk = (agentBron.match(/^eq\('/gm) || []).length
const rf = JSON.parse(fs.readFileSync(path.join(ROOT, 'evidence', 'reference-seller.json'), 'utf8'))
const rp = JSON.parse(fs.readFileSync(path.join(ROOT, 'evidence', 'reference-seller-py.json'), 'utf8'))
const checkIds = new Set([...fs.readFileSync(path.join(ROOT, 'lib', 'sellercheck.mjs'), 'utf8').matchAll(/ck\('([A-Z]\d\d)',/g)].map((m) => m[1]))
const sdk = ev.sdks['@aws/fiat-extension-for-x402'], py = ev.sdks['fiat-extension-for-x402 (python)']
const verwacht = {
  fixtures: { pass: ev.fixtures.pass, total: ev.fixtures.total },
  gapvectors: { total: vec.verifier.length + vec.dpop.length },
  sdks: { ts: sdk.agree, py: py.agree, total: sdk.total },
  sellercheck: { checks: checkIds.size, cases: FAULTS.length, mutations: sm.mutations, caught: sm.caught },
  agentmutation: { mutations: agentLijst === am.mutations ? am.mutations : `${am.mutations} (bewijs) tegen ${agentLijst} (proef)`, caught: am.caught, equivalent: agentGelijk === am.equivalent ? am.equivalent : `${am.equivalent} (bewijs) tegen ${agentGelijk} (proef)` },
  reference: { sdk: rf.sdk, core: rf.core, middleware: rf.middleware, express: rf.express, fail: rf.fail, warn: rf.warn, pass: rf.pass },
  referencepy: { sdk: rp.sdk, x402: rp.x402, fastapi: rp.fastapi, uvicorn: rp.uvicorn, fail: rp.fail, warn: rp.warn, pass: rp.pass },
  mutations: { total: ev.mutations.total, aws: ev.mutations.caught_by_aws_fixtures, gap: ev.mutations.extra_caught_by_gap_vectors, survive: ev.mutations.survive },
}
let fouten = 0
const gezien = new Set()
for (const c of claims) {
  gezien.add(c.naam)
  const w = verwacht[c.naam]
  if (!w) { console.log('FOUT: onbekende claim', c.naam); fouten++; continue }
  for (const [k, v] of Object.entries(c.waarden)) if (String(w[k]) !== v) { console.log(`FOUT: README zegt ${c.naam}.${k}=${v}, bewijs zegt ${w[k]}`); fouten++ }
}
for (const n of Object.keys(verwacht)) if (!gezien.has(n)) { console.log('FOUT: geen claim in de README voor', n); fouten++ }
if (vec.verifier.length + vec.dpop.length !== ev.gapvectors.total || ev.gapvectors.total !== ev.gapvectors.ours_match) { console.log('FOUT: bewijs klopt niet met het vectorbestand'); fouten++ }
console.log(fouten ? `ROOD: ${fouten} verschil(len)` : `GROEN: ${claims.length} claims kloppen met het bewijs`)
process.exit(fouten ? 1 : 0)
