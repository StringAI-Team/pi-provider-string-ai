# beta.12 Release Verification - 2026-11-16

## Scope

`pi-provider-string-ai@0.1.0-beta.12` adds Windows named-key login and 12 exact model capability profiles. The repository also delivers the matching Percho key-confirmation patch. The npm package has 19 allowlisted files, including the reviewed DPAPI bridge; it does not include the independent launcher, host patches, test fixtures, credentials, local evidence, or dependencies.

The release uses the `beta` channel. `latest` is intentionally unchanged. The requested order is feature PR first, then publication of the tested artifact from that PR's source. Creating a PR does not authorize merging it, deploying Percho, changing the main site, or replacing installed clients.

## Verified Gates

| Gate | Result |
| --- | --- |
| TypeScript and source lint | Pass in the working tree and a staged-only snapshot without the unpublished launcher |
| Named login, model families, registry and metadata/compatibility | 78/78 passed |
| Public capability provenance | 13 exact reference profiles verified against pinned hashes and fields |
| Actual packed Pi host/tool loops | 4/4 passed |
| Actual packed multi-protocol manifest/tool loops | 16/16 passed |
| Actual packed named-key login | Pass: real Windows DPAPI, A/B group isolation, native automatic refresh, failed-key preservation |
| Actual Percho key rotation | Pass from source and packed manifest; four loopback catalog GETs, zero inference requests |
| Percho renderer confirmation tests | 67/67 passed |
| Percho backend confirmation tests | 6/6 passed |
| Percho patch integrity | Clean fixed-baseline application and patched file/prerequisite hashes passed |
| Historical account integration cases | 14/14 passed on their pinned Node v22.23.2 runtime |
| Strict tarball file/byte verification | Pass, 19 exact allowlisted files |
| Documentation validation | Pass using an existing managed Python interpreter |
| Staged credential scan | No supplied npm token or credential-pattern match; credential values were not logged |
| Expanded release unit tests | 494 cases: 464 passed, 30 failed; all 30 failure names match unchanged baseline, with no additional failures |
| Clean submitted-source integration, Node v22.23.2 | 46 cases: 45 passed, one existing composer-boundary failure; no skipped/cancelled cases |
| Clean submitted-source npm verification, Node v22.23.2 | Pass: 19 files, four host loops, 16 protocol loops, real DPAPI named-key login |

## Baselines and Limits

The unchanged Git baseline `e3abb94` was tested with the same installed dependencies under Node v24.21.0: 411 unit tests, 381 passes, 30 failures. Its failures cover the previously documented original SDK composer admission behavior and local demo/runtime fixture assumptions. The original `boundaries.test.ts` integration failure was independently reproduced from that unchanged baseline. These host problems are not claimed as fixed by this plugin release.

An initial expanded integration run on Node v24.21.0 had 46 cases, 31 passes and 15 failures. Fourteen failures were exact runtime-version assertions expecting v22.23.2; all fourteen passed unchanged when rerun with a separately downloaded, SHA-256-verified Node v22.23.2 runtime. The remaining composer boundary failure also occurs on the unchanged baseline. No installed Node version was replaced, and no failing assertion was removed.

The first clean-source Node v22.23.2 integration run overlapped other Windows storage suites and reported one additional generic protected-storage failure during named-key login (44/46 passed). The clean-source package verifier passed its real DPAPI login, and the entire integration suite rerun sequentially passed that case (45/46). The isolated failure is retained as an intermittent storage/test-load risk; contention is not established as its cause. No production timeout, retry, or ACL checks were weakened to obtain passing results.

The frozen clean-source archive SHA-256 is `8f3bedca5a8a9595fd07376db607a609388d730fa1a53994e99e80013aa740f9`. Its 19 source files match the PR content, with Git checkout line-ending normalization accounted for. Publication must use this exact archive and verify the registry integrity and downloaded bytes. The feature PR is [#10](https://github.com/priestwanderer/pi-provider-string-ai/pull/10); it is not automatically merged.

The named-key library is Windows-only. Its DPAPI protection does not change the host's own active-credential storage. Switching credentials does not isolate history between sessions sharing one runtime. Percho's direct key form does not gain a named-key selection UI through this npm package; its automatic catalog confirmation requires the companion host patch to be separately deployed.

Four requested GPT/Grok profiles and `glm-5.3-flashx` still lack complete exact capability evidence; they remain `unverified_capabilities`. This release does not claim production inference, maximum-context testing, full Electron UI/installer validation, or completion of those missing profiles. Earlier adaptation-only results remain recorded separately in `model-adaptation-verification-2026-11-16.md`.
