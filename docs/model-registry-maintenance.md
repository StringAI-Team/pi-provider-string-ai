# Model Registry Maintenance

## Ownership

- `src/catalog.ts` validates the authenticated gateway catalog. Only these exact IDs may be candidates.
- `src/model-profiles.ts` owns the versioned bundled capabilities and their provenance.
- `src/model-registry.ts` resolves explicit configuration, bundled profiles, then enabled host references.
- `src/provider.ts` owns authentication, atomic publication, invalidation and transport admission. Metadata must not grant permission.
- `src/model-diagnostics.ts` renders bounded, escaped, read-only diagnostics. Unknown models remain unselectable.

Disabled host reference sources are inspected only to explain a rejection. They never join the selectable candidate set or introduce ambiguity into enabled sources. An exact ID absent from both bundled and host metadata remains `missing_profile`, even when every reference switch is off.

## Add or Update a Model

1. Obtain the exact ID, protocol and capability evidence. Do not infer from a prefix, display name, `owned_by`, price availability or a previous model generation.
2. Add a bundled profile. Use `string-profile` only with String-specific evidence; otherwise use `plugin-reference` with `referenceProvider` and pinned upstream provenance. Keep references subject to the existing configuration switches.
3. Copy only supported fields. Do not copy upstream URLs, headers, credentials, sampling defaults, fallbacks, cache policies or session extensions. If the adapter cannot express required behavior, update and verify the adapter separately.
4. Record evidence, verification scope, source version and archive integrity; increment `MODEL_REGISTRY_VERSION`.
5. Test the exact ID with the oldest supported adapter, an empty host reference list, a newer host list, explicit overrides, aliases, disabled references, absent gateway permission, stale refreshes and revocation. Test supported reasoning levels and streaming/tool continuation.
6. Run type checks, focused tests and the packed manifest integration. Keep release files explicitly allowlisted; do not include unrelated launcher work.

Changing registry data invalidates shared-provider reuse. Reload in a fresh runtime or restart the host when it reports an implementation conflict. Do not replace another session's active provider automatically.

## Fable 5.2 Reference

- Package: `@earendil-works/pi-ai@1.5.2`
- File: `dist/providers/data/anthropic.json`
- Retrieved and SHA-512 checked: 2026-11-11
- Integrity: `sha512-2tWPSnV3qzfiDIY3aWluBag3vC++Vs+VsXt/UquSU5onPMohPih72FUhIhaqmDdMYubOgB3Byl9uF4Vk40JLvQ==`
- The archive was inspected as data without installing or executing it.
- This is an upstream capability and USD cost reference, not a live String request or account price verification.
- Only `forceAdaptiveThinking` is copied from its compatibility object. Mid-conversation extensions, strict-tool extensions, fallback models and prompt-cache declarations are not enabled.

## Boundaries

The registry is shipped with the plugin, not downloaded during startup or refresh. A future remote metadata channel needs independent schema/version/integrity validation, rollback and a last-known-good metadata cache. Such a cache must never restore a Key's revoked authorization catalog. Account prices remain separate.

The original host's provider-composer admission limitations remain unchanged. Key rotation automation is a separate Percho delivery in `host-patch/percho-key-confirmation/`; installing this plugin alone does not patch the desktop host.

## Registry 2026-11-16.1

Exact bundled additions (12):

| Family | Exact IDs | Gateway API |
| --- | --- | --- |
| OpenAI | `gpt-6.1-terra` | `openai-responses` |
| GLM | `glm-5.2`, `glm-5.3`, `glm-5.3-flash` | `openai-completions` |
| Kimi | `kimi-k3`, `kimi-k3.1-pro` | `openai-completions` |
| Gemini | `gemini-3.6-flash`, `gemini-3.7-flash`, `gemini-3.8-flash`, `gemini-4-argon`, `gemini-4-carbon`, `gemini-4-hydrogen` | `openai-completions` bridge |

All except Carbon/Hydrogen use exact records from the integrity-pinned `pi-ai@1.5.2` archive above. Carbon/Hydrogen use the Pi official Google catalog, retrieved 2026-11-16, Last-Modified `Fri, 13 Nov 2026 13:56:53 GMT`, SHA-256 `8b8062b99dd988a9ff70eba8bbce6b80030972f278c3255536daaba03517783a`. These remain upstream references, not String-specific measured limits or billing promises.

GLM requires Z.ai thinking format and tool streaming. Kimi preserves assistant reasoning content in tool continuation. Gemini's native API is deliberately not enabled: the old Pi adapter lacks the controlled-fetch boundary required here. The bridge is explicit and reviewed against String's `gateway_handler_chat_completions.go` and `gemini_chat_completions_compat_service.go`; Gemini 4 medium and Hydrogen xhigh are not advertised because the gateway reduces them to high. Native thought signatures are not claimed.

The original five-model request was Terra, GPT-6.2 Astra/Sol, and Grok 4.7 Fast/Build Fast. Only Terra currently has a complete pinned exact-ID reference. `gpt-6.2-astra`, `gpt-6.2-sol`, `grok-4.7-fast`, `grok-4.7-build-fast`, plus the separate GLM family gap `glm-5.3-flashx`, remain `unverified_capabilities`. A price entry or advertised name is not evidence of input types, context/output limits, reasoning controls, or tool continuation. `jev-latest` is a classifier and remains `unsupported_type`.

`useBuiltinModels` enables the reviewed extra bundled families, not arbitrary host catalogs for those families. The legacy OpenAI-only switch does not enable them. Newer host exact-ID references can still satisfy a metadata gap via the existing supported-source policy; explicit user profiles retain priority. Authorization still comes exclusively from the authenticated gateway catalog.

### Reproducible Checks

```sh
node scripts/verify-model-references.mjs
node --import tsx --test tests/model-families.test.ts tests/model-registry.test.ts tests/profile-compat.test.ts
```

The first command fetches only public metadata into memory, validates fixed archive/response hashes and exact profile fields, and reports pending IDs. It does not read credentials, install or execute downloaded packages, write profiles, or make inference requests. A changed response hash fails closed and requires review; it is not a background updater.

The offline tests cover empty old-host metadata, explicit overrides, switches/aliases, every advertised thinking level, SSE/tool continuation, and key rotation. `verify-package.mjs` derives its manifest cases from bundled profiles, so future additions cannot silently miss packed tests. Synthetic protocol tests validate serialization and lifecycle, not real model quality or maximum limits.
