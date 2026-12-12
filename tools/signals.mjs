// Signaalmeter: meet wekelijks, uit openbare bronnen, of er vraag is naar dit gereedschap. Er wordt niemand benaderd: alleen gelezen, geteld en genoteerd.
//   node tools/signals.mjs measure <map>    haalt de cijfers op (GitHub-zoekopdrachten, npm- en PyPI-downloads) en schrijft <map>/hits.json (GH_TOKEN of GITHUB_TOKEN nodig voor het zoeken in code)
//   node tools/signals.mjs publish <map>    leest <map>/hits.json (valideert streng), werkt signals/history.json en SIGNALS.md bij en schrijft <map>/issue-body.md als er iets nieuws is
// Alles wat van buiten komt (titels, namen) is vijandige tekst: het wordt tot een korte, veilige reeks tekens teruggebracht en wat niet aan de vorm voldoet wordt weggelaten.
// Wat er in een melding komt: adressen op github.com, namen van repositories, getallen en een korte gezuiverde titel, nooit een @naam of een verwijzing die iemand een melding stuurt.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(new URL(import.meta.url))), '..')
export const EIGEN_GEBRUIKER = 'holistis'
// onze eigen berichten en de repositories van de SDK's zelf tellen niet als signaal van buiten
export const UITGESLOTEN_REPOS = new Set(['aws/fiat-extension-for-x402', 'aws/fiat-extension-for-x402-py', 'holistis/agentic-commerce-check'])
// onze eigen berichten die we volgen: wat daar van buiten op verschijnt is het belangrijkste signaal
export const VOLG = [{ repo: 'aws/fiat-extension-for-x402', nummer: 70 }, { repo: 'aws/agent-toolkit-for-aws', nummer: 962 }]
const MAX = 40
const REPO = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/
const URL_ISSUE = /^https:\/\/github\.com\/[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}\/(issues|pull)\/[0-9]{1,9}$/

// een korte titel zonder iets wat opmaak, een verwijzing of een melding kan veroorzaken
export function schoon(t, n = 70) {
  // alleen tekst en getallen worden getoond: String() op een vreemd object kan een uitzondering geven
  return (typeof t === 'string' ? t : typeof t === 'number' ? String(t) : '').replace(/@/g, '(at)').replace(/#(?=[0-9])/g, 'nr ').replace(/[^A-Za-z0-9 .,:;'()\/_+=-]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n)
}
const getal = (x) => (Number.isInteger(x) && x >= 0 && x <= 1e9 ? x : null)
const datum = (x) => (typeof x === 'string' && /^\d{4}-\d{2}-\d{2}/.test(x) ? x.slice(0, 10) : '')

export function queries() {
  const uit = `-user:${EIGEN_GEBRUIKER}`
  return {
    code: [
      { naam: 'package.json', q: '"fiat-extension-for-x402" filename:package.json' },
      { naam: 'requirements.txt', q: '"fiat-extension-for-x402" filename:requirements.txt' },
      { naam: 'pyproject.toml', q: '"fiat-extension-for-x402" filename:pyproject.toml' },
    ],
    vermeldingen: [
      { naam: 'aws:base', q: `"aws:base" x402 ${uit}` },
      { naam: 'sdk', q: `"fiat-extension-for-x402" ${uit}` },
      { naam: 'agentic commerce', q: `"agentic commerce" "aws marketplace" x402 seller ${uit}` },
    ],
    pijn: [
      { naam: 'invalid_quote', q: `x402 "invalid_quote" ${uit}` },
      { naam: 'dpop_invalid', q: `x402 "dpop_invalid" ${uit}` },
      { naam: 'aws:base 500', q: `"aws:base" x402 seller 500 kms ${uit}` },
    ],
  }
}

const slaap = (ms) => new Promise((klaar) => setTimeout(klaar, ms))
const PAUZE_MS = 7000 // GitHub laat hoogstens ongeveer 10 zoekopdrachten in code per minuut toe
const MAX_WACHT_MS = 65000
// een afgewezen verzoek wegens te veel verzoeken (429, of 403 met een wachttijd) wordt een keer opnieuw geprobeerd na de wachttijd die GitHub zelf noemt
async function haal(url, { fetchImpl = fetch, token, timeoutMs = 15000, wacht = slaap } = {}) {
  for (let poging = 0; poging < 2; poging++) {
    try {
      const res = await fetchImpl(url, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'agentic-commerce-check signals', ...(token ? { authorization: `Bearer ${token}` } : {}) }, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) })
      const kop = (naam) => (res.headers && typeof res.headers.get === 'function' ? res.headers.get(naam) : null)
      const na = Number(kop('retry-after'))
      const beperkt = res.status === 429 || (res.status === 403 && (Number.isFinite(na) && na > 0 || kop('x-ratelimit-remaining') === '0'))
      if (beperkt && poging === 0) { await wacht(Number.isFinite(na) && na > 0 ? Math.min(na * 1000, MAX_WACHT_MS) : 30000); continue }
      if (res.status !== 200) return { fout: `status ${res.status}${beperkt && Number.isFinite(na) && na > 0 ? ` retry-after ${Math.min(na, 999)}` : ''}` }
      return { json: await res.json() }
    } catch (e) { return { fout: String((e && e.message) || e).slice(0, 60) } }
  }
  return { fout: 'status 429' }
}

