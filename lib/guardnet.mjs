// Een beveiligde aanvraagfunctie voor de verkopers-zelfcontrole: gaat nooit naar een intern, privaat of lokaal adres (behalve loopback voor een adres dat de gebruiker zelf als localhost opgaf),
// ook niet via een naam die bij het verbinden naar zo'n adres wijst (DNS-rebinding): het adres wordt gecontroleerd op het moment dat de verbinding wordt gemaakt, niet eerder.
// Dit is nodig omdat een AI-agent dit gereedschap kan aanroepen met een adres dat een aanvaller hem heeft toegespeeld.
// Geen omleidingen, een tijdslimiet over het hele antwoord, een grootte-limiet. Zelfde vorm van antwoord als de gewone aanvraag in sellernet.mjs.
import http from 'node:http'
import https from 'node:https'
import dns from 'node:dns'
import net from 'node:net'

// een IPv6-adres als acht stukken van 16 bits (of null als het geen geldig adres is)
function parseV6(raw) {
  let s = String(raw).replace(/%.*$/, '')
  if (net.isIP(s) !== 6) return null
  let tail = []
  const m = s.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/)
  if (m) {
    const p = m[2].split('.').map(Number)
    tail = [(p[0] << 8) | p[1], (p[2] << 8) | p[3]]
    s = m[1] + '0:0'
  }
  const [head, rest] = s.split('::')
  const h = head ? head.split(':') : []
  const r = rest === undefined ? [] : rest ? rest.split(':') : []
  const parts = rest === undefined ? h : [...h, ...Array(Math.max(0, 8 - h.length - r.length)).fill('0'), ...r]
  const out = parts.map((x) => parseInt(x || '0', 16))
  if (tail.length) { out[6] = tail[0]; out[7] = tail[1] }
  return out.length === 8 && out.every((x) => Number.isInteger(x) && x >= 0 && x <= 0xffff) ? out : null
}

const v4parts = (ip) => ip.split('.').map(Number)
function classifyV4(ip) {
  const [a, b, c] = v4parts(ip)
  if (a === 127) return 'loopback'
  if (a === 0 || a === 10 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) || (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113) || a >= 224) return 'private'
  return 'public'
}

// 'public', 'loopback' of 'private' (alles wat intern, gedeeld, gereserveerd of niet te beoordelen is)
export function classify(ip) {
  const s = String(ip)
  if (net.isIP(s) === 4) return classifyV4(s)
  const g = parseV6(s)
  if (!g) return 'private'
  const [h0, h1, h2, h3, h4, h5, h6, h7] = g
  if (g.slice(0, 7).every((x) => x === 0) && h7 === 1) return 'loopback'
  const embedded = () => classifyV4(`${h6 >> 8}.${h6 & 255}.${h7 >> 8}.${h7 & 255}`)
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && (h5 === 0xffff || h5 === 0)) { const e = embedded(); return e === 'loopback' ? 'private' : e }
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0xffff && h5 === 0) { const e = embedded(); return e === 'public' ? 'public' : 'private' } // ::ffff:0:a.b.c.d, vertaald IPv4
  if (h0 === 0x64 && h1 === 0xff9b && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) { const e = embedded(); return e === 'public' ? 'public' : 'private' }
  if (h0 === 0x64 && h1 === 0xff9b && h2 === 1) return 'private' // 64:ff9b:1::/48, NAT64 voor lokaal gebruik
  if (h0 === 0x100 && h1 === 0 && h2 === 0 && h3 === 0) return 'private' // 100::/64, weggooi-reeks
  if (h0 === 0x5f00) return 'private' // 5f00::/16
  if (h0 === 0x3fff && h1 < 0x1000) return 'private' // 3fff::/20, documentatie
  if (h0 === 0x2002) { const e = classifyV4(`${h1 >> 8}.${h1 & 255}.${h2 >> 8}.${h2 & 255}`); return e === 'public' ? 'public' : 'private' }
  if ((h0 & 0xfe00) === 0xfc00 || (h0 & 0xffc0) === 0xfe80 || (h0 & 0xffc0) === 0xfec0 || (h0 & 0xff00) === 0xff00) return 'private'
  if (h0 === 0x2001 && (h1 === 0x0db8 || h1 < 0x200)) return 'private' // documentatie en 2001::/23 (Teredo en andere protocol-reeksen)
  return 'public'
}
export const isPrivateAddress = (ip) => classify(ip) !== 'public'

