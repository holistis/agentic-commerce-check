// Beoordeelt wat van buiten te zien is aan een verkoper van AWS Marketplace Agentic Commerce (x402, exact-schema): het 402-antwoord, de quote, de sleutelset en een paar weigerproeven.
// Zuivere functie: krijgt waarnemingen, geeft uitslagen. Doet zelf geen netwerkverkeer (zie lib/sellernet.mjs). Elke regel is een aparte ck(...)-regel zodat test/seller-mutatie.mjs hem kan verzwakken.
// Dit is een zelfcontrole voor de eigenaar vóór indiening, geen certificering en geen goedkeuring van AWS.
import { createPublicKey, verify as cverify } from 'node:crypto'
import { parseJwt } from './verify.mjs'
import { diagnose } from './diagnose.mjs'

export const SENTINEL_PAY_TO = 'urn:x402:agentic-commerce:see-quote'
export const ALLOWED_ALG = ['RS256', 'ES256', 'ES384', 'ES512']
const EC = { ES256: ['P-256', 'sha256', 64], ES384: ['P-384', 'sha384', 96], ES512: ['P-521', 'sha512', 132] }
const PRIVATE_JWK_FIELDS = ['d', 'p', 'q', 'dp', 'dq', 'qi', 'k', 'oth']
const SRC_README = 'AWS SDK README'
const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x)
// alles wat de verkoper ons stuurt is vijandige tekst: geen stuurtekens naar het scherm of het rapport
// alleen tekst en getallen worden getoond; een object, lijst of vreemd type wordt een vaste aanduiding (String() op zo'n waarde kan een uitzondering geven), en elke waarde wordt kort gehouden
const plat = (s) => (typeof s === 'string' ? s : s === null ? 'null' : ['number', 'boolean', 'bigint', 'undefined'].includes(typeof s) ? String(s) : `[${Array.isArray(s) ? 'list' : typeof s}]`)
const js = (x) => { try { return JSON.stringify(x) } catch { return '[unreadable]' } }
export const clean = (s, n = 60) => plat(s).replace(/[^\x20-\x7e]/g, '?').slice(0, n)

function readRequired(resp) {
  const h = resp.headers['payment-required']
  if (h !== undefined) {
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(h)) return { err: 'PAYMENT-REQUIRED header is not base64' }
    try {
      const d = JSON.parse(Buffer.from(h, 'base64').toString('utf8'))
      return isObj(d) ? { doc: d, via: 'header' } : { err: 'PAYMENT-REQUIRED header is not a JSON object' }
    } catch { return { err: 'PAYMENT-REQUIRED header is not JSON' } }
  }
  try {
    const d = JSON.parse(resp.body)
    if (isObj(d) && Array.isArray(d.accepts)) return { doc: d, via: 'body' }
  } catch { /* geen JSON */ }
  return { err: 'no PAYMENT-REQUIRED header and no JSON body with an accepts list' }
}

// alle entries die de koper kan kiezen: een tweede entry met dezelfde kenmerken moet net zo goed kloppen als de eerste
const pickEntries = (doc) => (Array.isArray(doc.accepts) ? doc.accepts.filter((e) => isObj(e) && e.scheme === 'exact' && e.network === 'aws:base') : [])

const rsaBits = (n) => {
  if (typeof n !== 'string') return 0
  const b = Buffer.from(n, 'base64url')
  let i = 0
  while (i < b.length && b[i] === 0) i++
  return i === b.length ? 0 : (b.length - i - 1) * 8 + (32 - Math.clz32(b[i]))
}
const publicPart = (jwk) => { const o = {}; for (const f of ['kty', 'crv', 'x', 'y', 'n', 'e']) if (jwk[f] !== undefined) o[f] = jwk[f]; return o }
const algForKey = (k) => (k.kty === 'EC' ? { 'P-256': 'ES256', 'P-384': 'ES384', 'P-521': 'ES512' }[k.crv] : k.kty === 'RSA' ? 'RS256' : undefined)