// GitHub zoekt los (ook op verwante woorden): een resultaat telt alleen als de titel of tekst een van de vereiste exacte termen echt bevat
export const TERMEN_VERMELDING = ['aws:base', 'fiat-extension-for-x402', 'aws-marketplace-agentic-commerce']
export const TERMEN_PIJN = ['invalid_quote', 'invalid_payment', 'dpop_invalid', 'payment_replayed', 'quote_expired', 'payment_expired']
export function bevat(i, termen, ook) {
  const tekst = (x) => (typeof x === 'string' ? x : '')
  const t = `${tekst(i && i.title)} ${tekst(i && i.body).slice(0, 20000)}`.toLowerCase()
  return termen.some((x) => t.includes(x)) && (!ook || t.includes(ook))
}
export function leesIssues(json, uitgesloten = UITGESLOTEN_REPOS, vereist = null) {
  const uit = []
  for (const i of Array.isArray(json && json.items) ? json.items : []) {
    const repo = String(i && i.repository_url || '').replace('https://api.github.com/repos/', '')
    const url = String(i && i.html_url || '')
    if (!REPO.test(repo) || !URL_ISSUE.test(url) || uitgesloten.has(repo) || repo.split('/')[0].toLowerCase() === EIGEN_GEBRUIKER) continue
    if (vereist && !bevat(i, vereist.termen, vereist.ook)) continue
    if (url.split('/')[3] + '/' + url.split('/')[4] !== repo) continue
    uit.push({ repo, url, soort: url.includes('/pull/') ? 'pull' : 'issue', bijgewerkt: datum(i.updated_at), titel: schoon(i.title) })
    if (uit.length >= MAX) break
  }
  return uit
}
export function leesCode(json, uitgesloten = UITGESLOTEN_REPOS) {
  const uit = []
  for (const i of Array.isArray(json && json.items) ? json.items : []) {
    const repo = String(i && i.repository && i.repository.full_name || '')
    const pad = String(i && i.path || '')
    if (!REPO.test(repo) || uitgesloten.has(repo) || repo.split('/')[0].toLowerCase() === EIGEN_GEBRUIKER || !/^[A-Za-z0-9_.\/-]{1,200}$/.test(pad) || pad.includes('..')) continue
    uit.push({ repo, pad })
    if (uit.length >= MAX) break
  }
  return uit
}