// een fout in gewone woorden, kort genoeg voor een regel van het rapport (de gebruiker moet er iets mee kunnen)
const UITLEG = {
  DEPTH_ZERO_SELF_SIGNED_CERT: 'TLS certificate is self-signed or from an unknown issuer', SELF_SIGNED_CERT_IN_CHAIN: 'TLS certificate is self-signed or from an unknown issuer',
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'TLS certificate is self-signed or from an unknown issuer', UNABLE_TO_GET_ISSUER_CERT_LOCALLY: 'TLS certificate is self-signed or from an unknown issuer',
  CERT_HAS_EXPIRED: 'TLS certificate has expired', ERR_TLS_CERT_ALTNAME_INVALID: 'TLS certificate does not match the host name',
  ECONNREFUSED: 'connection refused (nothing listens there)', ENOTFOUND: 'host name not found', EAI_AGAIN: 'host name lookup failed', ECONNRESET: 'connection reset by the server',
  HPE_HEADER_OVERFLOW: 'the answer headers are larger than 16 KB',
}
function uitleg(e) {
  const msg = String((e && e.message) || e)
  if (e && e.code === 'EBLOCKED') return msg
  if (e && UITLEG[e.code]) return UITLEG[e.code]
  if (/wrong version number/i.test(msg)) return 'the server does not speak TLS (is it plain http?)'
  if (/header overflow/i.test(msg)) return UITLEG.HPE_HEADER_OVERFLOW
  return msg
}
const fail = (m) => ({ status: 0, headers: {}, body: '', error: String(m).slice(0, 80) })
export const isLocalName = (h) => { const x = String(h).replace(/^\[|\]$/g, ''); return x === 'localhost' || x === '127.0.0.1' || x === '::1' }

// wat een gebruiker met --allow-private-address mag bereiken: gewone netwerken van een organisatie (10/8, 172.16/12, 192.168/16, gedeeld 100.64/10 en fc00::/7),
// nooit link-local (daar zit de cloud-metadata op, 169.254.169.254), multicast, gereserveerde of onbeoordeelbare adressen
export function isOrganisationAddress(ip) {
  const s = String(ip)
  if (net.isIP(s) === 4) { const [a, b] = v4parts(s); return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) }
  const g = parseV6(s)
  if (!g) return false
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return isOrganisationAddress(`${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`)
  return (g[0] & 0xfe00) === 0xfc00
}

// mag dit adres bereikt worden? loopback alleen als de gebruiker zelf localhost opgaf, een netwerk van een organisatie alleen als de gebruiker dat uitdrukkelijk toestaat
const allowed = (ip, { allowLoopback, allowPrivate }) => { const c = classify(ip); return c === 'public' || (c === 'loopback' && allowLoopback) || (c === 'private' && allowPrivate && isOrganisationAddress(ip)) }

function guardedLookup(opt) {
  return (hostname, options, cb) => {
    if (typeof options === 'function') { cb = options; options = {} }
    dns.lookup(hostname, { ...options, all: true }, (err, addrs) => {
      if (err) return cb(err)
      const list = Array.isArray(addrs) ? addrs : [{ address: addrs, family: net.isIP(addrs) }]
      if (!list.length || !list.every((a) => allowed(a.address, opt))) return cb(Object.assign(new Error('address not allowed (private, internal or not public)'), { code: 'EBLOCKED' }))
      if (options && options.all) return cb(null, list)
      cb(null, list[0].address, list[0].family)
    })
  }
}

export function requestGuarded(urlStr, { method = 'GET', headers = {}, timeoutMs = 10_000, maxBody = 256 * 1024, allowPrivate = false, userAgent = 'agentic-commerce-check' } = {}) {
  return new Promise((resolve) => {
    let u
    try { u = new URL(urlStr) } catch { return resolve(fail('the URL is not valid')) }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return resolve(fail('only http and https URLs are allowed'))
    const host = u.hostname.replace(/^\[|\]$/g, '')
    const opt = { allowLoopback: isLocalName(host), allowPrivate }
    // een adres dat al een IP-adres is gaat niet door de naamopzoeking: hier controleren
    if (net.isIP(host) && !allowed(host, opt)) return resolve(fail('address not allowed (private, internal or not public)'))
    const lib = u.protocol === 'https:' ? https : http
    let done = false
    let timer
    const finish = (v) => { if (!done) { done = true; clearTimeout(timer); resolve(v) } }
    let req
    try {
      req = lib.request({ protocol: u.protocol, hostname: host, port: u.port || undefined, path: u.pathname + u.search, method, agent: false, lookup: guardedLookup(opt),
        headers: { 'user-agent': userAgent, accept: 'application/json', ...headers } }, (res) => {
        const hs = {}
        for (const [k, v] of Object.entries(res.headers)) hs[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : String(v)
        if (method === 'HEAD') { res.resume(); return finish({ status: res.statusCode, headers: hs, body: '' }) }
        const chunks = []
        let n = 0
        res.on('data', (ch) => {
          n += ch.length
          if (n > maxBody) { finish({ status: res.statusCode, headers: hs, body: '', error: `the response is larger than ${maxBody} bytes` }); res.destroy() } else chunks.push(ch)
        })
        res.on('end', () => finish({ status: res.statusCode, headers: hs, body: Buffer.concat(chunks).toString('utf8') }))
        res.on('error', (e) => finish(fail(uitleg(e))))
      })
    } catch (e) { return resolve(fail(uitleg(e))) }
    timer = setTimeout(() => { finish({ status: 0, headers: {}, body: '', error: 'timeout' }); req.destroy() }, timeoutMs)
    req.on('error', (e) => finish(fail(uitleg(e))))
    req.end()
  })
}