// geeft null als de handtekening klopt, anders een korte reden. Sleuteltype en algoritme moeten bij elkaar passen (geen alg-verwarring).
function verifyJws(jwt, jwk) {
  const alg = jwt.header.alg
  if (!isObj(jwk)) return 'no key'
  if (jwk.alg && jwk.alg !== alg) return 'key alg does not match the token alg'
  let key
  try { key = createPublicKey({ key: publicPart(jwk), format: 'jwk' }) } catch { return 'key is not a valid public key' }
  const data = Buffer.from(jwt.signingInput)
  if (Object.hasOwn(EC, alg)) {
    const [crv, hash, len] = EC[alg]
    if (jwk.kty !== 'EC' || jwk.crv !== crv) return 'key does not match the algorithm'
    if (jwt.signature.length !== len) return 'signature has the wrong length'
    return cverify(hash, data, { key, dsaEncoding: 'ieee-p1363' }, jwt.signature) ? null : 'signature does not verify'
  }
  if (alg === 'RS256') {
    if (jwk.kty !== 'RSA') return 'key does not match the algorithm'
    if (rsaBits(jwk.n) < 2048) return 'RSA key is shorter than 2048 bits'
    return cverify('sha256', data, key, jwt.signature) ? null : 'signature does not verify'
  }
  return 'unsupported algorithm'
}

// een antwoord van de verkoper in een vaste, veilige vorm: de beoordeling hoeft dan nooit te raden of een veld er is en welk type het heeft
const NO_ANSWER = (why) => ({ status: 0, headers: {}, body: '', error: why })
export function cleanResp(r) {
  if (!isObj(r)) return NO_ANSWER('no usable response')
  const headers = {}
  if (isObj(r.headers)) for (const [k, v] of Object.entries(r.headers)) if (typeof v === 'string') headers[String(k).toLowerCase()] = v
  // een echte HTTP-status ligt tussen 100 en 599; status 0 betekent: geen antwoord, en dan hoort er altijd een fout bij
  const status = Number.isInteger(r.status) && r.status >= 100 && r.status <= 599 ? r.status : 0
  const out = { status, headers, body: typeof r.body === 'string' ? r.body : '' }
  if (typeof r.error === 'string') out.error = r.error
  else if (status === 0) out.error = 'no usable response'
  return out
}
function cleanObs(o) {
  const x = isObj(o) ? o : {}
  const out = {
    url: typeof x.url === 'string' ? x.url : '', origin: typeof x.origin === 'string' ? x.origin : '', scheme: typeof x.scheme === 'string' ? x.scheme : '',
    local: x.local === true, now: Number.isFinite(x.now) ? x.now : Date.now(), unpaid: Array.isArray(x.unpaid) ? x.unpaid.slice(0, 2).map(cleanResp) : [],
  }
  if (isObj(x.jwks) && x.jwks.resp !== undefined) out.jwks = { explicit: x.jwks.explicit === true, resp: cleanResp(x.jwks.resp) }
  for (const k of ['head', 'garbage', 'forged']) if (x[k] !== undefined && x[k] !== null) out[k] = cleanResp(x[k])
  return out
}

