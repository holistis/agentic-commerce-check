// Leest de twee kleine bestanden die de meetstap van de wekelijkse driftcontrole maakte (exit.txt en versions.json) en maakt daar een vaste tekst voor een melding van.
// Deze stap draait GEEN code van derden en neemt geen tekst uit de meting over: alleen '0' of '1' en vier versienummers die aan een strikt patroon moeten voldoen, anders stopt hij met code 2.
// Gebruik: node tools/drift.mjs <map met exit.txt en versions.json>   (schrijft body.md in die map en, als GITHUB_OUTPUT bestaat, status=pass|fail)
import fs from 'node:fs'
import path from 'node:path'

const PAKKETTEN = ['@aws/fiat-extension-for-x402', '@x402/core', '@x402/express', 'express']
const VERSIE = /^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}(-[0-9A-Za-z.]{1,30})?$/
const stop = (m) => { console.error('STOP:', m); process.exit(2) }
const dir = process.argv[2]
if (!dir) stop('usage: node tools/drift.mjs <folder>')
const lees = (f, max) => {
  const p = path.join(dir, f)
  let st
  try { st = fs.statSync(p) } catch { stop(`${f} is missing`) }
  if (!st.isFile() || st.size > max) stop(`${f} is not a small file`)
  return fs.readFileSync(p, 'utf8')
}
const exit = lees('exit.txt', 8).trim()
if (exit !== '0' && exit !== '1') stop('exit.txt must hold 0 or 1')
let v
try { v = JSON.parse(lees('versions.json', 1024)) } catch { stop('versions.json is not JSON') }
if (v === null || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).sort().join('|') !== [...PAKKETTEN].sort().join('|')) stop('versions.json must hold exactly the four packages')
for (const p of PAKKETTEN) if (typeof v[p] !== 'string' || !VERSIE.test(v[p])) stop(`the version of ${p} does not look like a version`)
// de pakketnamen staan tussen backticks: een naam met een apenstaartje mag niemand een melding sturen
const lijst = PAKKETTEN.map((p) => `\`${p}\` ${v[p]}`).join(', ')
const status = exit === '0' ? 'pass' : 'fail'
const body = status === 'fail'
  ? `The weekly drift check found that the seller self-check no longer passes a seller built with the latest published AWS SDK packages.\n\nPackages: ${lijst}.\n\nEither the AWS SDK changed what it sends, or a rule of the self-check is too strict. Run the check by hand: install these packages in a folder, then \`AWS_SELLER_DEPS=<folder> node test/reference-seller.mjs --no-evidence\`, read the lines that are not PASS, and decide which side is right against the AWS documentation. Until that is done the numbers in the README about the reference seller describe an older SDK release.\n`
  : `The weekly drift check passed again: a seller built with the latest published AWS SDK packages gets no FAIL and no WARN from the self-check.\n\nPackages: ${lijst}.\n`
fs.writeFileSync(path.join(dir, 'body.md'), body)
if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `status=${status}\n`)
console.log(`drift check: ${status} (${lijst})`)
