// Mutatiematrix: haalt of verandert per keer een regel uit lib/verify.mjs en draait (1) alleen de AWS-voorbeelden en (2) de AWS-voorbeelden plus onze gap-vectoren.
// Per mutatie: GEVANGEN-AWS (de AWS-voorbeelden merken het), GEVANGEN-GAP (alleen onze gap-vectoren merken het), OVERLEEFT (niemand merkt het: gelijkwaardige variant of een gat in beide sets).
// Gebruik: AWS_FIXTURES=<map met de AWS-bestanden> node test/mutatie.mjs
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const ROOT = path.resolve(path.dirname(fileURLToPath(new URL(import.meta.url))), '..')
const TMP = process.env.MUT_TMP || path.join(ROOT, '..', 'x402-mutatie-tmp')
if (!/mutatie/i.test(path.basename(TMP)) || path.resolve(TMP) === ROOT) { console.log('STOP: MUT_TMP moet een eigen wegwerpmap zijn waarvan de naam mutatie bevat (hij wordt gewist)'); process.exit(2) }
if (process.env.AWS_FIXTURES) process.env.AWS_FIXTURES = path.resolve(process.env.AWS_FIXTURES)  // de proeven draaien in een andere map: een relatief pad zou daar niets vinden
const bron = fs.readFileSync(path.join(ROOT, 'lib', 'verify.mjs'), 'utf8')

const M = [
  ['betaaltoken: exp gelijk aan nu wordt verlopen', "c.exp < now", "c.exp <= now"],
  ['betaaltoken: exp hoeft geen geheel getal te zijn', "!Number.isInteger(c.exp) || ", ""],
  ['betaaltoken: iat als cijfer-tekst niet meer toegestaan', "/^[0-9]+$/.test(v)", "false"],
  ['betaaltoken: iat in de toekomst', "if (iat > now) return bad(", "if (iat > now + 7200) return bad("],
  ['betaaltoken: kid mag ontbreken', "if (!pt.header.kid) return bad('invalid_payment', 'Payment token signature invalid: Payment token has no kid')", ""],
  ['betaaltoken: uitgever (iss) niet gecontroleerd', "if (c.iss !== paymentTokenIssuer) return bad('invalid_payment', 'Payment token issuer is not the payment service')", ""],
  ['betaaltoken: publiek (aud) niet gecontroleerd', "if (typeof c.aud !== 'string' || c.aud !== qc.iss) return bad('invalid_payment', 'Payment token audience is not the quote issuer')", ""],
  ['betaaltoken: payment_id mag ontbreken', "if (typeof c.payment_id !== 'string' || c.payment_id === '') return bad('invalid_payment', 'Missing payment_id in payment token')", ""],
  ['betaaltoken: handtekening niet gecontroleerd', "if (e1) return bad('invalid_payment', 'Payment token signature invalid: ' + e1)", ""],
  ['quote: handtekening niet gecontroleerd', "if (e2) return bad('invalid_quote', 'Quote token signature invalid: ' + e2)", ""],
  ['quote: nbf niet gecontroleerd', "if (qc.nbf !== undefined && !(readInt(qc.nbf) !== null && readInt(qc.nbf) <= now)) return bad('invalid_quote', 'Quote token signature invalid: The token is not yet valid (nbf)')", ""],
  ['quote: iat in de toekomst niet gecontroleerd', "if (qc.iat !== undefined && !(readInt(qc.iat) !== null && readInt(qc.iat) <= now)) return bad('invalid_quote', 'Quote token signature invalid: The token is not yet valid (iat)')", ""],
  ['quote: verlopen (exp) niet gecontroleerd', "if (!Number.isInteger(qc.exp) || qc.exp < now) return bad('quote_expired', 'Quote token expired')", ""],
  ['quote: schema en netwerk niet gecontroleerd', "if (!requirements.scheme || !requirements.network || qc.scheme !== requirements.scheme || qc.network !== requirements.network) return bad('invalid_quote', 'Quote is for a different scheme or network')", ""],
  ['quote: betaaltoken hoeft deze quote niet te dragen', "if (c.quote_token !== quoteToken) return bad('invalid_quote', 'Payment token does not carry this quote')", ""],
  ['bedrag: los vergelijken (0.1 gelijk aan 0.10)', "qc.price.amount !== requirements.amount", "Number(qc.price.amount) !== Number(requirements.amount)"],
  ['bedrag: munteenheid niet vergeleken', "|| 'iso4217:' + qc.price.currency !== requirements.asset", ""],
  ['sleutel: curve hoeft niet bij het algoritme te passen', " || jwk.crv !== a.crv", ""],
  ['sleutel: jwk-alg hoeft niet bij het token te passen', "if (jwk.alg && jwk.alg !== jwt.header.alg) return 'key alg does not match the token alg'", ""],
  ['sleutel: lengte van de handtekening niet gecontroleerd', "if (jwt.signature.length !== raw) return 'signature has the wrong length'", ""],
  ['dpop: speling 5 wordt 6 seconden', "export const DPOP_LEEWAY = 5", "export const DPOP_LEEWAY = 6"],
  ['dpop: ath niet gecontroleerd', "if (c.ath !== ath) throw new JwtError('DPoP proof ath mismatch')", ""],
  ['dpop: handtekening niet gecontroleerd', "if (e) throw new JwtError('DPoP proof signature invalid: ' + e)", ""],
  ['dpop: typ hoeft niet dpop+jwt', "if (typeof p.header.typ !== 'string' || p.header.typ.toLowerCase() !== 'dpop+jwt') throw new JwtError('DPoP proof typ must be dpop+jwt (RFC 7515 4.1.9: compared case-insensitively)')", ""],
  ['dpop: jti mag ontbreken', "if (typeof c.jti !== 'string' || c.jti === '') throw new JwtError('DPoP proof needs a jti')", ""],
  ['dpop: embedded sleutel mag privaat zijn', "|| 'd' in p.header.jwk", ""],
  ['dpop: iat mag een tekst zijn', "if (!Number.isInteger(c.iat)) throw new JwtError('DPoP proof needs an integer iat')", ""],
  ['dpop: htm niet gecontroleerd', "if (c.htm !== htm) throw", "if (false) throw"],
  ['nonce-opslag: bewaartijd een seconde korter', "c.iat + maxAge + DPOP_LEEWAY + 1", "c.iat + maxAge + DPOP_LEEWAY"],
  ['prijs: negen decimalen toegestaan', "if (dec > 8)", "if (dec > 9)"],
  ['duimafdruk: verkeerde volgorde van leden', "['crv', 'kty', 'x', 'y']", "['kty', 'crv', 'x', 'y']"],
]

