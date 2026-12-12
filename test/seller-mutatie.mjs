// Test de tester: verzwakt in een kopie van lib/sellercheck.mjs elke regel van de verkopers-zelfcontrole, een voor een, en draait de proeven opnieuw.
// Twee soorten verzwakking per regel: (1) de regel slaagt altijd, (2) een FAIL wordt een WARN. Elke verzwakking moet een rode proef geven, anders mist de proevenset een fout.
// Een verzwakking moet bovendien geldig zijn: de gewijzigde bron moet nog laden (node --check), anders zegt "de proef werd rood" niets, want dan viel alleen de bron om.
// Gebruik: node test/seller-mutatie.mjs [--write]   (uitkomst: gevangen of OVERLEEFT per regel; exitcode 1 bij een overlevende. --write schrijft evidence/seller-mutation.json, zonder --write wordt de uitslag met dat bewijs vergeleken)
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'

const ROOT = path.resolve(path.dirname(fileURLToPath(new URL(import.meta.url))), '..')
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'seller-mutatie-'))
if (!path.basename(TMP).includes('mutatie')) throw new Error('tijdelijke map heeft niet de verwachte naam')
const WORKERS = Math.max(1, Math.min(4, os.cpus().length))
// alleen de proeven die iets over de regels zeggen; de opdrachtregel-proeven zijn traag en gaan over iets anders
const PATROON = '--test-name-pattern=nep-verkoper|zonder --active|zonder https|precies zes|vijandige'
const orig = fs.readFileSync(path.join(ROOT, 'lib', 'sellercheck.mjs'), 'utf8')

const slotDir = (k) => path.join(TMP, 's' + k)
for (let k = 0; k < WORKERS; k++) {
  for (const sub of ['lib', 'test']) fs.mkdirSync(path.join(slotDir(k), sub), { recursive: true })
  for (const f of fs.readdirSync(path.join(ROOT, 'lib'))) fs.copyFileSync(path.join(ROOT, 'lib', f), path.join(slotDir(k), 'lib', f))
  fs.copyFileSync(path.join(ROOT, 'test', 'seller-check.test.mjs'), path.join(slotDir(k), 'test', 'seller-check.test.mjs'))
}

// "slaagt altijd" gebruikt een hulpfunctie ckP in plaats van een ingevoegde regel, zodat een regel zonder puntkomma ervoor of een if/else zonder accolades nooit door de invoeging zelf stukgaat
const ANKER_EVAL = "  const skip = (id, why) => { if (!rows.has(id))"
const ANKER_JWKS = 'function loadJwks(obs, ck, skip) {\n'
if (!orig.includes(ANKER_EVAL) || !orig.includes(ANKER_JWKS)) { console.log('STOP: de ankers in lib/sellercheck.mjs zijn veranderd, pas de mutatieproef aan'); process.exit(2) }
const HULP = '(id, l, ok, rule, got, src) => ck(id, l, true, rule, got, src)'
const basis = orig.replace(ANKER_EVAL, () => `  const ckP = ${HULP}\n` + ANKER_EVAL).replace(ANKER_JWKS, () => ANKER_JWKS + `  const ckP = ${HULP}\n`)

const ids = [...new Set([...orig.matchAll(/ck\('([A-Z]\d\d)',/g)].map((m) => m[1]))]
const jobs = []
for (const id of ids) {
  jobs.push({ id, naam: 'slaagt altijd', src: basis.split(`ck('${id}',`).join(`ckP('${id}',`) })
  if (orig.includes(`ck('${id}', 'FAIL',`)) jobs.push({ id, naam: 'FAIL wordt WARN', src: orig.split(`ck('${id}', 'FAIL',`).join(`ck('${id}', 'WARN',`) })
}

const draai = (k) => new Promise((resolve) => {
  const p = spawn(process.execPath, ['--test', PATROON, path.join(slotDir(k), 'test', 'seller-check.test.mjs')], { stdio: 'ignore' })
  const t = setTimeout(() => p.kill(), 180000)
  p.on('close', (status) => { clearTimeout(t); resolve(status === 0) })
})
const doelIn = (k) => path.join(slotDir(k), 'lib', 'sellercheck.mjs')

// zonder verzwakking moeten de proeven groen zijn, anders zegt de hele proef niets
fs.writeFileSync(doelIn(0), orig)
if (!(await draai(0))) { console.log('STOP: de proeven zijn niet groen zonder verzwakking, dan zegt een mutatieproef niets'); process.exit(2) }

const uitkomst = new Array(jobs.length)
let volgende = 0
await Promise.all(Array.from({ length: WORKERS }, async (_, k) => {
  while (volgende < jobs.length) {
    const n = volgende++
    const job = jobs[n]
    if (job.src === orig || job.src === basis) { uitkomst[n] = 'NIET TOEGEPAST'; continue }
    fs.writeFileSync(doelIn(k), job.src)
    if (spawnSync(process.execPath, ['--check', doelIn(k)]).status !== 0) { uitkomst[n] = 'ONGELDIG (de gewijzigde bron laadt niet)'; continue }
    uitkomst[n] = (await draai(k)) ? 'OVERLEEFT' : 'gevangen'
  }
}))

let overleefd = 0
jobs.forEach((j, n) => { if (uitkomst[n] !== 'gevangen') overleefd++; console.log(`${uitkomst[n].padEnd(10)} ${j.id} ${j.naam}`) })
fs.rmSync(TMP, { recursive: true, force: true })
const totaal = jobs.length
const uitslag = { checks: ids.length, mutations: totaal, caught: totaal - overleefd }
const bewijs = path.join(ROOT, 'evidence', 'seller-mutation.json')
if (process.argv.includes('--write')) { fs.writeFileSync(bewijs, JSON.stringify(uitslag, null, 1) + '\n'); console.log('bewijs geschreven:', bewijs) }
else if (fs.existsSync(bewijs) && JSON.stringify(JSON.parse(fs.readFileSync(bewijs, 'utf8'))) !== JSON.stringify(uitslag)) { console.log('ROOD: de uitslag verschilt van evidence/seller-mutation.json', JSON.stringify(uitslag)); overleefd = overleefd || 1 }
console.log(`\n${totaal} verzwakkingen over ${ids.length} regels | niet gevangen: ${overleefd}`)
process.exit(overleefd ? 1 : 0)