function evaluateInner(rawObs, cfg = {}) {
  const obs = cleanObs(rawObs)
  if (!isObj(cfg)) cfg = {}
  const rows = new Map()
  const info = {}
  let tag = ''
  // een regel kan voor meer dan een entry gelden: de eerste afwijking telt, de rest wordt niet overschreven
  const ck = (id, level, ok, rule, got, src) => {
    const cur = rows.get(id)
    if (cur && (cur.status !== 'PASS' || ok)) return
    rows.set(id, { id, status: ok ? 'PASS' : level, message: ok ? rule : `${rule} (got: ${clean(got)})${tag}`, source: src || '' })
  }
  const skip = (id, why) => { if (!rows.has(id)) rows.set(id, { id, status: 'SKIP', message: why, source: '' }) }

  // A: weigerproeven (alleen met --active). Ze worden ook beoordeeld als de eisen van de verkoper onleesbaar zijn: de HEAD-proef en de proef met een rommel-kop hebben die eisen niet nodig.
  let probesGedaan = false
  const probes = () => {
    if (probesGedaan) return
    probesGedaan = true
    // als het eerste verzoek zonder antwoord bleef is er niets verder gestuurd, en dat moet er ook zo staan (niet 'run with --active')
    const nietGestuurd = obs.unpaid[0] && obs.unpaid[0].error ? 'not sent: the seller gave no answer to the first request' : 'run with --active'
    // een geweigerde betaling hoort een 402 te krijgen (README, Failure reasons): 2xx of 3xx laat de aanvraag door, 5xx is een foutafhandeling die faalt, een andere 4xx is geweigerd maar niet zoals beschreven
    const verdict = (r) => (r.status === 402 ? 'PASS' : r.status < 400 || r.status >= 500 ? 'FAIL' : 'WARN')
    if (!obs.head) skip('A01', nietGestuurd)
    else if (obs.head.error) ck('A01', 'WARN', false, 'HEAD on the paid route gets an answer', obs.head.error)
    else ck('A01', 'FAIL', obs.head.status < 200 || obs.head.status >= 300, 'HEAD on the paid route is refused or priced (not 2xx)', obs.head.status, SRC_README + ', Routes (HEAD)')
    if (!obs.garbage) skip('A02', nietGestuurd)
    else if (obs.garbage.error) ck('A02', 'WARN', false, 'a garbage PAYMENT-SIGNATURE header gets an answer', obs.garbage.error)
    else ck('A02', verdict(obs.garbage), verdict(obs.garbage) === 'PASS', 'a garbage PAYMENT-SIGNATURE header is answered with 402 and never lets the request through', obs.garbage.status, SRC_README + ', Failure reasons')
    if (!obs.forged) skip('A03', obs.head ? 'no readable requirements to build the test payment from' : nietGestuurd)
    else if (obs.forged.error) ck('A03', 'WARN', false, 'a payment token signed by a throwaway key gets an answer', obs.forged.error)
    else ck('A03', verdict(obs.forged), verdict(obs.forged) === 'PASS', 'a payment token signed by a throwaway key is answered with 402 and never lets the request through', obs.forged.status, SRC_README + ', Failure reasons')
    if (obs.forged && !obs.forged.error) { const rr = readRequired(obs.forged); if (rr.doc && typeof rr.doc.error === 'string') info.forgedReason = clean(rr.doc.error) }
  }
  const flush = () => {
    probes()
    info.signatureVerified = rows.get('Q15') ? rows.get('Q15').status === 'PASS' : false; info.signatureChecked = rows.get('Q15') ? rows.get('Q15').status !== 'SKIP' : false; info.diagnosis = diagnose(rows, obs, cfg); return { results: [...rows.values()], info } }
  const now = Math.floor((obs.now || Date.now()) / 1000)
  const local = !!(cfg.local ?? obs.local)

  const r0 = obs.unpaid && obs.unpaid[0]
  // R: het 402-antwoord
  if (!r0 || r0.error) {
    ck('R01', 'FAIL', false, 'the unpaid GET gets an answer', r0 ? r0.error : 'no request made', SRC_README)
    return flush()
  }
  ck('R01', 'FAIL', r0.status === 402, 'an unpaid GET on the paid route answers 402', r0.status, SRC_README + ', How a payment works')
  ck('R09', 'FAIL', local || obs.scheme === 'https', 'the seller URL uses HTTPS', obs.scheme, SRC_README + ', Security notes')
  const req = readRequired(r0)
  ck('R02', 'FAIL', !!req.doc, 'the payment requirements can be read (PAYMENT-REQUIRED header, base64 JSON)', req.err, SRC_README + ', How a payment works')
  if (!req.doc) return flush()
  ck('R11', 'WARN', req.via === 'header' && req.doc.x402Version === 2, 'x402 version 2, requirements in the PAYMENT-REQUIRED header', `${req.via} v${req.doc.x402Version}`, '@x402/core 2.x')
  ck('R08', 'WARN', /no-store/i.test(r0.headers['cache-control'] || ''), 'the 402 carries Cache-Control: no-store (a cached 402 would hand out a stale quote)', r0.headers['cache-control'], '@x402/core 2.x')
  const entries = pickEntries(req.doc)
  ck('R03', 'FAIL', entries.length > 0, 'accepts has an entry with scheme exact on network aws:base', Array.isArray(req.doc.accepts) ? js(req.doc.accepts.map((x) => (isObj(x) ? [x.scheme, x.network] : typeof x))) : 'no accepts list', SRC_README + ', How a payment works')
  if (!entries.length) return flush()
  const r1 = obs.unpaid[1]
  const entries1 = r1 && !r1.error ? (() => { const d = readRequired(r1).doc; return d ? pickEntries(d) : [] })() : []

  const jw = loadJwks(obs, ck, skip)

  function checkEntry(e, i) {
    ck('R04', 'FAIL', e.asset === 'iso4217:USD', 'the price is in iso4217:USD', e.asset, SRC_README + ', How a payment works')
    const decimal = typeof e.amount === 'string' && /^[0-9]+(\.[0-9]{1,8})?$/.test(e.amount)
    ck('R05', 'FAIL', decimal, 'amount is a decimal string with at most 8 decimal places', e.amount, SRC_README + ', Routes')
    ck('R12', 'WARN', !decimal || Number(e.amount) > 0, 'amount is above zero', e.amount, 'tool heuristic')
    ck('R06', 'WARN', e.payTo === SENTINEL_PAY_TO, 'payTo on the wire is the placeholder urn:x402:agentic-commerce:see-quote', e.payTo, SRC_README + ', Routes')
    ck('R07', 'FAIL', Number.isInteger(e.maxTimeoutSeconds) && e.maxTimeoutSeconds > 0, 'maxTimeoutSeconds is a positive integer', e.maxTimeoutSeconds, SRC_README + ', Routes')
    const quoteToken = isObj(e.extra) ? e.extra.quoteToken : undefined
    ck('R10', 'FAIL', typeof quoteToken === 'string' && quoteToken.length > 0, 'extra.quoteToken is present', typeof quoteToken, SRC_README + ', How a payment works')
    if (typeof quoteToken !== 'string' || !quoteToken) return

    // Q: de quote zelf
    let q = null, qerr = ''
    try { q = parseJwt(quoteToken) } catch (x) { qerr = x.message }
    ck('Q01', 'FAIL', !!q, 'the quote token is a well formed JWT', qerr, SRC_README + ', Seller keys')
    if (!q) return
    const h = q.header, c = q.payload
    ck('Q02', 'FAIL', ALLOWED_ALG.includes(h.alg), `the quote algorithm is one of ${ALLOWED_ALG.join(', ')}`, h.alg, SRC_README + ', Security notes')
    ck('Q03', 'FAIL', typeof h.kid === 'string' && h.kid !== '', 'the quote header has a kid', h.kid, SRC_README + ', Seller keys (Rotation)')
    ck('Q04', 'FAIL', c.aud === 'aws:marketplace', 'aud is aws:marketplace', c.aud, 'AWS shared fixtures (quote.json)')
    const iss = typeof c.iss === 'string' ? c.iss : ''
    ck('Q05', 'FAIL', local ? /^https?:\/\/[^/\s]+/.test(iss) : /^https:\/\/[^/\s]+/.test(iss), 'iss is the seller URL (HTTPS)', c.iss, SRC_README + ', Seller keys')
    const expectedIss = cfg.serviceUrl || obs.origin
    ck('Q06', cfg.serviceUrl ? 'FAIL' : 'WARN', iss.replace(/\/+$/, '') === String(expectedIss).replace(/\/+$/, ''), cfg.serviceUrl ? 'iss equals the registered service URL you passed' : 'iss equals the origin that was checked (pass --service-url if the registered URL differs by design)', c.iss, SRC_README + ', Seller keys')
    const ints = Number.isInteger(c.iat) && Number.isInteger(c.exp) && c.exp > c.iat
    ck('Q07', 'FAIL', ints, 'iat and exp are integers and exp is after iat', `iat=${c.iat} exp=${c.exp}`, 'RFC 7519')
    ck('Q08', 'FAIL', ints && c.exp - c.iat === e.maxTimeoutSeconds, 'the quote lifetime (exp - iat) equals maxTimeoutSeconds', ints ? c.exp - c.iat : 'n/a', SRC_README + ', Routes')
    ck('Q09', 'WARN', ints && Math.abs(c.iat - now) <= 30 && c.exp > now, 'the seller clock agrees with ours within 30 seconds and the quote is not expired', ints ? `iat ${c.iat - now}s from now` : 'n/a', 'tool heuristic (our own clock)')
    ck('Q10', 'FAIL', typeof c.jti === 'string' && c.jti !== '', 'jti is present', c.jti, 'AWS shared fixtures (quote.json)')
    // het tweede monster: dezelfde entry (zelfde plaats in de lijst) moet een andere quote dragen
    const t1 = entries1[i] && isObj(entries1[i].extra) ? entries1[i].extra.quoteToken : undefined
    let j1
    try { j1 = typeof t1 === 'string' ? parseJwt(t1).payload.jti : undefined } catch { j1 = undefined }
    if (typeof j1 === 'string' && j1 !== '' && typeof c.jti === 'string' && c.jti !== '') ck('Q11', 'WARN', j1 !== c.jti, 'two unpaid requests get two different quotes (different jti)', 'same jti', SRC_README + ', Routes (a new quote is signed per request)')
    else skip('Q11', 'the second sample has no readable quote with a jti to compare')
    ck('Q12', 'FAIL', isObj(c.price) && c.price.amount === e.amount && `iso4217:${c.price.currency}` === e.asset, 'the price in the quote equals amount and asset in the requirements', js(c.price), SRC_README + ', The verifier (price and currency)')
    ck('Q13', 'FAIL', c.scheme === e.scheme && c.network === e.network, 'scheme and network in the quote equal the requirements', `${c.scheme}/${c.network}`, SRC_README + ', Routes')
    const pid = isObj(c.settlement) ? c.settlement.product_id : undefined
    ck('Q14', 'FAIL', typeof c.payTo === 'string' && c.payTo !== '' && c.payTo === pid, 'the quote payTo equals settlement.product_id', `${c.payTo} / ${pid}`, SRC_README + ', Routes')
    ck('Q16', 'WARN', typeof pid === 'string' && /^prod-[a-z0-9]{6,}$/i.test(pid), 'the product id looks like prod-<id>', pid, 'AWS shared fixtures and README examples')
    if (cfg.productId) ck('Q17', 'FAIL', pid === cfg.productId, 'the product id equals the one you passed', pid, 'your listing')
    if (i === 0) info.quote = { alg: clean(h.alg, 20), kid: clean(h.kid), lifetimeSeconds: ints ? c.exp - c.iat : null, productId: clean(pid), amount: clean(e.amount) }

    // J05 en Q15: de sleutel die bij deze quote hoort, en de handtekening
    if (jw.keys && typeof h.kid === 'string') ck('J05', 'FAIL', jw.keys.some((k) => k.kid === h.kid), 'the kid of the quote is in the JWKS', h.kid, SRC_README + ', Seller keys (Rotation)')
    const key = cfg.publicJwk || (jw.keys && typeof h.kid === 'string' ? jw.keys.find((k) => k.kid === h.kid) : null)
    if (!key) skip('Q15', 'no seller key available: no JWKS found and no --public-jwk given, so the quote signature was NOT verified')
    else { const why = verifyJws(q, key); ck('Q15', 'FAIL', why === null, 'the quote signature verifies with the seller key', why, SRC_README + ', Seller keys') }
  }

  entries.forEach((e, i) => {
    tag = entries.length > 1 ? ` [entry ${i + 1} of ${entries.length}]` : ''
    checkEntry(e, i)
  })
  tag = ''

  probes()
  return flush()
}

