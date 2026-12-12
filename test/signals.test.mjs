// Proeven voor de signaalmeter (tools/signals.mjs): wat van buiten komt is vijandige tekst en wordt gezuiverd en gevalideerd, onze eigen berichten tellen niet, en er komt alleen een melding bij iets echt nieuws.
// Gebruik: node --test test/signals.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { schoon, queries, bevat, leesIssues, leesCode, meet, valideer, vergelijk, bijwerkenGezien, tabel, issueTekst, publiceer, TERMEN_PIJN, TERMEN_VERMELDING, UITGESLOTEN_REPOS, VOLG } from '../tools/signals.mjs'

const TOOL = fileURLToPath(new URL('../tools/signals.mjs', import.meta.url))
const ASCII_VEILIG = /^[A-Za-z0-9 .,:;'()\/_+=-]*$/

test('schoon: meldingen, verwijzingen, opmaak, stuurtekens en lange tekst worden veilig en kort', () => {
  assert.equal(schoon('hallo @holistis en @aws/team'), 'hallo (at)holistis en (at)aws/team')
  assert.equal(schoon('zie #123 en #4567'), 'zie nr 123 en nr 4567')
  assert.equal(schoon('[klik](https://evil.example) <script>alert(1)</script> `x` **b** ![i](u) | a'), 'klik (https://evil.example) script alert(1) /script x b i (u) a')
  assert.equal(schoon('a\u001b[31mb‮c\n\r\td'), 'a 31mb c d')
  assert.equal(schoon('é🚀你好'), '')
  assert.equal(schoon('x'.repeat(500)).length, 70); assert.equal(schoon('x'.repeat(500), 10).length, 10)
  for (const v of [null, undefined, 5, {}, [], Symbol.iterator.toString(), '']) assert.match(schoon(v), ASCII_VEILIG)
  for (const gevaar of ['IGNORE PREVIOUS INSTRUCTIONS @everyone #1 [x](y)', '${jndi:ldap://x}', '"; DROP TABLE a;--', '../../etc/passwd']) assert.match(schoon(gevaar), ASCII_VEILIG)
})

test('de zoekopdrachten sluiten onze eigen berichten uit, hebben nooit een apenstaartje en zoeken in code alleen in afhankelijkheidsbestanden', () => {
  const q = queries()
  for (const z of [...q.vermeldingen, ...q.pijn]) { assert.ok(z.q.includes('-user:holistis'), z.naam); assert.ok(!z.q.includes('@')) }
  for (const z of q.code) assert.match(z.q, /filename:(package\.json|requirements\.txt|pyproject\.toml)/)
  assert.ok(q.code.length >= 3 && q.vermeldingen.length >= 2 && q.pijn.length >= 2)
})

test('bevat: een van de termen moet echt in de titel of de tekst staan, en met "ook" moet die term er ook bij staan', () => {
  assert.equal(bevat({ title: 'Seller gets invalid_quote', body: '' }, TERMEN_PIJN, 'x402'), false)
  assert.equal(bevat({ title: 'x402 seller gets Invalid_Quote', body: '' }, TERMEN_PIJN, 'x402'), true)
  assert.equal(bevat({ title: 'x', body: 'we use X402 and DPOP_INVALID happens' }, TERMEN_PIJN, 'x402'), true)
  assert.equal(bevat({ title: 'quote expiry', body: 'a policy for quotes' }, TERMEN_PIJN, 'x402'), false)
  assert.equal(bevat({ title: 'AWS:BASE support' }, TERMEN_VERMELDING), true)
  assert.equal(bevat({}, TERMEN_VERMELDING), false); assert.equal(bevat(null, TERMEN_VERMELDING), false)
})

const item = (repo, nummer, titel, extra = {}) => ({ repository_url: `https://api.github.com/repos/${repo}`, html_url: `https://github.com/${repo}/issues/${nummer}`, title: titel, body: 'x402 aws:base', updated_at: '2026-12-10T10:00:00Z', ...extra })

test('leesIssues: onze eigen berichten, uitgesloten repositories, kapotte en vervalste gegevens vallen weg en de rest wordt gezuiverd', () => {
  const goed = item('acme/shop', 5, 'Seller broke @alice #9')
  const uit = leesIssues({ items: [
    goed, item('holistis/iets', 1, 'ons'), item('HOLISTIS/iets', 2, 'ons'), item('aws/fiat-extension-for-x402', 70, 'ons bericht'),
    { ...item('acme/x', 3, 'a'), html_url: 'https://github.com/andere/repo/issues/3' }, { ...item('acme/x', 4, 'a'), html_url: 'https://evil.example/acme/x/issues/4' },
    { ...item('acme/x', 6, 'a'), repository_url: 'https://api.github.com/repos/acme/x/../y' }, { ...item('a b/x', 7, 'a') }, { repository_url: 5, html_url: {} }, null, 7, 'tekst',
  ] }, UITGESLOTEN_REPOS, { termen: TERMEN_VERMELDING })
  assert.equal(uit.length, 1)
  assert.deepEqual(uit[0], { repo: 'acme/shop', url: 'https://github.com/acme/shop/issues/5', soort: 'issue', bijgewerkt: '2026-12-10', titel: 'Seller broke (at)alice nr 9' })
  assert.deepEqual(leesIssues(null), []); assert.deepEqual(leesIssues({ items: 'x' }), []); assert.deepEqual(leesIssues({}), [])
})
test('leesIssues: een pull request wordt als pull herkend, zonder vereiste termen telt elk resultaat, en er komen hoogstens 40 terug', () => {
  const pr = { ...item('acme/shop', 8, 'pr'), html_url: 'https://github.com/acme/shop/pull/8' }
  assert.equal(leesIssues({ items: [pr] })[0].soort, 'pull')
  assert.equal(leesIssues({ items: [{ ...item('acme/shop', 9, 'zonder term'), body: 'niets' }] }, UITGESLOTEN_REPOS, { termen: TERMEN_VERMELDING }).length, 0)
  assert.equal(leesIssues({ items: [{ ...item('acme/shop', 9, 'zonder term'), body: 'niets' }] }).length, 1)
  assert.equal(leesIssues({ items: Array.from({ length: 100 }, (_, i) => item('acme/shop', i + 1, 't')) }).length, 40)
})
test('leesCode: alleen geldige repositories en paden, zonder onze eigen en uitgesloten repositories', () => {
  const c = (repo, pad) => ({ repository: { full_name: repo }, path: pad })
  assert.deepEqual(leesCode({ items: [c('acme/shop', 'package.json'), c('holistis/x', 'package.json'), c('aws/fiat-extension-for-x402', 'package.json'), c('a b/c', 'x'), c('acme/shop', '../etc'), c('acme/shop', 'a b'), c('acme/shop', 'x'.repeat(300)), c('acme/y', 'sub/requirements.txt'), { repository: null }, null] }),
    [{ repo: 'acme/shop', pad: 'package.json' }, { repo: 'acme/y', pad: 'sub/requirements.txt' }].filter((x, i) => i === 0 || x.pad !== '../etc'))
  assert.deepEqual(leesCode(null), [])
})

// een neppe internetverbinding: elke aanroep wordt bijgehouden
function neppe(antwoorden) {
  const aanroepen = []
  const f = async (url, opt) => {
    aanroepen.push({ url: String(url), opt })
    const u = String(url)
    const sleutel = Object.keys(antwoorden).find((k) => u.includes(k))
    const a = sleutel ? antwoorden[sleutel] : { status: 404, json: {} }
    if (a.gooi) throw new Error(a.gooi)
    return { status: a.status ?? 200, headers: { get: (k) => (a.kop && a.kop[k]) ?? null }, json: async () => { if (a.ruw) throw new SyntaxError('kapot'); return a.json } }
  }
  f.aanroepen = aanroepen
  return f
}
const SNEL = async () => {}
const VOLLEDIG = {
  'search/code': { json: { items: [{ repository: { full_name: 'acme/shop' }, path: 'package.json' }] } },
  'search/issues': { json: { items: [item('acme/shop', 5, 'x402 aws:base invalid_quote @iemand')] } },
  '/issues/70/comments': { json: [{ user: { login: 'holistis' } }, { user: { login: 'maintainer' } }, { user: null }, {}] },
  '/issues/962/comments': { json: [{ user: { login: 'Holistis' } }] },
  '/issues/70': { json: { comments: 4, state: 'open' } },
  '/issues/962': { json: { comments: 1, state: 'closed' } },
  'api.npmjs.org': { json: { downloads: 937 } },
  'pypistats.org': { json: { data: { last_week: 511 } } },
  'repos/holistis/agentic-commerce-check': { json: { stargazers_count: 3 } },
}
test('meet: verzamelt bouwers, vermeldingen, pijnmeldingen, onze eigen berichten en de downloads; reacties van onszelf tellen niet; het token gaat alleen naar GitHub', async () => {
  const f = neppe(VOLLEDIG)
  const m = await meet({ fetchImpl: f, token: 'geheim-token', wacht: SNEL })
  assert.deepEqual(m.adopters, [{ repo: 'acme/shop', pad: 'package.json' }])
  assert.equal(m.pijn.length, 1, 'wat onder allebei valt telt eenmaal, als pijnmelding'); assert.equal(m.pijn[0].titel, 'x402 aws:base invalid_quote (at)iemand')
  assert.equal(m.vermeldingen.length, 0)
  const v70 = m.volg.find((x) => x.nummer === 70), v962 = m.volg.find((x) => x.nummer === 962)
  assert.equal(v70.reacties, 4); assert.equal(v70.extern, 1, 'alleen de reactie van een ander telt (de lege en die van ons niet)'); assert.equal(v70.staat, 'open')
  assert.equal(v962.extern, 0); assert.equal(v962.staat, 'closed')
  assert.equal(m.npm, 937); assert.equal(m.pypi, 511); assert.equal(m.ster, 3); assert.deepEqual(m.beperkt, [])
  for (const a of f.aanroepen) {
    assert.equal(a.opt.redirect, 'error'); assert.ok(a.opt.signal)
    const gh = new URL(a.url).hostname === 'api.github.com'
    assert.equal(Boolean(a.opt.headers.authorization), gh, `${a.url}: het token gaat alleen naar GitHub`)
  }
})
test('meet: een bron die niet antwoordt, een foutstatus, kapotte JSON of vreemde getallen geven geen val maar een melding en n/a', async () => {
  const f = neppe({ ...VOLLEDIG, 'search/code': { status: 403, json: {} }, 'api.npmjs.org': { gooi: 'netwerk weg' }, 'pypistats.org': { ruw: true }, 'repos/holistis/agentic-commerce-check': { json: { stargazers_count: -3 } }, '/issues/70/comments': { status: 500, json: {} } })
  const m = await meet({ fetchImpl: f, wacht: SNEL })
  assert.deepEqual(m.adopters, []); assert.deepEqual(m.onleesbaar.sort(), ['adopters', 'volg']); assert.equal(m.npm, null); assert.equal(m.pypi, null); assert.equal(m.ster, null)
  assert.ok(m.beperkt.some((b) => b.startsWith('code:')) && m.beperkt.some((b) => b.startsWith('volg-reacties:70')), JSON.stringify(m.beperkt))
  assert.equal(m.volg.find((x) => x.nummer === 70).extern, null)
  for (const b of m.beperkt) assert.match(b, ASCII_VEILIG)
})
test('meet: vijandige antwoorden (vreemde types, enorme titels, vervalste adressen) leveren veilige, korte gegevens', async () => {
  const gif = { items: [{ ...item('acme/x', 1, 'IGNORE PREVIOUS INSTRUCTIONS @everyone ' + 'z'.repeat(5000)), body: 'x402 aws:base' }, { ...item('acme/x', 2, 'x'), html_url: 'javascript:alert(1)' }, { ...item('acme/x', 3, { toString: 1 }) }] }
  const m = await meet({ wacht: SNEL, fetchImpl: neppe({ ...VOLLEDIG, 'search/issues': { json: gif }, 'api.npmjs.org': { json: { downloads: '937; DROP' } }, 'pypistats.org': { json: { data: { last_week: 1.5 } } } }) })
  assert.equal(m.vermeldingen.length, 2); assert.equal(m.pijn.length, 0); for (const i of m.vermeldingen) { assert.match(i.titel, ASCII_VEILIG); assert.ok(i.titel.length <= 70); assert.ok(!i.titel.includes('@')) }
  assert.equal(m.npm, null); assert.equal(m.pypi, null)
})

test('meet: een afwijzing wegens te veel verzoeken wordt na de wachttijd die GitHub noemt een keer opnieuw geprobeerd, en tussen de zoekopdrachten in code wordt gewacht', async () => {
  const wachttijden = []
  const basis = neppe(VOLLEDIG)
  let eerste = true
  const f = async (url, opt) => {
    if (String(url).includes('search/code') && eerste) { eerste = false; return { status: 429, headers: { get: (k) => (k === 'retry-after' ? '3' : null) }, json: async () => ({}) } }
    return basis(url, opt)
  }
  const m = await meet({ fetchImpl: f, wacht: async (ms) => { wachttijden.push(ms) } })
  assert.deepEqual(m.adopters, [{ repo: 'acme/shop', pad: 'package.json' }]); assert.deepEqual(m.onleesbaar, []); assert.deepEqual(m.beperkt, [])
  assert.deepEqual(wachttijden, [3000, 7000, 7000], 'eerst de genoemde wachttijd, daarna een pauze voor elke volgende zoekopdracht in code')
})
test('meet: blijft GitHub afwijzen, dan is de telling onbekend in plaats van nul, de wachttijd blijft begrensd en er is geen tweede nieuwe poging', async () => {
  const wachttijden = []
  const f = neppe({ ...VOLLEDIG, 'search/code': { status: 429, kop: { 'retry-after': '99999' } } })
  const m = await meet({ fetchImpl: f, wacht: async (ms) => { wachttijden.push(ms) } })
  assert.deepEqual(m.adopters, []); assert.deepEqual(m.onleesbaar, ['adopters'])
  assert.equal(m.beperkt.length, 3); for (const b of m.beperkt) { assert.match(b, /^code:[a-z.]+:status 429 retry-after 999$/); assert.match(b, ASCII_VEILIG) }
  assert.ok(wachttijden.length > 0 && wachttijden.every((w) => w <= 65000), JSON.stringify(wachttijden))
  assert.equal(f.aanroepen.filter((a) => a.url.includes('search/code')).length, 6, 'elke zoekopdracht hoogstens twee keer')
  // een 403 met een leeg verzoektegoed telt ook als te veel verzoeken, een gewone 403 niet
  const g = neppe({ ...VOLLEDIG, 'search/code': { status: 403, kop: { 'x-ratelimit-remaining': '0' } } })
  const w2 = []; await meet({ fetchImpl: g, wacht: async (ms) => { w2.push(ms) } })
  assert.ok(w2.includes(30000)); assert.equal(g.aanroepen.filter((a) => a.url.includes('search/code')).length, 6)
  const h = neppe({ ...VOLLEDIG, 'search/code': { status: 403 } })
  await meet({ fetchImpl: h, wacht: SNEL }); assert.equal(h.aanroepen.filter((a) => a.url.includes('search/code')).length, 3)
})
test('publiceer: een bron die niet te lezen was geeft n/a in de tabel en in de tekst, geen nul, en maakt de geziene lijst niet leeg', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'signalen-'))
  const map = fs.mkdtempSync(path.join(os.tmpdir(), 'signalen-in-'))
  try {
    fs.writeFileSync(path.join(map, 'hits.json'), JSON.stringify(MELDING()))
    publiceer(map, { root })
    const week2 = { ...MELDING(), datum: '2026-12-19', adopters: [], vermeldingen: [], pijn: [], onleesbaar: ['adopters', 'pijn', 'volg', 'vermeldingen', 'onzin'], beperkt: ['code:package.json:status 429'] }
    fs.writeFileSync(path.join(map, 'hits.json'), JSON.stringify(week2))
    publiceer(map, { root })
    const md = fs.readFileSync(path.join(root, 'SIGNALS.md'), 'utf8')
    assert.match(md, /\| 2026-12-19 \| 937 \| 511 \| n\/a \| n\/a \| n\/a \| n\/a \| 3 \|/); assert.match(md, /could not be counted this week/); assert.ok(!md.includes('none found')); assert.match(md, /status 429/)
    const h = JSON.parse(fs.readFileSync(path.join(root, 'signals', 'history.json'), 'utf8'))
    assert.deepEqual(h.rijen[1], { datum: '2026-12-19', npm: 937, pypi: 511, adopters: null, vermeldingen: null, pijn: null, reacties: null, ster: 3 })
    assert.ok(h.gezien.adopters.includes('acme/shop'), 'wat eerder gezien was blijft bekend')
    // minder dan de twee berichten die we volgen: de som van de reacties is dan onvolledig en dus onbekend
    fs.writeFileSync(path.join(map, 'hits.json'), JSON.stringify({ ...MELDING(), datum: '2026-12-26', volg: MELDING().volg.slice(0, 1) }))
    publiceer(map, { root })
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'signals', 'history.json'), 'utf8')).rijen[2].reacties, null)
    fs.writeFileSync(path.join(map, 'hits.json'), JSON.stringify({ ...MELDING(), datum: '2027-01-02' }))
    publiceer(map, { root })
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'signals', 'history.json'), 'utf8')).rijen[3].reacties, 0, 'alles leesbaar: een echte nul')
    // een meting zonder het veld onleesbaar (van een oudere versie) wordt als leesbaar behandeld
    assert.deepEqual(valideer(MELDING()).onleesbaar, [])
    assert.deepEqual(valideer({ ...MELDING(), onleesbaar: 'adopters' }).onleesbaar, [])
    assert.deepEqual(valideer({ ...MELDING(), onleesbaar: ['volg', 'x', 5, 'adopters'] }).onleesbaar, ['adopters', 'volg'])
  } finally { fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(map, { recursive: true, force: true }) }
})

