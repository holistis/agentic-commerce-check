# agentic-commerce-check

A small, separately written test implementation of selected validation and parsing rules of the AWS Marketplace Agentic Commerce `exact` scheme (quote token, payment token, DPoP proof, price parsing), plus extra test vectors, mostly negative and edge cases, that the shared AWS fixture set does not contain. The implementation (`lib/verify.mjs`) uses only the Node standard library; the test workflow around it needs the AWS packages and, for Python, a venv.

This is a compatibility and test-coverage project, not an independent audit or vulnerability assessment. It was developed using AWS documentation and AWS-authored fixtures. Matching the fixtures shows compatibility with those fixtures, not correctness, and no claim is made that the AWS SDKs or the scheme are free of vulnerabilities.

Not affiliated with AWS. Not a replacement for the AWS SDKs. Test keys only.

Cite as: Abdellah Ouadoudi, github.com/holistis, 2026-12-11.

## What is here

- `lib/verify.mjs`: our own implementation, Node standard library only (`node:crypto`). It was written from the AWS documentation and AWS's shared cross-language fixtures. We read those fixtures before building, so this is vector-informed, not spec-only, and it is our own review, not an independent audit.
- `test/aws-fixtures.mjs`: runs the shared fixtures of `aws/fiat-extension-for-x402` (`test/fixtures/cross-lang`, commit `db190e1`) against `lib/verify.mjs`. At that commit the AWS fixture README says no other SDK consumes these files yet. The AWS files are not copied into this repository (Apache-2.0, see their repository); point `AWS_FIXTURES` at a local copy.
- `vectors/gap-vectors.json`: 27 extra cases with fixed token bytes and our own test keys (17 verifier, 10 DPoP). Each case names the rule it tests and where that rule comes from (an RFC or the AWS documentation). Expected outcomes follow that rule, not any implementation. Other SDKs can run the file as is.
- `test/mutatie.mjs`: removes or changes one rule at a time in `lib/verify.mjs` and re-runs the tests. A rule that no test notices is a gap in the test set.
- `test/gaps.mjs` and `test/gaps_py.py`: run the gap vectors against our code, the published `@aws/fiat-extension-for-x402` and the published `fiat-extension-for-x402` for Python.

## Results (2026-12-11)

<!-- claim:fixtures pass=55 total=55 -->
- Shared AWS fixtures: 55 of 55 cases agree with our implementation.
<!-- claim:gapvectors total=27 -->
- Gap vectors: 27 cases. Our implementation matches the expected outcome on all 27.
<!-- claim:sdks ts=26 py=26 total=27 -->
- Published SDKs against the gap vectors: `@aws/fiat-extension-for-x402` 1.0.3 agrees on 26 of 27, `fiat-extension-for-x402` 1.0.2 (Python) agrees on 26 of 27. Both differ on the same case: a DPoP proof whose `iat` is a string of digits is accepted (RFC 9449 expects a number). The AWS fixture README already lists a digit-string `iat` as a known lenient case for payment tokens; it does not say the same for DPoP proofs. This is a hardening note, not a vulnerability.
<!-- claim:mutations total=31 aws=15 gap=12 survive=4 -->
- Mutation matrix: 31 rule mutations of our implementation. The shared AWS fixtures alone notice 15. Our gap vectors notice 12 more. 4 survive both. For each of those four (missing `kid`, key curve versus algorithm, key `alg` versus token `alg`, signature length) another check still rejects the inputs we tried, so they look redundant for the cases examined; we did not prove semantic equivalence. The shared AWS fixtures contain valid signed examples, so signatures, the quote binding and `ath` are exercised in the passing direction. What they do not contain are negative cases for these rules: a tampered or wrongly signed payment token, quote or DPoP proof, a payment token that carries a different quote, an expired quote, a wrong `ath`, `typ` or missing `jti`, and a private key in the DPoP header. The AWS SDK test suites may cover some of these elsewhere; this only concerns the shared fixture set that other SDKs are meant to consume.

## Seller self-check

`tools/seller-check.mjs` looks at an Agentic Commerce seller from the outside, before the listing is submitted. It reads the answer to an unpaid request (status, payment requirements, quote token), checks the quote against the rules in the AWS SDK README and the shared fixtures, and checks the seller's public key set. With `--active` it also sends three refusal probes: a HEAD request, a garbage payment header, and a payment token signed by a throwaway key (nothing is paid). A seller that lets one of these through is not checking payments.

```
node tools/seller-check.mjs --url https://api.example.com/weather --confirm-own-endpoint
node tools/seller-check.mjs --url https://api.example.com/weather --confirm-own-endpoint --active --product-id prod-xxxx
node tools/seller-check.mjs --url https://api.example.com/weather --from-file saved.json    # judges a saved answer, no network
node tools/seller-check.mjs --self-test                                                    # runs the check against a local mock seller with planted faults
```