// een telling uit een bron die niet te lezen was is geen nul maar onbekend: de categorie komt in onleesbaar te staan en de tabel toont n/a
export const CATEGORIEEN = ['adopters', 'vermeldingen', 'pijn', 'volg']
export async function meet({ fetchImpl = fetch, token, wacht = slaap } = {}) {
  const q = queries()
  const o = { datum: new Date().toISOString().slice(0, 10), adopters: [], vermeldingen: [], pijn: [], volg: [], npm: null, pypi: null, ster: null, beperkt: [], onleesbaar: [] }
  const onbekend = (cat) => { if (!o.onleesbaar.includes(cat)) o.onleesbaar.push(cat) }
  let eerste = true
  const zoek = async (soort, { naam, q: zoekterm }, map, cat) => {
    const url = `https://api.github.com/search/${soort}?q=${encodeURIComponent(zoekterm)}&per_page=30` + (soort === 'issues' ? '&sort=updated' : '')
    if (soort === 'code' && !eerste) await wacht(PAUZE_MS)
    if (soort === 'code') eerste = false
    const r = await haal(url, { fetchImpl, token, wacht })
    if (r.fout) { o.beperkt.push(`${soort}:${naam}:${schoon(r.fout, 30)}`); onbekend(cat); return [] }
    // een antwoord waar de leesfunctie niet mee overweg kan mag de hele meting niet stoppen
    try { return map(r.json) } catch { o.beperkt.push(`${soort}:${naam}:ongeldig`); onbekend(cat); return [] }
  }
  const gezien = new Set()
  for (const z of q.code) for (const x of await zoek('code', z, leesCode, 'adopters')) { if (!gezien.has(x.repo)) { gezien.add(x.repo); o.adopters.push({ repo: x.repo, pad: x.pad }) } }
  const urls = new Set()
  // een pijnmelding gaat voor een gewone vermelding: wat onder allebei valt wordt eenmaal geteld, als pijnmelding
  for (const z of q.pijn) for (const x of await zoek('issues', z, (j) => leesIssues(j, UITGESLOTEN_REPOS, { termen: TERMEN_PIJN, ook: 'x402' }), 'pijn')) if (!urls.has(x.url)) { urls.add(x.url); o.pijn.push(x) }
  for (const z of q.vermeldingen) for (const x of await zoek('issues', z, (j) => leesIssues(j, UITGESLOTEN_REPOS, { termen: TERMEN_VERMELDING }), 'vermeldingen')) if (!urls.has(x.url)) { urls.add(x.url); o.vermeldingen.push(x) }
  for (const v of VOLG) {
    const r = await haal(`https://api.github.com/repos/${v.repo}/issues/${v.nummer}`, { fetchImpl, token, wacht })
    if (r.fout) { o.beperkt.push(`volg:${v.nummer}:${schoon(r.fout, 30)}`); onbekend('volg'); continue }
    const j = r.json || {}
    const c = await haal(`https://api.github.com/repos/${v.repo}/issues/${v.nummer}/comments?per_page=100`, { fetchImpl, token, wacht })
    if (c.fout) { o.beperkt.push(`volg-reacties:${v.nummer}:${schoon(c.fout, 30)}`); onbekend('volg') }
    const extern = c.fout || !Array.isArray(c.json) ? null : c.json.filter((x) => x && x.user && typeof x.user.login === 'string' && x.user.login.toLowerCase() !== EIGEN_GEBRUIKER).length
    o.volg.push({ repo: v.repo, nummer: v.nummer, reacties: getal(j.comments), extern: getal(extern), staat: j.state === 'closed' ? 'closed' : 'open' })
  }
  const npm = await haal('https://api.npmjs.org/downloads/point/last-week/@aws/fiat-extension-for-x402', { fetchImpl })
  if (!npm.fout) o.npm = getal(npm.json && npm.json.downloads)
  const py = await haal('https://pypistats.org/api/packages/fiat-extension-for-x402/recent', { fetchImpl })
  if (!py.fout) o.pypi = getal(py.json && py.json.data && py.json.data.last_week)
  const repo = await haal('https://api.github.com/repos/holistis/agentic-commerce-check', { fetchImpl, token })
  if (!repo.fout) o.ster = getal(repo.json && repo.json.stargazers_count)
  return o
}

// een meting van een eerder proces (een bestand) valt nooit te vertrouwen: streng nalezen, wat niet klopt wordt weggelaten of geweigerd
export function valideer(d) {
  const f = (m) => { throw new Error('hits.json: ' + m) }
  if (d === null || typeof d !== 'object' || Array.isArray(d)) f('geen object')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(d.datum))) f('datum')
  const lijst = (x) => { if (!Array.isArray(x)) f('geen lijst'); return x.slice(0, MAX) }
  const adopters = lijst(d.adopters).filter((a) => a && typeof a.repo === 'string' && typeof a.pad === 'string' && REPO.test(a.repo) && /^[A-Za-z0-9_.\/-]{1,200}$/.test(a.pad) && !String(a.pad).includes('..') && !UITGESLOTEN_REPOS.has(a.repo) && String(a.repo).split('/')[0].toLowerCase() !== EIGEN_GEBRUIKER).map((a) => ({ repo: a.repo, pad: a.pad }))
  const items = (x) => lijst(x).filter((i) => i && typeof i.repo === 'string' && typeof i.url === 'string' && REPO.test(i.repo) && URL_ISSUE.test(i.url) && i.url.split('/').slice(3, 5).join('/') === i.repo && !UITGESLOTEN_REPOS.has(i.repo) && String(i.repo).split('/')[0].toLowerCase() !== EIGEN_GEBRUIKER)
    .map((i) => ({ repo: i.repo, url: i.url, soort: i.url.includes('/pull/') ? 'pull' : 'issue', bijgewerkt: datum(i.bijgewerkt), titel: schoon(i.titel) }))
  const volg = lijst(d.volg).filter((v) => v && VOLG.some((w) => w.repo === v.repo && w.nummer === v.nummer) && (v.staat === 'open' || v.staat === 'closed')).map((v) => ({ repo: v.repo, nummer: v.nummer, reacties: getal(v.reacties), extern: getal(v.extern), staat: v.staat }))
  const beperkt = lijst(d.beperkt || []).map((b) => schoon(b, 40))
  const onleesbaar = CATEGORIEEN.filter((c) => (Array.isArray(d.onleesbaar) ? d.onleesbaar : []).includes(c))
  return { datum: d.datum, adopters, vermeldingen: items(d.vermeldingen), pijn: items(d.pijn), volg, npm: getal(d.npm), pypi: getal(d.pypi), ster: getal(d.ster), beperkt, onleesbaar }
}

