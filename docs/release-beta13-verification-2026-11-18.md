# beta.13 Release Verification - 2026-11-18

## Scope

This release changes the default official-endpoint setup from exact-profile-only discovery to Key-catalog-driven chat discovery. Explicit model lists, custom endpoints and reference opt-outs retain strict behavior unless `autoDiscoverModels: true` is set. Supported declared protocols are validated; otherwise existing exact profiles enrich known IDs and previously unknown IDs use the String Chat Completions compatibility endpoint. No protocol retries or model-ID rewriting are introduced.

Missing metadata uses client operating defaults: 32,768 context, 4,096 output, text only, no extra reasoning controls, and unknown estimated cost represented as zero (not free billing). Explicit nonchat entries and known legacy nonchat series are excluded; an entirely untyped unknown ID can still be rejected by the service. Real model quality, maximum limits and every production alias are not claimed as verified.

The default setup confirms the catalog at session startup and checks every five minutes while idle. Refresh is shared by native provider identity across session facades, respects host network policy and `PI_OFFLINE`, cancels after the last session closes, and does not auto-select a model. Stored and environment credentials use native auth resolution; Key rotation and revocation still discard old authorization. Percho zero-session and direct-settings activation still require host integration.

GPT-6.2 Astra/Sol receive pinned exact reference profiles from the Pi official public OpenAI catalog. Model-picker names no longer contain reference suffixes; compact price labels retain input/output credits per million tokens, Key multiplier and model multiplier. Floating-point tails, cache prices, conditions and timestamps are removed from the picker, while diagnostic sources and underlying account data remain intact.

## Verification

| Gate | Result |
| --- | --- |
| TypeScript and Biome source lint | Pass |
| Markdown structural validation | Pass |
| Fixed upstream hashes and field comparison | 15 exact profiles verified |
| Core production-related unit suites | 412 total, 408 passed, four unchanged original-SDK SEC-01 failures |
| Original source `39e6fcf` composer-boundary suite | Same four SEC-01 failures reproduced with identical dependencies |
| Actual packed Pi 1.4 host read/edit/write/bash loops | 4/4 passed, environment and stored login, explicit and reference profiles |
| Actual packed multi-protocol manifest/file-tool loops | 21/21 passed, including an unseen ID and both Grok 4.7 suffix IDs using compatibility transport |
| Actual packed automatic startup/login/Key rotation/revocation | 2/2 passed, stored and environment credentials |
| Actual packed named-Key login with Windows DPAPI | 1/1 passed, A/B group isolation and failed-candidate preservation |
| Pi 1.5.2 isolated peer runtime, final packed plugin | 41/41 passed, exact GPT profiles, automatic catalog, all 21 protocol loops, startup/rotation, compact labels |
| Native rendered ModelSelector and bundled CLI | 2/2 passed; selector widths 80/120/240, no overflow or removed verbose suffixes |
| Strict tarball file and byte verification | 21 exact allowlisted files, no launcher/host patch/credentials/dependencies/tests |

Frozen archive SHA-256: `22bb12244f42dc59514a988950585d444279dd5b51587637eaba2b56d5b1d192`. Publication must use this exact tested archive and verify registry integrity and downloaded bytes. Tests and this report are outside the published package.

Test commands include `npm run check`, `npm run lint`, `node scripts/verify-model-references.mjs`, `python scripts/validate-docs.py`, `node scripts/verify-package.mjs`, and targeted `node --import tsx --test` runs. Package and account integration use the existing verified Node v22.23.2 runtime. Git Bash is added only to the test process PATH; no user installation is changed. All model and account request tests use synthetic fixtures. No real customer Key or inference request was used.

## Limits and Earlier Attempts

The initial package check lacked Git Bash in PATH; it passed after using the inspected `D:/Git/bin` only for test processes. New regression tests first reproduced the missing-profile failure. Real startup integration caught use of a runtime API not exposed through the extension registry facade; the implementation now uses its public `getProviderAuth` method. Native login completion starts a background refresh, so tests await that actual refresh rather than asserting before it completes.

An earlier all-unit attempt was stopped when the user redirected the discussion, and is not reported as complete. This release reran the core production suites, not unrelated demo/host-patch suites or the entire slow storage suite; the actual packed DPAPI flow was independently rerun to completion. Unchanged SEC-01 original SDK composer admission defects remain documented and are not fixed by catalog/UI work.

The change does not deploy String servers or Percho, does not merge PRs automatically, and does not upgrade the user's global Pi installation. It is submitted as a feature/fix PR before npm publication; latest and beta are intended to point to the verified beta.13 artifact.
