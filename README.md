# agentic-commerce-quote-check

A small, dependency-free second implementation of the wire rules of the AWS Marketplace Agentic Commerce `exact` scheme (quote token, payment token, DPoP proof, price parsing), plus extra test vectors for rules the shared AWS fixtures do not exercise.

Not affiliated with AWS. Not a replacement for the AWS SDKs. Test keys only. No vulnerability was found.

Cite as: Abdellah Ouadoudi, github.com/holistis, 2026-12-11.

## What is here

- `lib/verify.mjs`: our own implementation, Node standard library only (`node:crypto`). It was written from the AWS documentation and AWS's shared cross-language fixtures. We read those fixtures before building, so this is vector-informed, not spec-only, and it is our own review, not an independent audit.
- `test/aws-fixtures.mjs`: runs the shared fixtures of `aws/fiat-extension-for-x402` (`test/fixtures/cross-lang`, commit `db190e1`) against `lib/verify.mjs`. The AWS files are not copied into this repository (Apache-2.0, see their repository); point `AWS_FIXTURES` at a local copy.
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
- Mutation matrix: 31 rule mutations of our implementation. The shared AWS fixtures alone notice 15. Our gap vectors notice 12 more. 4 survive both, and all 4 are equivalent: the removed check is defense in depth and the outcome stays the same (missing `kid`, key curve versus algorithm, key `alg` versus token `alg`, signature length). Rules the shared AWS fixtures do not exercise include the payment token, quote and DPoP signature checks, the binding of the payment token to its quote, quote expiry, DPoP `ath`, `typ`, `jti` and private-key-in-header. The AWS SDK test suites may cover some of these elsewhere; this only concerns the shared fixtures that other SDKs are meant to consume.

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
```

## Not covered

The facilitator verify and settle calls, the KMS and JWKS key resolvers, replay protection of the payment id across requests (stateful), HEAD requests on paid routes, proxy and forwarded-host handling, throttling, and everything on the AWS Marketplace side. A passing run is not a certification of any seller endpoint.

## License

MIT. The names AWS, AWS Marketplace and x402 belong to their owners.
