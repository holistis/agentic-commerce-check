// Voegt de metingen van de laatste run (tracker/ts.json en tracker/py.json) samen met de geschiedenis en schrijft TRACKER.md.
// Weigert alles wat niet precies de verwachte vorm heeft (de metingen komen uit een taak die code van derden draait). Gebruik: node tools/tracker.mjs [map met ts.json en py.json]
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const ROOT = process.env.TRACKER_ROOT ? path.resolve(process.env.TRACKER_ROOT) : path.resolve(path.dirname(fileURLToPath(new URL(import.meta.url))), '..')  // TRACKER_ROOT alleen voor de proeven
const DIR = path.resolve(process.argv[2] || path.join(ROOT, 'tracker'))
const stop = (m) => { console.log('STOP:', m); process.exit(2) }

function lees(naam) {
  const p = path.join(DIR, naam)
  if (!fs.existsSync(p)) return null
  const j = JSON.parse(fs.readFileSync(p, 'utf8'))
  const ok = j && typeof j === 'object' && typeof j.sdk === 'string' && /^[\w@./ -]{1,80}$/.test(j.sdk) && typeof j.version === 'string' && /^[\w.+-]{1,40}$/.test(j.version) &&
    Number.isInteger(j.total) && Number.isInteger(j.agree) && j.agree >= 0 && j.agree <= j.total && j.total > 0 && Array.isArray(j.differs) && j.differs.length === j.total - j.agree &&
    j.differs.every((x) => typeof x === 'string' && x.length <= 200)
  if (!ok) stop(`${naam} heeft niet de verwachte vorm`)
  return j
}
const ts = lees('ts.json'), py = lees('py.json')
if (!ts && !py) stop('geen metingen gevonden')
const histPad = path.join(ROOT, 'tracker', 'history.json')
const hist = fs.existsSync(histPad) ? JSON.parse(fs.readFileSync(histPad, 'utf8')) : []
const nu = { date: new Date().toISOString().slice(0, 10), ts: ts && { version: ts.version, agree: ts.agree, total: ts.total, differs: ts.differs }, py: py && { version: py.version, agree: py.agree, total: py.total, differs: py.differs } }
const laatste = hist[hist.length - 1]
const gelijk = laatste && JSON.stringify(laatste.ts) === JSON.stringify(nu.ts) && JSON.stringify(laatste.py) === JSON.stringify(nu.py)
if (!gelijk) hist.push(nu)  // alleen een nieuwe rij als een versie of een uitkomst verandert
fs.mkdirSync(path.dirname(histPad), { recursive: true })
fs.writeFileSync(histPad, JSON.stringify(hist, null, 1) + '\n')
const cel = (x) => (x ? `${x.version}: ${x.agree} of ${x.total}` : 'not run')
const rijen = hist.slice(-20).reverse().map((h) => `| ${h.date} | ${cel(h.ts)} | ${cel(h.py)} |`)
const l = hist[hist.length - 1]
const verschil = [...(l.ts ? l.ts.differs.map((d) => `- TypeScript ${l.ts.version}: ${d}`) : []), ...(l.py ? l.py.differs.map((d) => `- Python ${l.py.version}: ${d}`) : [])]
fs.writeFileSync(path.join(ROOT, 'TRACKER.md'), `# AWS Agentic Commerce SDK tracker

How many of our ${l.ts ? l.ts.total : l.py.total} negative and edge case vectors (vectors/gap-vectors.json) the published AWS SDKs agree with, per release. A new row appears when a version or an outcome changes. This is a compatibility measurement, not an audit, and a difference is not necessarily a defect.

| Date | TypeScript (@aws/fiat-extension-for-x402) | Python (fiat-extension-for-x402) |
|---|---|---|
${rijen.join('\n')}

Differences in the latest row:
${verschil.length ? verschil.join('\n') : '- none'}
`)
console.log(gelijk ? 'geen verandering sinds de vorige run' : 'nieuwe rij toegevoegd', '| TRACKER.md bijgewerkt')