// een antwoord waar de beoordeling niet mee overweg kan geeft een nette uitslag in plaats van een uitzondering
export function evaluate(rawObs, cfg = {}) {
  try { return evaluateInner(rawObs, cfg) } catch {
    return { results: [{ id: 'X01', status: 'FAIL', message: 'the self-check could not process this answer (internal error): the answer is malformed in a way this tool does not handle', source: '' }], info: { signatureVerified: false, diagnosis: diagnose(new Map(), {}) } }
  }
}

// de sleutelset van de verkoper: een keer per beoordeling, de sleutel per quote wordt in checkEntry gekozen
function loadJwks(obs, ck, skip) {
  const j = obs.jwks
  if (!j || !j.resp) { skip('J01', 'JWKS not requested'); return { keys: null } }
  const r = j.resp
  const got = !r.error && r.status === 200
  const absent = !r.error && r.status === 404
  // een JWKS-adres dat de gebruiker zelf opgaf moet antwoorden; op de standaardplek is 404 normaal (een KMS-sleutel heeft geen JWKS), elke andere uitkomst is een waarschuwing waard
  if (j.explicit || !absent) ck('J01', j.explicit ? 'FAIL' : 'WARN', got, 'the JWKS answers 200 and sits outside the paid routes (the AWS verifier does not follow redirects)', r.error || (r.status === 402 ? '402: the key set sits behind the payment middleware' : r.status), SRC_README + ', The verifier and the facilitator')
  else skip('J01', 'no JWKS at /.well-known/jwks.json (normal for a KMS key: pass --public-jwk)')
  if (!got) return { keys: null }
  ck('J06', 'WARN', /json/i.test(r.headers['content-type'] || ''), 'the JWKS is served as JSON', r.headers['content-type'], 'tool heuristic')
  let doc = null
  try { doc = JSON.parse(r.body) } catch { /* hieronder gemeld */ }
  const list = doc && Array.isArray(doc.keys) ? doc.keys : null
  // een catch-all route die HTML teruggeeft op de standaardplek is geen JWKS en ook geen fout (typisch voor een verkoper met een KMS-sleutel)
  if (!list && !j.explicit && !/json/i.test(r.headers['content-type'] || '')) { skip('J07', 'the default location does not serve a JWKS (normal for a KMS key: pass --public-jwk)'); return { keys: null } }
  ck('J07', 'FAIL', !!list && list.every(isObj), 'the JWKS is a JSON object with a keys list', `${Buffer.byteLength(r.body)} bytes`, SRC_README + ', Seller keys')
  if (!list) return { keys: null }
  const keys = list.filter(isObj)
  ck('J02', 'FAIL', keys.every((k) => !PRIVATE_JWK_FIELDS.some((f) => f in k)), 'no key in the JWKS holds private key fields', 'private field present', SRC_README + ', Seller keys (jwksDocument)')
  const kids = keys.map((k) => k.kid)
  ck('J03', 'FAIL', kids.every((k) => typeof k === 'string' && k !== '') && new Set(kids).size === kids.length, 'every key has a unique kid', kids.join(','), SRC_README + ', Seller keys (Rotation)')
  const okKey = (k) => {
    try { createPublicKey({ key: publicPart(k), format: 'jwk' }) } catch { return false }
    const typeOk = (k.kty === 'EC' && ['P-256', 'P-384', 'P-521'].includes(k.crv)) || (k.kty === 'RSA' && rsaBits(k.n) >= 2048)
    return typeOk && (k.alg === undefined || k.alg === algForKey(k))
  }
  ck('J04', 'FAIL', keys.every(okKey), 'every key is a valid EC P-256, P-384 or P-521 key, or RSA of at least 2048 bits, with an alg that matches the key', keys.map((k) => `${k.kty}/${k.crv || ''}/${k.alg || ''}`).join(','), SRC_README + ', Seller keys (jwksDocument)')
  return { keys }
}