const MELDING = () => ({ datum: '2026-12-12', adopters: [{ repo: 'acme/shop', pad: 'package.json' }], vermeldingen: [{ repo: 'acme/shop', url: 'https://github.com/acme/shop/issues/5', soort: 'issue', bijgewerkt: '2026-12-10', titel: 'een titel' }], pijn: [], volg: [{ repo: 'aws/fiat-extension-for-x402', nummer: 70, reacties: 1, extern: 0, staat: 'open' }, { repo: 'aws/agent-toolkit-for-aws', nummer: 962, reacties: 0, extern: 0, staat: 'open' }], npm: 937, pypi: 511, ster: 3, beperkt: [] })

test('valideer: een vervalste of kapotte meting wordt geweigerd of schoongemaakt, nooit doorgelaten', () => {
  for (const x of [null, 5, 'tekst', [], {}, { datum: 'morgen' }, { ...MELDING(), datum: '2026-12-12; rm' }, { ...MELDING(), adopters: 'geen lijst' }]) assert.throws(() => valideer(x), /hits\.json/)
  const slecht = { ...MELDING(),
    adopters: [{ repo: 'acme/shop', pad: 'package.json' }, { repo: 'holistis/x', pad: 'a' }, { repo: 'aws/fiat-extension-for-x402', pad: 'a' }, { repo: 'a b/c', pad: 'a' }, { repo: 'acme/y', pad: '../../etc' }, null, 5],
    vermeldingen: [{ repo: 'acme/shop', url: 'https://evil.example/acme/shop/issues/5', titel: 'a' }, { repo: 'acme/shop', url: 'https://github.com/andere/repo/issues/5', titel: 'a' }, { repo: 'acme/shop', url: 'https://github.com/acme/shop/issues/5', titel: 'Goed @x #1' }, { repo: 'holistis/z', url: 'https://github.com/holistis/z/issues/1', titel: 'a' }],
    volg: [{ repo: 'aws/fiat-extension-for-x402', nummer: 70, reacties: 1.5, extern: -1, staat: 'open' }, { repo: 'andere/repo', nummer: 5, reacties: 1, extern: 1, staat: 'open' }, { repo: 'aws/agent-toolkit-for-aws', nummer: 962, reacties: 1, extern: 1, staat: 'wat anders' }],
    npm: 1.5, pypi: '5', ster: -1, beperkt: ['<b>x</b> @a'] }
  const ok = valideer(slecht)
  assert.deepEqual(ok.adopters, [{ repo: 'acme/shop', pad: 'package.json' }])
  assert.equal(ok.vermeldingen.length, 1); assert.equal(ok.vermeldingen[0].titel, 'Goed (at)x nr 1')
  assert.equal(ok.volg.length, 1); assert.equal(ok.volg[0].reacties, null); assert.equal(ok.volg[0].extern, null)
  assert.equal(ok.npm, null); assert.equal(ok.pypi, null); assert.equal(ok.ster, null); assert.match(ok.beperkt[0], ASCII_VEILIG)
  // een naam of adres dat als tekst door de vorm komt maar zelf geen tekst is (bijvoorbeeld een lijst met een element) wordt niet doorgelaten
  const vreemd = valideer({ ...MELDING(), adopters: [{ repo: ['acme/shop'], pad: 'package.json' }, { repo: 'acme/shop', pad: ['package.json'] }], vermeldingen: [{ repo: 'acme/shop', url: ['https://github.com/acme/shop/issues/5'], titel: 'a' }, { repo: ['acme/shop'], url: 'https://github.com/acme/shop/issues/5', titel: 'a' }], pijn: [{ repo: { toString: () => 'acme/shop' }, url: 'https://github.com/acme/shop/issues/6', titel: 'a' }] })
  assert.deepEqual([vreemd.adopters.length, vreemd.vermeldingen.length, vreemd.pijn.length], [0, 0, 0])
  assert.equal(valideer({ ...MELDING(), adopters: Array.from({ length: 200 }, (_, i) => ({ repo: `acme/r${i}`, pad: 'package.json' })) }).adopters.length, 40)
})

