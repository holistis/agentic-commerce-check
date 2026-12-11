# AWS Agentic Commerce SDK tracker

How many of our 27 negative and edge case vectors (vectors/gap-vectors.json) the published AWS SDKs agree with, per release. A new row appears when a version or an outcome changes. This is a compatibility measurement, not an audit, and a difference is not necessarily a defect.

| Date | TypeScript (@aws/fiat-extension-for-x402) | Python (fiat-extension-for-x402) |
|---|---|---|
| 2026-12-11 | 1.0.3: 26 of 27 | 1.0.2: 26 of 27 |

Differences in the latest row:
- TypeScript 1.0.3: D09 proof: iat is a string of digits
- Python 1.0.2: D09 proof: iat is a string of digits
