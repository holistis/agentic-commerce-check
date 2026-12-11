// Seller self-check for AWS Marketplace Agentic Commerce (x402): looks at the 402 answer, the quote and the key set from the outside, and with --active also at three refusal probes.
// Use it only on an endpoint you operate or may test in writing. It is a self-check before you submit, not a certification and not an approval by AWS.
//   node tools/seller-check.mjs --url https://api.example.com/weather [--active] [--confirm-own-endpoint] [--product-id prod-xxxx] [--service-url https://api.example.com]
//                               [--public-jwk key.json] [--jwks-url https://api.example.com/.well-known/jwks.json] [--json out.json]
//   node tools/seller-check.mjs --url <url> --from-file saved.json    (no network: judges a saved answer, see README)
//   node tools/seller-check.mjs --self-test                           (runs the check against a local mock seller with planted faults)
import fs from 'node:fs'
import { evaluate, formatReport, summarise } from '../lib/sellercheck.mjs'
import { collect, parseTarget, VERSION } from '../lib/sellernet.mjs'

const stop = (m, code = 2) => { console.error('STOP:', m); process.exit(code) }
const args = process.argv.slice(2)
const flag = (n) => args.includes(n)
const val = (n) => { const i = args.indexOf(n); if (i < 0) return undefined; if (i + 1 >= args.length || args[i + 1].startsWith('--')) stop(`${n} needs a value`); return args[i + 1] }
const KNOWN = new Set(['--url', '--active', '--confirm-own-endpoint', '--product-id', '--service-url', '--public-jwk', '--jwks-url', '--json', '--from-file', '--self-test', '--help'])
for (const a of args) if (a.startsWith('--') && !KNOWN.has(a)) stop(`unknown option ${a}`)
const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x)

if (flag('--help') || args.length === 0) {
  console.log(fs.readFileSync(new URL(import.meta.url), 'utf8').split('\n').filter((l) => l.startsWith('//')).map((l) => l.slice(3)).join('\n'))
  process.exit(0)
}

if (flag('--self-test')) {
  const { startMock, FAULTS } = await import('../lib/mockseller.mjs')
  let slecht = 0
  for (const f of FAULTS) {
    const m = await startMock(f.name)
    try {
      const obs = await collect(m.url, { active: true, gapMs: 0, ...(f.collect ? f.collect(m) : {}) })
      const { results, info } = evaluate(obs, f.cfg ? f.cfg(m) : {})
      const st = Object.fromEntries(results.map((r) => [r.id, r.status]))
      const ok = f.id ? st[f.id] === f.status : results.every((r) => r.status !== 'FAIL' && r.status !== 'WARN') && st.Q15 === 'PASS' && info.forgedReason === 'invalid_payment'
      if (!ok) slecht++
      console.log(`${ok ? 'ok  ' : 'FOUT'} ${(f.label || f.name).padEnd(30)} ${f.id ? `expects ${f.id} ${f.status}, got ${st[f.id]}` : 'a correct seller gets no FAIL and no WARN'}`)
    } finally { await m.close() }
  }
  console.log(slecht ? `\nSELF-TEST FAILED: ${slecht} of ${FAULTS.length}` : `\nSELF-TEST OK: ${FAULTS.length} planted faults and correct sellers behave as expected`)
  process.exit(slecht ? 1 : 0)
}

const raw = val('--url')
if (!raw) stop('--url is required')
let t
try { t = parseTarget(raw) } catch (e) { stop(e.message) }
const cfg = { local: t.local }
if (val('--product-id')) { if (!/^prod-[A-Za-z0-9]{3,64}$/.test(val('--product-id'))) stop('--product-id must look like prod-xxxx'); cfg.productId = val('--product-id') }
if (val('--service-url')) { try { const u = new URL(val('--service-url')); if (!/^https?:$/.test(u.protocol)) throw new Error('x') } catch { stop('--service-url is not a valid URL') } cfg.serviceUrl = val('--service-url') }
if (val('--public-jwk')) {
  let j
  try { j = JSON.parse(fs.readFileSync(val('--public-jwk'), 'utf8')) } catch { stop('--public-jwk is not readable JSON') }
  if (!isObj(j) || typeof j.kty !== 'string') stop('--public-jwk must be one JWK object')
  if (['d', 'p', 'q', 'dp', 'dq', 'qi', 'k'].some((f) => f in j)) stop('--public-jwk contains private key fields. Never give this tool a private key; export the public key only')
  cfg.publicJwk = j
}

let obs
if (val('--from-file')) {
  let d
  try { d = JSON.parse(fs.readFileSync(val('--from-file'), 'utf8')) } catch { stop('--from-file is not readable JSON') }
  const fixResp = (r) => {
    if (!isObj(r) || !Number.isInteger(r.status) || typeof r.body !== 'string' || r.body.length > 262144 || !isObj(r.headers)) stop('a saved response must look like {"status":402,"headers":{...},"body":"..."}')
    const headers = {}
    for (const [k, v] of Object.entries(r.headers)) { if (typeof v !== 'string') stop('saved headers must be strings'); headers[k.toLowerCase()] = v }
    return { status: r.status, headers, body: r.body }
  }
  if (!isObj(d) || !Array.isArray(d.unpaid) || d.unpaid.length < 1 || d.unpaid.length > 2) stop('--from-file needs {"unpaid":[one or two saved 402 responses], ...}')
  obs = { url: t.url, origin: t.origin, scheme: t.scheme, local: t.local, now: Date.now(), unpaid: d.unpaid.map(fixResp) }
  if (d.jwks !== undefined) obs.jwks = { explicit: !!d.jwks.explicit, resp: fixResp(d.jwks.resp) }
  for (const k of ['head', 'garbage', 'forged']) if (d[k] !== undefined) obs[k] = fixResp(d[k])
} else {
  if (!t.local && !flag('--confirm-own-endpoint')) {
    stop(`this tool sends requests to ${t.origin}: 2 unpaid GET requests and 1 JWKS request${flag('--active') ? ', plus 1 HEAD, 1 request with a garbage payment header and 1 with a payment token signed by a throwaway key (nothing is paid)' : ''}. ` +
      'Run it only against an endpoint you operate or may test in writing, then repeat the command with --confirm-own-endpoint. To check without any network traffic use --from-file.')
  }
  let jwksUrl
  if (val('--jwks-url')) {
    let j
    try { j = parseTarget(val('--jwks-url')) } catch (e) { stop('--jwks-url: ' + e.message) }
    if (j.origin !== t.origin && !j.local && !flag('--confirm-own-endpoint')) stop(`--jwks-url is on another origin (${j.origin}). Requests to it need --confirm-own-endpoint as well: only point it at a key set you publish yourself.`)
    jwksUrl = j.url
  }
  obs = await collect(t, { active: flag('--active'), jwksUrl, jwksExplicit: !!jwksUrl })
}

const { results, info } = evaluate(obs, cfg)
const date = new Date().toISOString().slice(0, 10)
console.log(formatReport({ target: t.url, results, info, date, version: VERSION }))
if (val('--json')) fs.writeFileSync(val('--json'), JSON.stringify({ tool: 'agentic-commerce-check seller self-check', version: VERSION, date, target: t.url, summary: summarise(results), results, info }, null, 1) + '\n')
process.exit(summarise(results).FAIL ? 1 : 0)