// wat is er nieuw ten opzichte van wat al gezien is? Alleen echte signalen: een nieuwe bouwer, een nieuwe vermelding of pijnmelding, een reactie of statuswijziging op onze eigen berichten
export function vergelijk(zien, m) {
  const z = zien || {}
  const adopters = m.adopters.filter((a) => !(z.adopters || []).includes(a.repo))
  const vermeldingen = m.vermeldingen.filter((i) => !(z.items || []).includes(i.url))
  const pijn = m.pijn.filter((i) => !(z.items || []).includes(i.url))
  const volg = m.volg.filter((v) => { const oud = (z.volg || {})[`${v.repo}#${v.nummer}`]; return oud ? (v.extern !== null && v.extern > (oud.extern ?? 0)) || v.staat !== oud.staat : (v.extern || 0) > 0 })
  return { adopters, vermeldingen, pijn, volg, nieuw: adopters.length + vermeldingen.length + pijn.length + volg.length }
}

export function bijwerkenGezien(zien, m) {
  const z = { adopters: [...new Set([...(zien && zien.adopters || []), ...m.adopters.map((a) => a.repo)])].slice(-500), items: [...new Set([...(zien && zien.items || []), ...m.vermeldingen.map((i) => i.url), ...m.pijn.map((i) => i.url)])].slice(-2000), volg: { ...(zien && zien.volg || {}) } }
  for (const v of m.volg) z.volg[`${v.repo}#${v.nummer}`] = { extern: v.extern ?? 0, staat: v.staat }
  return z
}

export function tabel(rijen) {
  const kop = '| date | npm downloads last week | PyPI downloads last week | public projects that build with the AWS SDK | public mentions | public problem reports | comments by others on our two posts | stars |\n|---|---|---|---|---|---|---|---|'
  const regel = (r) => `| ${r.datum} | ${r.npm ?? 'n/a'} | ${r.pypi ?? 'n/a'} | ${r.adopters ?? 'n/a'} | ${r.vermeldingen ?? 'n/a'} | ${r.pijn ?? 'n/a'} | ${r.reacties ?? 'n/a'} | ${r.ster ?? 'n/a'} |`
  return [kop, ...rijen.slice(-26).map(regel)].join('\n')
}

export function issueTekst(nieuw, m) {
  const r = []
  r.push(`Weekly signals for ${m.datum}. Only public sources were read, nobody was contacted.`, '')
  const lijst = (titel, items, f) => { if (items.length) { r.push(titel); for (const i of items) r.push(f(i)); r.push('') } }
  lijst('New public projects that build with the AWS SDK (found in dependency files):', nieuw.adopters, (a) => `- ${a.repo} (${a.pad})`)
  lijst('New public mentions:', nieuw.vermeldingen, (i) => `- ${i.url} (${i.soort}, updated ${i.bijgewerkt || 'n/a'}): ${i.titel}`)
  lijst('New public problem reports that match one of the six failures:', nieuw.pijn, (i) => `- ${i.url} (${i.soort}, updated ${i.bijgewerkt || 'n/a'}): ${i.titel}`)
  lijst('Our own posts with something new:', nieuw.volg, (v) => `- ${v.repo} number ${v.nummer}: ${v.extern ?? 'n/a'} comments by others, state ${v.staat}`)
  r.push('Reply only to a real public question and with the free tool. Never write to a project that did not ask. These numbers come from public sources and say nothing about private sellers.')
  return r.join('\n') + '\n'
}

