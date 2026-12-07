# Model Adaptation Verification - 2026-11-16

Status: scoped implementation and verification complete; not a release approval. No npm publication, installed-client replacement, production changes or real inference were performed.

## Implementation

- Percho source: `E:/Code/percho`, baseline `0f2dc76a021c9cfb9e429ec18e89dba0c3edd4f1`. Save/login/endpoint changes automatically confirm the catalog, revoke old identity snapshots, separate in-flight work by mutation, and publish the confirmation despite overlapping local panel reads. Failures remain visible and sanitized.
- Four new renderer failures were reproduced before the additional fix: identity retained after failed reads, local-first confirmation overwrite, network-first confirmation overwrite, and lost confirmation errors. All four pass afterward.
- Complete five-file host patch, prerequisites, normalized SHA-256 manifest and verifier are delivered in `host-patch/percho-key-confirmation/`. Clean fixed-baseline application and byte comparison with the host source both pass. Existing startup/SDK patch prerequisites are not overwritten.
- Registry `2026-11-16.1` contains 12 new exact-ID profiles: Terra, three GLM, two Kimi, six Gemini. References retain their provenance and never add unauthorized gateway candidates. Gemini uses the reviewed Chat Completions bridge, not the native Google adapter.
- Maintenance now includes `scripts/verify-model-references.mjs` and dynamically enumerated packed integration cases. Images, all advertised reasoning levels, tool continuation, identity revocation, overrides and reference opt-outs are covered by synthetic tests.

## Incomplete Capability Evidence

Of the original five new GPT/Grok models, only `gpt-6.1-terra` has a complete verified exact-ID profile. The following remain deliberately unselectable without a trusted explicit/host profile:

- `gpt-6.2-astra`
- `gpt-6.2-sol`
- `grok-4.7-fast`
- `grok-4.7-build-fast`

The separately discovered `glm-5.3-flashx` gap also remains `unverified_capabilities`. Public Pi catalogs checked on 2026-11-16 did not supply these exact records. Price records and similar model names were not treated as capability evidence. Vendor documentation verification was incomplete (OpenAI HTTP 403; xAI fetch failure; queried Z.ai page lacked the exact ID). `jev-latest` is excluded as a classifier.

## Verified Results

| Gate | Result | Scope |
| --- | --- | --- |
| Public reference verifier | 13 verified | 12 new profiles plus existing Fable; pinned hashes and copied fields |
| Model families/registry/compat tests | 52/52 | Includes every advertised thinking level and multimodal serialization |
| Percho renderer catalog tests | 67/67 | Real stores, synthetic IPC |
| Percho backend confirmation tests | 6/6 | 401/403/429/503, timeout, full/local refresh |
| Real Percho manifest key rotation | 1/1 source and 1/1 packed | Four loopback catalog GETs, zero inference requests, zero sessions |
| Final npm tarball verification | Pass | 15 allowlisted files, exact source bytes, no dependencies/launcher/secrets |
| Packed protocol manifest cases | 16/16 | Three existing provider references plus 13 bundled references, file-tool continuation |
| Packed host scenarios | 4/4 | Explicit/builtin profiles crossed with environment/login authentication |
| Plugin TypeScript and source lint | Pass | Current source and tests |
| Percho backend and renderer TypeScript | Pass | Backend plus renderer web tsconfig; not full Electron build |
| Percho five changed files lint | Pass | Targeted files only |
| Host patch base/apply/hash verification | Pass | Clean fixed-baseline snapshot plus local source |

The packed host scenarios initially could not locate Bash. They passed after adding the existing `D:/Git/bin` to the test process PATH only. The Windows sandbox could not initialize tsx's OS identity lookup; approved test runs used isolated fixture state outside that restriction.

## Non-Green Broader Checks

- Full unit command: **550 total, 516 passed, 34 failed, zero skipped/cancelled**. It completed naturally. Failures include original SDK composer admission tests, an existing managed-runtime manifest mismatch (`tests/.hermes-tmp.IB2HYe`), unpublished launcher/package assumptions and a Windows secret ACL test. They were not deleted, suppressed or all claimed as baseline-verified.
- Expanded relevant safety selection: **112 total, 108 passed, 4 failed**. The same four `provider-boundaries.test.ts` failures were reproduced from unchanged Git HEAD with the same installed host dependencies: **17 total, 13 passed, 4 failed**. They concern name-overlaid stale-model dispatch after key rotation and mismatched-API dispatch in the original Pi 1.4 composer. The established separate host admission patch remains required.
- Local logs are retained under `scratch/adaptation-*.log`, outside Git/npm delivery. They are evidence, not production guarantees.

No full desktop UI/installer validation, production inference, maximum context/output stress test, real-image understanding evaluation or provider-quality claim is made. The four requested GPT/Grok capability profiles are still incomplete. Release preparation must preserve these limitations and separately resolve the applicable host/test blockers.
