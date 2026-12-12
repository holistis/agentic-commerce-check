// Draait vectors/gap-vectors.json tegen onze verifier en, als AWS_PKG wijst naar een geinstalleerd @aws/fiat-extension-for-x402, ook tegen dat pakket.
// Uitkomst per geval: AGREE (verwachting, wij en AWS gelijk), OURS-WRONG (ons verschil met de verwachting), AWS-DIFF (AWS wijkt van de verwachting af: kandidaat-bevinding, eerst controleren en stil melden).
// Gebruik: AWS_PKG=<pad naar node_modules/@aws/fiat-extension-for-x402> node test/gaps.mjs
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { verifyPayment, verifyDpop } from '../lib/verify.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(new URL(import.meta.url))), '..')
const vec = JSON.parse(fs.readFileSync(path.join(ROOT, 'vectors', 'gap-vectors.json'), 'utf8'))
let aws = null
if (process.env.AWS_PKG) aws = await import(pathToFileURL(path.join(process.env.AWS_PKG, 'dist', 'index.js')).href)

const RealDate = Date
async function metKlok(now, fn) {
  class Nep extends RealDate { constructor(...a) { if (a.length) super(...a); else super(now * 1000) } static now() { return now * 1000 } }
  globalThis.Date = Nep
  try { return await fn() } finally { globalThis.Date = RealDate }
}
const realFetch = globalThis.fetch
const jwks = vec.keys.serviceJwks

const klasse = (r) => (r.isValid ? 'GOED' : 'AF:' + (r.invalidReason || '?'))
const rijen = []
let oursWrong = 0, awsDiff = 0

for (const c of vec.verifier) {
  const want = c.expected.isValid ? 'GOED' : 'AF:' + c.expected.invalidReason
  const ours = klasse(verifyPayment({ token: c.token, requirements: c.requirements, now: c.now, sellerKey: vec.keys.sellerPublicJwk, serviceJwks: jwks, paymentTokenIssuer: vec.paymentTokenIssuer }))
  let theirs = '(niet gedraaid)'
  if (aws) {
    globalThis.fetch = async () => new Response(JSON.stringify(jwks), { status: 200, headers: { 'content-type': 'application/json' } })
    try {
      const v = new aws.AgenticCommerceVerifier({ sellerKeyResolver: { type: 'static', publicJwk: vec.keys.sellerPublicJwk }, paymentTokenJwksUrl: 'https://payments.example.com', paymentTokenIssuer: vec.paymentTokenIssuer })
      theirs = klasse(await metKlok(c.now, () => v.verify(c.token, c.requirements)))
    } catch (e) { theirs = 'FOUT:' + String(e.message).slice(0, 60) } finally { globalThis.fetch = realFetch }
  }
  rijen.push({ id: c.id, soort: 'verifier', naam: c.name, want, ours, theirs, ground: c.ground })
}
for (const c of vec.dpop) {
  const want = c.expected.error ? 'FOUT' : 'GOED'
  const geef = async (f) => { try { await f(); return 'GOED' } catch (e) { return 'FOUT' } }
  const ours = await geef(() => verifyDpop(c.proof, { ...c.options, now: c.now }))
  let theirs = '(niet gedraaid)'
  if (aws) theirs = await metKlok(c.now, () => geef(() => aws.verifyDPoPProof(c.proof, { method: c.options.htm, url: c.options.htu, accessToken: c.options.accessToken, maxAge: c.options.maxAge })))
  rijen.push({ id: c.id, soort: 'dpop', naam: c.name, want, ours, theirs, ground: c.ground })
}
for (const r of rijen) {
  const oursOk = r.ours === r.want
  const theirsOk = r.theirs === '(niet gedraaid)' || r.theirs === r.want
  if (!oursOk) oursWrong++
  if (!theirsOk) awsDiff++
  const stempel = !oursOk ? 'OURS-WRONG' : !theirsOk ? 'AWS-DIFF  ' : 'AGREE     '
  console.log(`${stempel} ${r.id} ${r.soort.padEnd(8)} verwacht ${r.want.padEnd(18)} wij ${r.ours.padEnd(18)} AWS ${String(r.theirs).padEnd(18)} | ${r.naam} [${r.ground}]`)
}
const jsonArg = process.argv.indexOf('--json')
if (jsonArg > 0) {  // meting voor de tracker: welk pakket, welke versie, hoeveel gevallen kloppen met de verwachting
  const pkg = aws ? JSON.parse(fs.readFileSync(path.join(process.env.AWS_PKG, 'package.json'), 'utf8')) : null
  const uit = (r) => (aws ? r.theirs : r.ours)
  fs.writeFileSync(process.argv[jsonArg + 1], JSON.stringify({ sdk: pkg ? pkg.name : 'this implementation', version: pkg ? pkg.version : 'local', total: rijen.length, agree: rijen.filter((r) => uit(r) === r.want).length, differs: rijen.filter((r) => uit(r) !== r.want).map((r) => `${r.id} ${r.naam}`) }, null, 1) + '\n')
}
console.log(`\nRESULTAAT: ${rijen.length} gevallen | wij wijken af van de verwachting: ${oursWrong} | AWS wijkt af van de verwachting: ${aws ? awsDiff : 'niet gedraaid'}`)
process.exit(oursWrong ? 1 : 0)