export function publiceer(map, { root = ROOT } = {}) {
  let ruw
  try { ruw = JSON.parse(fs.readFileSync(path.join(map, 'hits.json'), 'utf8')) } catch { throw new Error('hits.json is missing or not JSON') }
  const m = valideer(ruw)
  const hist = path.join(root, 'signals', 'history.json')
  let h = { rijen: [], gezien: {} }
  try { h = JSON.parse(fs.readFileSync(hist, 'utf8')) } catch { /* eerste keer */ }
  const nieuw = vergelijk(h.gezien, m)
  const reacties = m.volg.reduce((s, v) => s + (v.extern || 0), 0)
  const onbekend = (c) => m.onleesbaar.includes(c)
  // een bron die niet te lezen was geeft n/a in de tabel, nooit een nul
  const rij = { datum: m.datum, npm: m.npm, pypi: m.pypi, adopters: onbekend('adopters') ? null : m.adopters.length, vermeldingen: onbekend('vermeldingen') ? null : m.vermeldingen.length, pijn: onbekend('pijn') ? null : m.pijn.length, reacties: onbekend('volg') || m.volg.length < VOLG.length ? null : reacties, ster: m.ster }
  h.rijen = [...(h.rijen || []).filter((r) => r.datum !== m.datum), rij].slice(-104)
  h.gezien = bijwerkenGezien(h.gezien, m)
  fs.mkdirSync(path.dirname(hist), { recursive: true })
  fs.writeFileSync(hist, JSON.stringify(h, null, 1) + '\n')
  const md = `# Signals\n\nWeekly count from public sources of whether there is demand for the seller self-check. Nobody is contacted: the job reads public GitHub, npm and PyPI numbers, writes this table and opens an issue only when something new appears (a new public project that builds with the AWS SDK, a new mention or problem report, a comment by someone else on our two posts). These are public numbers: they say nothing about private sellers.\n\n${tabel(h.rijen)}\n\nPublic projects that build with the AWS SDK now: ${onbekend('adopters') ? 'could not be counted this week' + (m.adopters.length ? ` (found so far: ${m.adopters.map((a) => a.repo).join(', ')})` : '') : m.adopters.length === 0 ? 'none found' : m.adopters.map((a) => a.repo).join(', ')}.\n${m.beperkt.length ? `\nSources that could not be read this week: ${m.beperkt.join(', ')}.\n` : ''}`
  fs.writeFileSync(path.join(root, 'SIGNALS.md'), md)
  const body = nieuw.nieuw ? issueTekst(nieuw, m) : ''
  if (body) fs.writeFileSync(path.join(map, 'issue-body.md'), body)
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `status=${nieuw.nieuw ? 'new' : 'none'}\n`)
  return { nieuw, rij, body }
}

const isMain = (() => { try { return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(new URL(import.meta.url))) } catch { return false } })()
if (isMain) {
  const [cmd, map] = process.argv.slice(2)
  if (!map || (cmd !== 'measure' && cmd !== 'publish')) { console.error('usage: node tools/signals.mjs measure|publish <folder>'); process.exit(2) }
  try {
    if (cmd === 'measure') {
      fs.mkdirSync(map, { recursive: true })
      const m = await meet({ token: process.env.GH_TOKEN || process.env.GITHUB_TOKEN })
      fs.writeFileSync(path.join(map, 'hits.json'), JSON.stringify(m, null, 1) + '\n')
      console.log(`signals measured: ${m.adopters.length} public projects, ${m.vermeldingen.length} mentions, ${m.pijn.length} problem reports, npm ${m.npm ?? 'n/a'}, pypi ${m.pypi ?? 'n/a'}${m.beperkt.length ? `, not readable: ${m.beperkt.join(', ')}` : ''}`)
    } else {
      const r = publiceer(map)
      console.log(`signals published: ${r.nieuw.nieuw} new (${r.nieuw.adopters.length} projects, ${r.nieuw.vermeldingen.length} mentions, ${r.nieuw.pijn.length} problem reports, ${r.nieuw.volg.length} on our posts)`)
    }
  } catch (e) { console.error('STOP:', String(e.message).slice(0, 200)); process.exit(2) }
}
