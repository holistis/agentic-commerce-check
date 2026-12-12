// Tweede tegenproef tegen vals alarm: een echte verkoper gebouwd met de gepubliceerde Python-SDK van AWS (fiat-extension-for-x402 met x402 op FastAPI) moet door de zelfcontrole komen zonder FAIL of WARN.
// Samen met test/reference-seller.mjs (TypeScript-SDK) bewijst dit dat de regels niet alleen op een van de twee SDK's passen.
// Gebruik: AWS_SELLER_PY=<python.exe met fiat-extension-for-x402, x402[fastapi] en uvicorn> node test/reference-seller-py.mjs [--write] [--no-evidence]   (alleen op 127.0.0.1, met een wegwerpsleutel)
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { collect } from '../lib/sellernet.mjs'
import { evaluate, summarise } from '../lib/sellercheck.mjs'

const PY = process.env.AWS_SELLER_PY
if (!PY) { console.log('STOP: zet AWS_SELLER_PY op de python met de SDK en FastAPI'); process.exit(2) }
const HERE = path.dirname(fileURLToPath(import.meta.url))
const port = await new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)) }) })
const child = spawn(PY, ['-I', path.join(HERE, 'reference-seller.py'), String(port)], { stdio: ['ignore', 'pipe', 'pipe'] })
let out = '', err = ''
child.stdout.on('data', (d) => { out += d }); child.stderr.on('data', (d) => { err += d })
const stop = () => { try { child.kill() } catch { /* al gestopt */ } }
process.on('exit', stop)
let code = 1
try {
  const origin = `http://127.0.0.1:${port}`
  let klaar = false
  for (let i = 0; i < 80 && !klaar; i++) {
    await new Promise((r) => setTimeout(r, 250))
    if (child.exitCode !== null) throw new Error('de Python-verkoper stopte: ' + err.slice(-400))
    try { klaar = (await fetch(origin + '/.well-known/jwks.json')).status === 200 } catch { /* nog niet klaar */ }
  }
  if (!klaar) throw new Error('de Python-verkoper werd niet klaar: ' + err.slice(-400))
  const ready = out.split('\n').find((l) => l.startsWith('READY '))
  const versions = ready ? JSON.parse(ready.slice(6)) : {}
  const obs = await collect(`${origin}/weather`, { active: true, gapMs: 0 })
  const { results, info } = evaluate(obs, { productId: 'prod-reference123' })
  for (const r of results) console.log(`${r.status.padEnd(4)} ${r.id}  ${r.message}`)
  const n = summarise(results)
  console.log(`\nVersions: ${JSON.stringify(versions)}\nFAIL ${n.FAIL} | WARN ${n.WARN} | PASS ${n.PASS} | SKIP ${n.SKIP} | reason given for the forged payment: ${info.forgedReason}`)
  const st = Object.fromEntries(results.map((r) => [r.id, r.status]))
  console.log('known failures:', info.diagnosis.map((d) => `${d.id} ${d.state}`).join(' | '))
  const diagGoed = info.diagnosis.every((d) => d.state !== 'INDICATED')
  code = n.FAIL === 0 && n.WARN === 0 && st.Q15 === 'PASS' && st.A01 === 'PASS' && st.A02 === 'PASS' && st.A03 === 'PASS' && diagGoed ? 0 : 1
  const uitslag = { sdk: versions['fiat-extension-for-x402'], x402: versions.x402, fastapi: versions.fastapi, uvicorn: versions.uvicorn, fail: n.FAIL, warn: n.WARN, pass: n.PASS, skip: n.SKIP }
  const bewijs = path.join(HERE, '..', 'evidence', 'reference-seller-py.json')
  if (process.argv.includes('--write')) { if (code === 0) { fs.writeFileSync(bewijs, JSON.stringify(uitslag, null, 1) + '\n'); console.log('bewijs geschreven:', bewijs) } }
  else if (!process.argv.includes('--no-evidence') && fs.existsSync(bewijs) && JSON.stringify(JSON.parse(fs.readFileSync(bewijs, 'utf8'))) !== JSON.stringify(uitslag)) { console.log('ROOD: de uitslag verschilt van evidence/reference-seller-py.json', JSON.stringify(uitslag)); code = 1 }
  console.log(code === 0 ? 'REFERENCE SELLER (Python SDK): no FAIL, quote signature verified, all three refusal probes passed' : 'REFERENCE SELLER (Python SDK): the self-check disagrees with the AWS SDK seller, look at the lines above')
} catch (e) { console.log('FOUT:', e.message) } finally { stop() }
process.exit(code)
