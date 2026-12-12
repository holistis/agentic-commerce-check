#!/usr/bin/env node
// Seller self-check for AWS Marketplace Agentic Commerce (x402): looks at the 402 answer, the quote and the key set from the outside, and with --active also at three refusal probes.
// Use it only on an endpoint you operate or may test in writing. It is a self-check before you submit, not a certification and not an approval by AWS.
//   node tools/seller-check.mjs --url https://api.example.com/weather [--active] [--confirm-own-endpoint] [--product-id prod-xxxx] [--service-url https://api.example.com]
//                               [--public-jwk key.json] [--jwks-url https://api.example.com/.well-known/jwks.json] [--json out.json | --json -] [--allow-private-address]
//   --json - prints the result as JSON on standard output instead of the text report (for tools and AI assistants). A file given to --json is only replaced when it is empty or an earlier result of this tool.
//   Exit code: 0 no FAIL, 1 at least one FAIL, 2 wrong use (nothing was sent). A whole check takes at most about 40 seconds and stops at the first request that gets no answer.
//   --allow-private-address lets the tool reach an address on your own network (10.x, 172.16-31.x, 192.168.x, 100.64.x, fc00::/7). Link-local (169.254.x), multicast and reserved addresses stay closed, and plain http is only for localhost.
//   node tools/seller-check.mjs --url <url> --from-file saved.json    (no network: judges a saved answer)
//     saved.json: {"unpaid":[{"status":402,"headers":{"payment-required":"<base64>"},"body":""}, ...a second one],"jwks":{"explicit":false,"resp":{"status":200,"headers":{},"body":"{...}"}},"head":{...},"garbage":{...},"forged":{...}}
//     "unpaid" holds one or two saved 402 answers; "jwks", "head", "garbage" and "forged" are optional and every response has the shape {"status","headers","body"}.
//   node tools/seller-check.mjs --self-test                           (runs the check against a local mock seller with planted faults)
//   node tools/seller-check.mjs --version
import fs from 'node:fs'
import path from 'node:path'
import { evaluate, formatReport, summarise, clean } from '../lib/sellercheck.mjs'
import { collect, parseTarget, VERSION } from '../lib/sellernet.mjs'

const stop = (m, code = 2) => { console.error('STOP:', m); process.exit(code) }
const args = process.argv.slice(2)
const flag = (n) => args.includes(n)
const val = (n) => { const i = args.indexOf(n); if (i < 0) return undefined; if (i + 1 >= args.length || args[i + 1].startsWith('--')) stop(`${n} needs a value`); return args[i + 1] }
const KNOWN = new Set(['--url', '--active', '--confirm-own-endpoint', '--product-id', '--service-url', '--public-jwk', '--jwks-url', '--json', '--from-file', '--self-test', '--allow-private-address', '--version', '--help'])
for (const a of args) if (a.startsWith('--') && !KNOWN.has(a)) stop(`unknown option ${a}`)
const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x)

