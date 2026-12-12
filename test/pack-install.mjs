// Kale-installatieproef: bouwt het pakket zoals een gebruiker het zou krijgen (npm pack), installeert het in een lege map en draait daar de zelftest en de MCP-server.
// Zo wordt wat een echte gebruiker installeert vergeleken met wat de werkmap zegt: een bestand dat vergeten is in "files" valt hier op, niet bij de eerste gebruiker.
// Gebruik: node test/pack-install.mjs   (exitcode 1 bij een verschil; publiceert niets)
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { FAULTS } from '../lib/mockseller.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(new URL(import.meta.url))), '..')
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pack-install-'))
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
let fouten = 0
const fout = (m) => { console.log('FOUT:', m); fouten++ }
const klaar = () => { fs.rmSync(TMP, { recursive: true, force: true }); console.log(fouten ? `\nROOD: ${fouten} verschil(len)` : '\nGROEN: het pakket installeert schoon en draait'); process.exit(fouten ? 1 : 0) }
const run = (cmd, args, opt = {}) => spawnSync(cmd, args, { encoding: 'utf8', shell: process.platform === 'win32' && cmd === npm, ...opt })

const pack = run(npm, ['pack', '--json', '--pack-destination', TMP], { cwd: ROOT })
if (pack.status !== 0) { fout('npm pack mislukt: ' + String(pack.stderr).slice(0, 300)); klaar() }
const info = JSON.parse(pack.stdout)[0]
const bestanden = info.files.map((f) => f.path)
console.log(`pakket ${info.filename}: ${bestanden.length} bestanden, ${info.size} bytes`)
for (const f of bestanden) if (/(^|\/)(test|tests|evidence|tracker|aws-lokaal|vectors|\.github)(\/|$)|\.env|\.pem|\.key|\.log$|node_modules/i.test(f)) fout(`${f} hoort niet in het pakket`)
for (const f of ['package.json', 'README.md', 'LICENSE', 'tools/seller-check.mjs', 'tools/mcp-server.mjs', 'lib/guardnet.mjs', 'lib/diagnose.mjs', 'skills/agentic-commerce-check/SKILL.md']) if (!bestanden.includes(f)) fout(`${f} ontbreekt in het pakket`)

const dir = path.join(TMP, 'schoon')
fs.mkdirSync(dir)
fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"schone-proef","version":"1.0.0","private":true}')
const inst = run(npm, ['install', path.join(TMP, info.filename), '--ignore-scripts', '--no-audit', '--no-fund', '--loglevel=error'], { cwd: dir })
if (inst.status !== 0) { fout('npm install mislukt: ' + String(inst.stderr).slice(0, 300)); klaar() }
const pad = path.join(dir, 'node_modules', pkg.name)
if (!fs.existsSync(path.join(pad, 'tools', 'seller-check.mjs'))) { fout('het pakket is niet geinstalleerd'); klaar() }
const deps = fs.readdirSync(path.join(dir, 'node_modules')).filter((x) => x !== pkg.name && !x.startsWith('.'))
if (deps.length) fout(`het pakket haalt onverwachte pakketten binnen: ${deps.join(', ')}`)

const zelf = run(process.execPath, [path.join(pad, 'tools', 'seller-check.mjs'), '--self-test'], { cwd: dir })
const verwacht = `SELF-TEST OK: ${FAULTS.length} planted faults and correct sellers behave as expected`
if (zelf.status !== 0 || !String(zelf.stdout).includes(verwacht)) fout(`de zelftest in de schone installatie gaf niet "${verwacht}" (exit ${zelf.status}): ${String(zelf.stdout).split('\n').slice(-3).join(' | ')}`)
else console.log(`zelftest in de schone installatie: ${FAULTS.length} gevallen groen`)

const hulp = run(process.execPath, [path.join(pad, 'tools', 'seller-check.mjs'), '--help'], { cwd: dir })
if (!/--allow-private-address/.test(hulp.stdout) || !/--json -/.test(hulp.stdout)) fout('de hulp in de schone installatie noemt de nieuwe opties niet')
const inst2 = JSON.parse(fs.readFileSync(path.join(pad, 'package.json'), 'utf8'))
if (inst2.version !== pkg.version) fout('de versie in het pakket wijkt af')
const net = run(process.execPath, [path.join(pad, 'tools', 'seller-check.mjs'), '--url', 'https://example.invalid/x'], { cwd: dir })
if (net.status !== 2) fout('zonder toestemming moet de opdrachtregel stoppen met code 2')

// de MCP-server uit de schone installatie
const mcp = await new Promise((resolve) => {
  const p = spawn(process.execPath, [path.join(pad, 'tools', 'mcp-server.mjs')], { cwd: dir, stdio: ['pipe', 'pipe', 'pipe'] })
  let out = ''
  p.stdout.on('data', (d) => { out += d })
  p.on('close', (code) => resolve({ code, out }))
  p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } }) + '\n')
  p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) + '\n')
  p.stdin.end()
})
try {
  const regels = mcp.out.trim().split('\n').map((l) => JSON.parse(l))
  if (mcp.code !== 0 || regels.length !== 2 || regels[0].result.serverInfo.name !== 'agentic-commerce-check' || regels[1].result.tools[0].name !== 'check_seller') fout('de MCP-server uit de schone installatie antwoordt niet zoals verwacht')
  else console.log('MCP-server uit de schone installatie: initialize en tools/list kloppen')
} catch (e) { fout('de MCP-server schreef iets anders dan JSON: ' + String(mcp.out).slice(0, 120)) }

// de snelkoppelingen die npm voor de bin-regels maakt moeten naar bestaande bestanden wijzen
for (const b of Object.keys(pkg.bin)) {
  const link = path.join(dir, 'node_modules', '.bin', process.platform === 'win32' ? b + '.cmd' : b)
  if (!fs.existsSync(link)) fout(`de bin-snelkoppeling ${b} ontbreekt`)
}
klaar()