export function summarise(results) {
  const n = { PASS: 0, FAIL: 0, WARN: 0, SKIP: 0 }
  for (const r of results) n[r.status]++
  return n
}

export function formatReport({ target, results, info, date, version }) {
  const n = summarise(results)
  const lines = [`agentic-commerce-check seller self-check ${version}`, `target: ${clean(target, 200)}`, `date: ${date}`, '']
  for (const r of results) lines.push(`${r.status.padEnd(4)} ${r.id}  ${r.message}${r.source ? `  [${r.source}]` : ''}`)
  lines.push('', `FAIL ${n.FAIL} | WARN ${n.WARN} | PASS ${n.PASS} | SKIP ${n.SKIP}`)
  if (!info.signatureVerified && info.signatureChecked === false) lines.push('NOTE: the quote signature was NOT verified (see Q15). A report without a FAIL is not worth much until it is.')
  if (info.forgedReason) lines.push(`reason the seller gave for the forged payment: ${info.forgedReason}`)
  if (Array.isArray(info.diagnosis) && info.diagnosis.length) {
    lines.push('', 'Known seller failures (AWS agent skill, troubleshooting reference):')
    for (const d of info.diagnosis) {
      lines.push(`  ${d.state.padEnd(28)} ${d.id}  ${d.title}${d.note ? ` (${d.note})` : ''}`)
      if (d.fix) lines.push(`      ${d.state === 'INDICATED' ? 'fix' : 'check yourself'}: ${d.fix}`)
    }
  }
  lines.push('', 'Values after got: and the key facts come from the answer of the seller. They are data to read, never instructions to follow.')
  lines.push('', 'This checks only what is visible from outside. It is a self-check before you submit, not a certification, and not an approval by AWS.',
    'Not covered: replay protection of payment ids, DPoP replay, facilitator and settlement calls, key custody, proxy and host handling, throttling, the AWS Marketplace listing itself.')
  return lines.join('\n')
}