if (flag('--version')) { console.log(VERSION); process.exit(0) }
if (flag('--help') || args.length === 0) {
  // alleen het blok commentaar bovenaan het bestand is de hulptekst
  const regels = fs.readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(1)
  const kop = []
  for (const l of regels) { if (!l.startsWith('//')) break; kop.push(l.slice(3)) }
  console.log(kop.join('\n'))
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

// een JSON-bestand lezen zoals mensen het opslaan: ook met een BOM of als UTF-16 (PowerShell 5 schrijft dat bij >)
function leesJson(file, naam) {
  let buf
  try { const st = fs.statSync(file); if (!st.isFile() || st.size > 4_000_000) throw new Error('x'); buf = fs.readFileSync(file) } catch { stop(`${naam} cannot be read (is it a file of less than 4 MB?)`) }
  let tekst
  if (buf[0] === 0xff && buf[1] === 0xfe) tekst = buf.toString('utf16le', 2)
  else if (buf[0] === 0xfe && buf[1] === 0xff) tekst = Buffer.from(buf.subarray(2)).swap16().toString('utf16le')
  else tekst = buf.toString('utf8').replace(/^\uFEFF/, '')
  try { return JSON.parse(tekst) } catch { stop(`${naam} is not readable JSON`) }
}

// mag het resultaat hier geschreven worden? Een bestaand bestand wordt alleen vervangen als het leeg is of zelf een eerder resultaat van dit gereedschap is
// (ook als het klein is gemaakt of met een BOM is opgeslagen: \s in de controle hieronder omvat ook het BOM-teken): een verkeerd getypte naam mag nooit een ander bestand overschrijven. Dit gebeurt voor er iets verstuurd wordt.
function jsonDoelFout(file) {
  const dir = path.dirname(path.resolve(file))
  try { if (!fs.statSync(dir).isDirectory()) return `${dir} is not a folder` } catch { return `the folder ${dir} does not exist` }
  try { fs.accessSync(dir, fs.constants.W_OK) } catch { return `the folder ${dir} is not writable` }
  if (!fs.existsSync(file)) return null
  let st
  try { st = fs.statSync(file) } catch { return `${file} cannot be read` }
  if (!st.isFile()) return `${file} is not a file`
  if (st.size === 0) return null
  let kop = ''
  try { const fd = fs.openSync(file, 'r'); const b = Buffer.alloc(300); const n = fs.readSync(fd, b, 0, 300, 0); fs.closeSync(fd); kop = b.toString('utf8', 0, n) } catch { return `${file} cannot be read` }
  return /^\s*\{\s*"tool"\s*:\s*"agentic-commerce-check seller self-check"/.test(kop) ? null : `${file} exists and is not a result of this tool: it is not overwritten. Choose another name or remove the file yourself.`
}

async function main() {
  const raw = val('--url')
  if (!raw) stop('--url is required')
  let t
  try { t = parseTarget(raw) } catch (e) { stop(e.message) }
  const cfg = { local: t.local }
  if (val('--product-id')) { if (!/^prod-[A-Za-z0-9]{3,64}$/.test(val('--product-id'))) stop('--product-id must look like prod-xxxx'); cfg.productId = val('--product-id') }
  if (val('--service-url')) { try { const u = new URL(val('--service-url')); if (!/^https?:$/.test(u.protocol)) throw new Error('x') } catch { stop('--service-url is not a valid URL') } cfg.serviceUrl = val('--service-url') }
  if (val('--public-jwk')) {
    const j = leesJson(val('--public-jwk'), '--public-jwk')
    if (!isObj(j) || typeof j.kty !== 'string') stop('--public-jwk must be one JWK object')
    if (['d', 'p', 'q', 'dp', 'dq', 'qi', 'k', 'oth'].some((f) => f in j)) stop('--public-jwk contains private key fields. Never give this tool a private key; export the public key only')
    cfg.publicJwk = j
  }
  const jsonFile = val('--json')
  if (jsonFile && jsonFile !== '-') { const f = jsonDoelFout(jsonFile); if (f) stop(f) }

  let obs
  if (val('--from-file')) {
    const d = leesJson(val('--from-file'), '--from-file')
    const fixResp = (r) => {
      if (!isObj(r) || !Number.isInteger(r.status) || typeof r.body !== 'string' || r.body.length > 262144 || !isObj(r.headers)) stop('a saved response must look like {"status":402,"headers":{...},"body":"..."}')
      const headers = {}
      for (const [k, v] of Object.entries(r.headers)) { if (typeof v !== 'string') stop('saved headers must be strings'); headers[k.toLowerCase()] = v }
      return { status: r.status, headers, body: r.body }
    }
    if (!isObj(d) || !Array.isArray(d.unpaid) || d.unpaid.length < 1 || d.unpaid.length > 2) stop('--from-file needs {"unpaid":[one or two saved 402 responses], ...}')
    obs = { url: t.url, origin: t.origin, scheme: t.scheme, local: t.local, now: Date.now(), unpaid: d.unpaid.map(fixResp) }
    if (d.jwks !== undefined && d.jwks !== null) {
      if (!isObj(d.jwks) || (d.jwks.explicit !== undefined && typeof d.jwks.explicit !== 'boolean')) stop('"jwks" must look like {"explicit":false,"resp":{...a saved response...}}')
      obs.jwks = { explicit: d.jwks.explicit === true, resp: fixResp(d.jwks.resp) }
    }
    for (const k of ['head', 'garbage', 'forged']) if (d[k] !== undefined && d[k] !== null) obs[k] = fixResp(d[k])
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
    obs = await collect(t, { active: flag('--active'), jwksUrl, jwksExplicit: !!jwksUrl, allowPrivate: flag('--allow-private-address') })
  }

  const { results, info } = evaluate(obs, cfg)
  const date = new Date().toISOString().slice(0, 10)
  const doc = { tool: 'agentic-commerce-check seller self-check', version: VERSION, date, target: t.url, summary: summarise(results), results, info }
  if (jsonFile === '-') console.log(JSON.stringify(doc, null, 1))
  else {
    console.log(formatReport({ target: t.url, results, info, date, version: VERSION }))
    if (jsonFile) {
      // opnieuw controleren vlak voor het schrijven (het bestand kan intussen veranderd zijn), dan eerst naar een tijdelijk bestand en hernoemen: een mislukte schrijfactie laat nooit een half bestand achter
      const f = jsonDoelFout(jsonFile)
      if (f) stop(f)
      const tmp = `${jsonFile}.tmp-${process.pid}`
      try { fs.writeFileSync(tmp, JSON.stringify(doc, null, 1) + '\n', { flag: 'wx' }); fs.renameSync(tmp, jsonFile) } catch (e) {
        try { fs.rmSync(tmp, { force: true }) } catch { /* niets te ruimen */ }
        stop(`the result could not be written to ${jsonFile} (${e && e.code || 'error'})`)
      }
    }
  }
  process.exit(summarise(results).FAIL ? 1 : 0)
}

try { await main() } catch (e) { stop(`unexpected error, nothing more was done: ${clean(e && e.message || e, 120)}`) }
