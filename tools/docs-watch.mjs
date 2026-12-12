// Wachter op de bronnen van onze regels: de zelfcontrole volgt de uitleg van AWS (SDK-README's en de agent skill). Verandert die uitleg, dan kan een regel te streng of te slap zijn geworden zonder dat een proef het merkt.
// Dit leest alleen tekstbestanden van een vaste lijst (alleen https, alleen raw.githubusercontent.com), vergelijkt hun vingerafdruk met tracker/docs-baseline.json en voert niets uit.
// Een melding krijgt alleen vaste tekst en adressen uit onze eigen lijst, nooit tekst uit een gelezen bestand. Een bron die niet te bereiken is, telt als onbereikbaar en niet als veranderd.
// Gebruik: node tools/docs-watch.mjs [--write] [--github-output]   (--write maakt of ververst de basislijn; exit 0 gelijk, 3 veranderd, 4 niet te bereiken, 2 fout)
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import crypto from 'node:crypto'

const ROOT = path.resolve(path.dirname(fileURLToPath(new URL(import.meta.url))), '..')
const SKILL = 'https://raw.githubusercontent.com/aws/agent-toolkit-for-aws/main/skills/specialized-skills/aws-marketplace-skills/aws-marketplace-agentic-commerce'
export const BRONNEN = [
  { url: `${SKILL}/SKILL.md`, wat: 'AWS agent skill, steps and production settings' },
  { url: `${SKILL}/references/troubleshooting.md`, wat: 'AWS agent skill, troubleshooting reference (the six failures)' },
  { url: `${SKILL}/references/seller-keys.md`, wat: 'AWS agent skill, seller quote-signing keys' },
  { url: 'https://raw.githubusercontent.com/aws/fiat-extension-for-x402/main/README.md', wat: 'AWS TypeScript SDK README' },
  { url: 'https://raw.githubusercontent.com/aws/fiat-extension-for-x402-py/main/README.md', wat: 'AWS Python SDK README' },
]
const MAX = 1_000_000
const BASIS = path.join(ROOT, 'tracker', 'docs-baseline.json')
const stop = (m) => { console.error('STOP:', m); process.exit(2) }

export async function lees(url, fetchImpl = fetch) {
  const u = new URL(url)
  if (u.protocol !== 'https:' || u.hostname !== 'raw.githubusercontent.com') throw new Error('only https://raw.githubusercontent.com is allowed')
  const res = await fetchImpl(url, { redirect: 'error', signal: AbortSignal.timeout(15000), headers: { 'user-agent': 'agentic-commerce-check docs-watch' } })
  if (res.status !== 200) throw new Error(`status ${res.status}`)
  const buf = Buffer.from(await res.arrayBuffer())
  if (buf.length > MAX) throw new Error('file larger than 1 MB')
  // regeleinden en een BOM tellen niet mee, zodat een andere editor geen melding veroorzaakt
  const tekst = buf.toString('utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
  return { sha256: crypto.createHash('sha256').update(tekst).digest('hex'), bytes: Buffer.byteLength(tekst) }
}

export function vergelijk(basis, nu) {
  const veranderd = [], onbereikbaar = [], nieuw = []
  for (const b of BRONNEN) {
    const n = nu[b.url], oud = (basis.files || []).find((f) => f.url === b.url)
    if (!n || n.error) onbereikbaar.push(b)
    else if (!oud) nieuw.push(b)
    else if (oud.sha256 !== n.sha256) veranderd.push({ ...b, oud: oud.sha256.slice(0, 12), nu: n.sha256.slice(0, 12) })
  }
  return { veranderd, onbereikbaar, nieuw, status: veranderd.length || nieuw.length ? 'changed' : onbereikbaar.length ? 'unreachable' : 'same' }
}

export function melding(r) {
  const regels = (l, f) => l.map(f).join('\n')
  return `The weekly documentation check found that a source of the rules of the seller self-check changed.\n\n${regels(r.veranderd, (x) => `- ${x.wat}: ${x.url} (fingerprint ${x.oud} became ${x.nu})`)}${r.nieuw.length ? '\n' + regels(r.nieuw, (x) => `- not in the baseline yet: ${x.wat}: ${x.url}`) : ''}\n\nRead the new text next to the rules in lib/sellercheck.mjs and lib/diagnose.mjs, change a rule or a test where the documentation now says something else, then run \`node tools/docs-watch.mjs --write\` to accept the new fingerprints. Until that is done the README may describe rules of an older version of the AWS documentation.\n`
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(new URL(import.meta.url)))) {
  const nu = {}
  for (const b of BRONNEN) { try { nu[b.url] = await lees(b.url) } catch (e) { nu[b.url] = { error: String(e.message).slice(0, 60) } } }
  if (process.argv.includes('--write')) {
    if (BRONNEN.some((b) => nu[b.url].error)) stop('a source could not be read, the baseline is not written: ' + BRONNEN.filter((b) => nu[b.url].error).map((b) => b.url).join(', '))
    fs.mkdirSync(path.dirname(BASIS), { recursive: true })
    fs.writeFileSync(BASIS, JSON.stringify({ date: new Date().toISOString().slice(0, 10), files: BRONNEN.map((b) => ({ url: b.url, wat: b.wat, ...nu[b.url] })) }, null, 1) + '\n')
    console.log('baseline written:', BASIS)
    process.exit(0)
  }
  let basis
  try { basis = JSON.parse(fs.readFileSync(BASIS, 'utf8')) } catch { stop('tracker/docs-baseline.json is missing or not JSON: run with --write once') }
  const r = vergelijk(basis, nu)
  console.log(`docs check: ${r.status}` + (r.veranderd.length ? ` (changed: ${r.veranderd.map((x) => x.url.split('/').pop()).join(', ')})` : ''))
  if (process.argv.includes('--github-output')) {
    if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `status=${r.status}\n`)
    if (r.status === 'changed') fs.writeFileSync('docs-body.md', melding(r))
  }
  process.exit(r.status === 'same' ? 0 : r.status === 'changed' ? 3 : 4)
}