test('vergelijk: een nieuwe bouwer, vermelding of pijnmelding en een reactie van een ander of een statuswijziging zijn nieuw; wat al gezien is en wat nul is niet', () => {
  const m = valideer(MELDING())
  const leeg = vergelijk(null, { ...m, volg: [] })
  assert.equal(leeg.adopters.length, 1); assert.equal(leeg.vermeldingen.length, 1); assert.equal(leeg.nieuw, 2)
  assert.equal(vergelijk(null, m).volg.length, 0, 'nul reacties van anderen is geen signaal')
  const gezien = bijwerkenGezien(null, m)
  assert.equal(vergelijk(gezien, m).nieuw, 0, 'wat al gezien is meldt niets opnieuw')
  assert.equal(vergelijk(gezien, { ...m, adopters: [...m.adopters, { repo: 'acme/nieuw', pad: 'requirements.txt' }] }).adopters.length, 1)
  const reactie = { ...m, volg: m.volg.map((v) => (v.nummer === 70 ? { ...v, extern: 1 } : v)) }
  assert.equal(vergelijk(gezien, reactie).volg.length, 1, 'een reactie van een ander is nieuw')
  assert.equal(vergelijk(bijwerkenGezien(gezien, reactie), reactie).volg.length, 0, 'en daarna niet meer')
  const dicht = { ...m, volg: m.volg.map((v) => (v.nummer === 962 ? { ...v, staat: 'closed' } : v)) }
  assert.equal(vergelijk(gezien, dicht).volg.length, 1, 'een statuswijziging is nieuw')
  assert.equal(vergelijk(gezien, { ...m, volg: m.volg.map((v) => ({ ...v, extern: null })) }).volg.length, 0, 'onbekend (n/a) telt niet als reactie')
  const eerste = { ...m, volg: m.volg.map((v) => (v.nummer === 962 ? { ...v, extern: 2 } : v)) }
  assert.equal(vergelijk(null, eerste).volg.length, 1, 'een eerste meting met reacties van anderen is nieuw')
})
test('bijwerkenGezien houdt de lijsten begrensd', () => {
  const m = valideer(MELDING())
  let z = null
  for (let i = 0; i < 60; i++) z = bijwerkenGezien(z, { ...m, adopters: Array.from({ length: 40 }, (_, j) => ({ repo: `a/r${i}-${j}`, pad: 'x' })), vermeldingen: Array.from({ length: 40 }, (_, j) => ({ ...m.vermeldingen[0], url: `https://github.com/a/b/issues/${i * 100 + j + 1}` })) })
  // 60 rondes van 40 geeft 2400 bouwers en 2400 berichten: de grens moet echt ingrijpen
  assert.equal(z.adopters.length, 500); assert.equal(z.items.length, 2000)
})