Use it only on an endpoint you operate or may test in writing. Without `--active` it sends two unpaid GET requests and one request for the JWKS; `--active` adds a HEAD request, one request with a garbage payment header and one with the throwaway-key token. It follows no redirects, stops an answer after 10 seconds or 256 KB, never fetches an address that comes out of an answer, and refuses a public key file that holds private key fields. A quote signed with a KMS key has no JWKS: export the public key as a JWK and pass `--public-jwk`. The tool looks for the key set at `/.well-known/jwks.json` on the origin it checks; if yours lives elsewhere, pass the full address with `--jwks-url` (on another origin this needs `--confirm-own-endpoint` as well). Your server will log the probes, and the x402 library logs a warning for the garbage header. Each unpaid request makes the seller sign a fresh quote, so with a KMS key the probes cost a few signing calls. The key set must not sit behind the payment middleware; if it answers 402 the report says so.

Every line of the report is PASS, FAIL, WARN or SKIP. A PASS, FAIL or WARN line names the rule and where the rule comes from; a SKIP line says why the check could not run. FAIL is used where the AWS SDK README or the AWS fixtures state the rule, or where it follows from the signature and format rules. WARN is used for SDK behaviour that another correct implementation could differ from, for a heuristic of this tool, and for something the tool could not read. SKIP means the check could not run; the report says so loudly when that leaves the quote signature unverified. The exit code is 1 on any FAIL. Every entry in `accepts` with scheme exact on network aws:base is checked, not only the first.

<!-- claim:sellercheck checks=39 cases=59 mutations=66 caught=66 -->
- Tested against a mock seller: 39 checks, 59 cases (correct sellers and planted faults, each fault has to show up at its own check). Each check was also weakened, one at a time: it always passes, and where it can fail, a FAIL becomes a WARN. That makes 66 weakenings, and 66 of them turn a test red.
<!-- claim:reference sdk=1.0.3 core=2.34.0 middleware=2.34.0 express=5.3.0 fail=0 warn=0 pass=39 -->
- Tested against a real seller built with the published AWS SDK (`@aws/fiat-extension-for-x402` 1.0.3, `@x402/core` 2.34.0, `@x402/express` 2.34.0, express 5.3.0, throwaway P-384 key, run on 127.0.0.1 by `test/reference-seller.mjs`): 0 FAIL, 0 WARN, 39 PASS, so a correct seller is not turned away. The forged payment token was refused with `invalid_payment`.

What this does not tell you: the checks come from the AWS SDK README, the shared fixtures and one SDK-built seller. We do not know what AWS looks at when it reviews a listing, so passing here is not a promise of approval. Quote signatures are verified for ES256, ES384, ES512 and RS256 keys. Not covered: replay protection of payment ids and DPoP proofs, the facilitator and settlement calls, key custody and rotation, proxy and host handling, throttling, and the Marketplace listing itself.

## Tracker

[TRACKER.md](TRACKER.md) records, per published release of the two AWS SDKs, how many of the gap vectors the SDK agrees with. A weekly job (`.github/workflows/tracker.yml`) installs the latest releases, runs the vectors and adds a row only when a version or an outcome changes. The numbers in the Results section above are the 2026-12-11 snapshot; the tracker is the running record. It is a compatibility measurement, not an audit.

## Test the tester

Four of our own first vectors tested the wrong rule: a quote was signed twice, which produced two different signatures and made the payment-token binding check fire instead of the intended rule. The mutation matrix found this. The expected reason for an expired quote was also wrong at first (`invalid_quote` instead of AWS's documented `quote_expired`); running the published SDKs found that.

## Run it

```
node tools/make-gap-vectors.mjs          # only if vectors/gap-vectors.json is missing; the tokens are fixed bytes, never regenerate
AWS_FIXTURES=<folder with the AWS fixtures> node test/aws-fixtures.mjs
node test/gaps.mjs
AWS_PKG=<node_modules/@aws/fiat-extension-for-x402> node test/gaps.mjs
python test/gaps_py.py                   # in a venv with fiat-extension-for-x402 and freezegun
AWS_FIXTURES=<folder with the AWS fixtures> node test/mutatie.mjs
node tools/claims.mjs                    # checks the numbers in this README against the evidence files
node --test test/tracker.test.mjs        # the tracker tool must reject malformed measurements
node --test test/seller-check.test.mjs   # the seller self-check against a mock seller with planted faults
node tools/seller-check.mjs --self-test
AWS_SELLER_DEPS=<folder with node_modules holding the four pinned packages> node test/reference-seller.mjs
node test/seller-mutatie.mjs             # weakens every self-check rule in turn, each weakening must turn a test red
```

## Not covered

The facilitator verify and settle calls, the KMS and JWKS key resolvers, replay protection of the payment id across requests (stateful), HEAD requests on paid routes, proxy and forwarded-host handling, throttling, and everything on the AWS Marketplace side. A passing run is not a certification of any seller endpoint.

## License

MIT. The names AWS, AWS Marketplace and x402 belong to their owners.

## Contact

Questions or private reviews of Agentic Commerce endpoints: tokenizen.nl/work-with-us
