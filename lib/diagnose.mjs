// Vertaalt de uitslagen van de verkopers-zelfcontrole naar de zes bekende verkopersfouten uit de eigen probleemoplossingspagina van AWS
// (agent skill aws-marketplace-agentic-commerce: references/troubleshooting.md, references/seller-keys.md en SKILL.md stap 6).
// Zuivere functie: krijgt de uitslagen en de waarnemingen, geeft per fout een stand. Alle tekst hieronder is vast: er komt nooit tekst uit een antwoord van de verkoper in terecht.
// Stand: INDICATED (een regel wijst erop), NOT INDICATED (de regels die erover gaan slagen), NOT CHECKED (de regel kon niet draaien) of CANNOT BE SEEN FROM OUTSIDE (niet te zien zonder echte betaling).
export const SRC_SKILL = 'AWS agent skill, troubleshooting reference'

export const MODES = [
  { id: 'F1', title: 'The key that signs the quotes is not the key the verifier resolves (AWS reason invalid_quote)',
    fix: 'Register one key on the listing and use that same key in the signer and in the verifier. The key set must contain the kid of the quote. After a key rotation wait at least an hour before you sign with the new key.' },
  { id: 'F2', title: 'The first 402 is a 500 with nothing in the log (often a KMS permission granted on the alias address instead of the key address)',
    fix: 'Grant kms:Sign and kms:GetPublicKey on the key address (arn:aws:kms:...:key/<id>), not on the alias address. IAM accepts the alias address without error and never matches it. A 500 can also have other causes: read the log of the seller.' },
  { id: 'F3', title: 'The issuer of the quote differs from the URL registered on the listing (AWS reason invalid_payment)',
    fix: 'The service URL given to the signer is the iss of the quote and must equal the endpoint URL registered on the listing, exactly as buyers call it. Pass --service-url to compare with the registered URL; without it the tool compares with the address it checked.' },
  { id: 'F4', title: 'The URL the server sees differs from the public URL buyers call (AWS reason dpop_invalid)', unseen: true,
    fix: 'Needs a real payment, so this tool cannot see it. Log the URL the framework reports for a request and compare it with the public URL. Behind a proxy forward the original host and scheme and trust forwarded headers only from your own proxy.' },
  { id: 'F5', title: 'The same payment can be used again (verification is stateless; the AWS reason payment_replayed only exists if you add your own check)', unseen: true,
    fix: 'Needs a valid payment, so this tool cannot see it. Record each verified payment id in a store shared by all instances and refuse a repeat. Refusing a forged token (check A03) does not prove replay protection.' },
  { id: 'F6', title: 'A HEAD request runs the paid route',
    fix: 'Express and Flask answer HEAD with the GET handler. Key the route for all methods or refuse HEAD, as the AWS skill describes in step 6.' },
]

export function diagnose(rows, obs = {}, cfg = {}) {
  const st = (id) => (rows.get(id) || {}).status
  const bad = (id) => st(id) === 'FAIL' || st(id) === 'WARN'
  return MODES.map((m) => {
    const o = { id: m.id, title: m.title, source: SRC_SKILL, evidence: [] }
    if (m.unseen) return { ...o, state: 'CANNOT BE SEEN FROM OUTSIDE', fix: m.fix }
    let state
    if (m.id === 'F1') {
      o.evidence = ['Q03', 'J05', 'Q15'].filter(bad)
      state = o.evidence.length ? 'INDICATED' : st('Q15') === 'PASS' ? 'NOT INDICATED' : 'NOT CHECKED'
      // met een zelf opgegeven publieke sleutel is alleen vergeleken met die sleutel, niet met de sleutel die de verificatie bij AWS gebruikt
      if (state === 'NOT INDICATED' && cfg && cfg.publicJwk) o.note = 'checked against the public key you passed, not against the key the verifier resolves'
    } else if (m.id === 'F2') {
      const r0 = obs.unpaid && obs.unpaid[0]
      if (!r0 || r0.error) state = 'NOT CHECKED'
      else if (r0.status >= 500) { state = 'INDICATED'; o.evidence = ['R01'] } else state = 'NOT INDICATED'
    } else if (m.id === 'F3') {
      o.evidence = ['Q06'].filter(bad)
      state = o.evidence.length ? 'INDICATED' : st('Q06') === 'PASS' ? 'NOT INDICATED' : 'NOT CHECKED'
      if (st('Q06') === 'WARN') o.note = 'unconfirmed: compared with the address that was checked, pass --service-url to compare with the registered URL'
    } else if (m.id === 'F6') {
      o.evidence = ['A01'].filter((id) => st(id) === 'FAIL')
      state = o.evidence.length ? 'INDICATED' : st('A01') === 'PASS' ? 'NOT INDICATED' : 'NOT CHECKED'
      if (state === 'NOT CHECKED') { const r = rows.get('A01'); o.note = r && r.status === 'SKIP' ? r.message : r && r.status === 'WARN' ? 'the HEAD request got no answer' : 'the HEAD request was not judged' }
    }
    return { ...o, state, ...(state === 'INDICATED' ? { fix: m.fix } : {}) }
  })
}