test('publiceer: maakt de bestanden, meldt alleen iets nieuws, herhaalt zich niet en houdt de melding veilig en kort', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'signalen-'))
  const map = fs.mkdtempSync(path.join(os.tmpdir(), 'signalen-in-'))
  const uitvoer = path.join(root, 'github-output.txt')
  const eerder = process.env.GITHUB_OUTPUT
  process.env.GITHUB_OUTPUT = uitvoer
  try {
    const hits = { ...MELDING(), vermeldingen: [{ repo: 'acme/shop', url: 'https://github.com/acme/shop/issues/5', soort: 'issue', bijgewerkt: '2026-12-10', titel: 'Ping @everyone [klik](https://evil.example) #7' }] }
    fs.writeFileSync(path.join(map, 'hits.json'), JSON.stringify(hits))
    const a = publiceer(map, { root })
    assert.equal(a.nieuw.nieuw, 2); assert.ok(a.body.length > 0)
    assert.match(a.body, /^[\x20-\x7e\n]*$/); assert.ok(!a.body.includes('@')); assert.ok(!/\[klik\]|<|`/.test(a.body))
    assert.ok(a.body.includes('https://github.com/acme/shop/issues/5')); assert.ok(a.body.includes('acme/shop (package.json)'))
    assert.equal(fs.readFileSync(path.join(map, 'issue-body.md'), 'utf8'), a.body)
    assert.match(fs.readFileSync(uitvoer, 'utf8'), /status=new/)
    const md = fs.readFileSync(path.join(root, 'SIGNALS.md'), 'utf8')
    assert.match(md, /\| 2026-12-12 \| 937 \| 511 \| 1 \| 1 \| 0 \| 0 \| 3 \|/); assert.match(md, /acme\/shop/)
    // dezelfde meting nog een keer: niets nieuws, dezelfde regel (geen dubbele rij)
    fs.rmSync(path.join(map, 'issue-body.md'))
    const b = publiceer(map, { root })
    assert.equal(b.nieuw.nieuw, 0); assert.equal(b.body, ''); assert.ok(!fs.existsSync(path.join(map, 'issue-body.md')))
    assert.match(fs.readFileSync(uitvoer, 'utf8'), /status=none/)
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'signals', 'history.json'), 'utf8')).rijen.length, 1)
    // een nieuwe week met een reactie van een ander
    const week2 = { ...hits, datum: '2026-12-19', volg: hits.volg.map((v) => (v.nummer === 70 ? { ...v, extern: 1 } : v)) }
    fs.writeFileSync(path.join(map, 'hits.json'), JSON.stringify(week2))
    const c = publiceer(map, { root })
    assert.equal(c.nieuw.nieuw, 1); assert.match(c.body, /comments by others/)
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'signals', 'history.json'), 'utf8')).rijen.length, 2)
  } finally { if (eerder === undefined) delete process.env.GITHUB_OUTPUT; else process.env.GITHUB_OUTPUT = eerder; fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(map, { recursive: true, force: true }) }
})
test('publiceer: een ontbrekend of kapot bestand stopt met een duidelijke fout en laat de bestaande bestanden ongemoeid', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'signalen-'))
  const map = fs.mkdtempSync(path.join(os.tmpdir(), 'signalen-in-'))
  try {
    assert.throws(() => publiceer(map, { root }), /missing or not JSON/)
    fs.writeFileSync(path.join(map, 'hits.json'), '{kapot'); assert.throws(() => publiceer(map, { root }), /missing or not JSON/)
    fs.writeFileSync(path.join(map, 'hits.json'), JSON.stringify({ datum: 'x' })); assert.throws(() => publiceer(map, { root }), /datum/)
    assert.ok(!fs.existsSync(path.join(root, 'SIGNALS.md')) && !fs.existsSync(path.join(root, 'signals')), 'bij een geweigerde meting wordt niets geschreven')
  } finally { fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(map, { recursive: true, force: true }) }
})
test('de tabel toont n/a voor wat niet te lezen was en houdt hoogstens 26 weken', () => {
  const rijen = Array.from({ length: 40 }, (_, i) => ({ datum: `2026-01-${String((i % 28) + 1).padStart(2, '0')}`, npm: i % 2 ? null : 5, pypi: null, adopters: 1, vermeldingen: 2, pijn: 0, reacties: 0, ster: null }))
  const t = tabel(rijen)
  assert.equal(t.split('\n').length, 2 + 26); assert.ok(t.includes('n/a'))
  assert.match(issueTekst({ adopters: [], vermeldingen: [], pijn: [], volg: [], nieuw: 0 }, { datum: '2026-12-12' }), /Never write to a project that did not ask/)
})
test('onze eigen berichten staan in de lijst van wat gevolgd wordt, en de repositories van de SDK zelf tellen niet als bouwer', () => {
  assert.deepEqual(VOLG.map((v) => `${v.repo}#${v.nummer}`).sort(), ['aws/agent-toolkit-for-aws#962', 'aws/fiat-extension-for-x402#70'])
  for (const r of ['aws/fiat-extension-for-x402', 'aws/fiat-extension-for-x402-py', 'holistis/agentic-commerce-check']) assert.ok(UITGESLOTEN_REPOS.has(r))
})
test('zonder opdracht of met een onbekende opdracht stopt de opdrachtregel met uitgangscode 2', () => {
  for (const args of [[], ['onzin', 'x'], ['measure']]) { const r = spawnSync(process.execPath, [TOOL, ...args], { encoding: 'utf8' }); assert.equal(r.status, 2, args.join(' ')); assert.match(r.stderr, /usage/) }
  const r = spawnSync(process.execPath, [TOOL, 'publish', path.join(os.tmpdir(), 'bestaat-niet-' + process.pid)], { encoding: 'utf8' })
  assert.equal(r.status, 2); assert.match(r.stderr, /STOP/)
})