const kopieer = (src, dst) => { fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.copyFileSync(src, dst) }
function bouwTmp(libTekst) {
  fs.rmSync(TMP, { recursive: true, force: true })
  fs.mkdirSync(path.join(TMP, 'lib'), { recursive: true })
  fs.writeFileSync(path.join(TMP, 'package.json'), '{"type":"module"}')
  fs.writeFileSync(path.join(TMP, 'lib', 'verify.mjs'), libTekst)
  for (const f of ['lib/testkit.mjs', 'test/aws-fixtures.mjs', 'test/gaps.mjs', 'vectors/gap-vectors.json']) kopieer(path.join(ROOT, f), path.join(TMP, f))
}
const draai = (script) => spawnSync(process.execPath, [script], { cwd: TMP, env: { ...process.env }, encoding: 'utf8' }).status

bouwTmp(bron)
if (draai('test/aws-fixtures.mjs') !== 0 || draai('test/gaps.mjs') !== 0) { console.log('STOP: de ongewijzigde kopie is niet groen (controleer AWS_FIXTURES); een rode basis laat elke mutatie gevangen lijken'); fs.rmSync(TMP, { recursive: true, force: true }); process.exit(2) }
let aws = 0, gap = 0
const overleeft = []
for (const [naam, zoek, vervang] of M) {
  if (!bron.includes(zoek)) { console.log('FOUT in de mutatielijst: tekst niet gevonden voor', naam); process.exit(2) }
  bouwTmp(bron.replace(zoek, vervang))
  const a = draai('test/aws-fixtures.mjs') !== 0
  const g = draai('test/gaps.mjs') !== 0
  if (a) aws++
  else if (g) gap++
  else overleeft.push(naam)
  console.log((a ? 'GEVANGEN-AWS ' : g ? 'GEVANGEN-GAP ' : 'OVERLEEFT    ') + naam)
}
bouwTmp(bron)
const schoon = draai('test/aws-fixtures.mjs') === 0 && draai('test/gaps.mjs') === 0
fs.rmSync(TMP, { recursive: true, force: true })
console.log(`\nONGEWIJZIGD: ${schoon ? 'groen (goed)' : 'ROOD (fout in de proef zelf)'}`)
console.log(`MATRIX: ${M.length} mutaties | gevangen door de AWS-voorbeelden alleen: ${aws} | extra gevangen door onze gap-vectoren: ${gap} | overleven beide: ${overleeft.length}`)
if (overleeft.length) console.log('OVERLEVERS:', overleeft.join(' | '))
fs.writeFileSync(path.join(ROOT, 'mutatie-uitkomst.json'), JSON.stringify({ totaal: M.length, gevangenAws: aws, extraGevangenGap: gap, overleeft }, null, 1))
process.exit(schoon ? 0 : 1)
