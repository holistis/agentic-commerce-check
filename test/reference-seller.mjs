// Tegenproef tegen vals alarm: een echte verkoper, gebouwd met de gepubliceerde AWS-SDK (@aws/fiat-extension-for-x402 plus @x402/core en @x402/express op express), moet door de zelfcontrole komen zonder FAIL.
// De nep-verkoper bewijst dat fouten gevangen worden; deze proef bewijst dat een correcte verkoper niet ten onrechte wordt afgekeurd.
// Gebruik: AWS_SELLER_DEPS=<map met node_modules waarin die vier pakketten staan> node test/reference-seller.mjs   (alleen op 127.0.0.1, met een wegwerpsleutel)
import fs from 'node:fs'
import path from 'node:path'
import { generateKeyPairSync } from 'node:crypto'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { collect } from '../lib/sellernet.mjs'
import { evaluate, summarise } from '../lib/sellercheck.mjs'

const DEPS = process.env.AWS_SELLER_DEPS
if (!DEPS) { console.log('STOP: zet AWS_SELLER_DEPS op een map met node_modules'); process.exit(2) }
// importeert de ESM-ingang van een pakket volgens zijn exports-tabel, zodat alle pakketten dezelfde kopie van @x402/core delen
async function imp(pkg, sub = '.') {
  const dir = path.join(DEPS, 'node_modules', pkg)
  const j = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))
  return import(pathToFileURL(path.join(dir, j.exports ? j.exports[sub].import.default : j.main || 'index.js')).href)
}
const express = (await imp('express')).default
const aws = await imp('@aws/fiat-extension-for-x402')
const { x402Facilitator } = await imp('@x402/core', './facilitator')
const { x402ResourceServer } = await imp('@x402/core', './server')
const { paymentMiddleware } = await imp('@x402/express')
const versions = Object.fromEntries(['@aws/fiat-extension-for-x402', '@x402/core', '@x402/express', 'express'].map((p) => [p, JSON.parse(fs.readFileSync(path.join(DEPS, 'node_modules', p, 'package.json'), 'utf8')).version]))

const app = express()
const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)) })
const origin = `http://127.0.0.1:${server.address().port}`
const pem = generateKeyPairSync('ec', { namedCurve: 'P-384' }).privateKey.export({ type: 'pkcs8', format: 'pem' })
const signer = aws.LocalQuoteSigner.fromPem(pem, { kid: 'reference-key-1', serviceUrl: origin })
const jwks = aws.jwksDocument(signer.publicJwk)
// de sleutels van de betaaldienst komen hier uit een lege lokale lijst: het vervalste token kan dan nooit slagen en de proef blijft zonder internet
const verifier = new aws.AgenticCommerceVerifier({ sellerKeyResolver: { type: 'jwks', jwksUrl: origin }, paymentTokenJwksUrl: origin })
const facilitator = new x402Facilitator().register('aws:base', new aws.ExactAgenticCommerceFacilitatorScheme({ verifier }))
const rs = aws.registerExactAgenticCommerceServer(new x402ResourceServer(new aws.InProcessFacilitatorClient(facilitator)), { signer })
const payments = paymentMiddleware({ 'GET /weather': { accepts: { scheme: 'exact', network: 'aws:base', payTo: 'prod-reference123', price: '$0.01', extra: { description: 'Current weather' } }, description: 'Current weather' } }, rs)
app.get('/.well-known/jwks.json', (_q, res) => { res.json(jwks) })
app.head('/weather', (_q, res) => { res.set('Allow', 'GET').sendStatus(405) })
app.use((q, res, next) => { payments(q, res, next).catch(next) })
app.get('/weather', (_q, res) => { res.json({ temperatureF: 58 }) })

let code = 1
try {
  const obs = await collect(`${origin}/weather`, { active: true, gapMs: 0 })
  const { results, info } = evaluate(obs, { productId: 'prod-reference123' })
  for (const r of results) console.log(`${r.status.padEnd(4)} ${r.id}  ${r.message}`)
  const n = summarise(results)
  console.log(`\nVersions: ${JSON.stringify(versions)}\nFAIL ${n.FAIL} | WARN ${n.WARN} | PASS ${n.PASS} | SKIP ${n.SKIP} | reason given for the forged payment: ${info.forgedReason}`)
  const st = Object.fromEntries(results.map((r) => [r.id, r.status]))
  code = n.FAIL === 0 && n.WARN === 0 && st.Q15 === 'PASS' && st.A01 === 'PASS' && st.A02 === 'PASS' && st.A03 === 'PASS' ? 0 : 1
  const uitslag = { sdk: versions['@aws/fiat-extension-for-x402'], core: versions['@x402/core'], middleware: versions['@x402/express'], express: versions.express, fail: n.FAIL, warn: n.WARN, pass: n.PASS, skip: n.SKIP }
  const bewijs = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'evidence', 'reference-seller.json')
  if (process.argv.includes('--write')) { if (code === 0) { fs.writeFileSync(bewijs, JSON.stringify(uitslag, null, 1) + '\n'); console.log('bewijs geschreven:', bewijs) } }
  else if (!process.argv.includes('--no-evidence') && fs.existsSync(bewijs) && JSON.stringify(JSON.parse(fs.readFileSync(bewijs, 'utf8'))) !== JSON.stringify(uitslag)) { console.log('ROOD: de uitslag verschilt van evidence/reference-seller.json', JSON.stringify(uitslag)); code = 1 }
  console.log(code === 0 ? 'REFERENCE SELLER: no FAIL, quote signature verified, all three refusal probes passed' : 'REFERENCE SELLER: the self-check disagrees with the AWS SDK seller, look at the lines above')
} finally { server.closeAllConnections?.(); server.close() }
process.exit(code)
