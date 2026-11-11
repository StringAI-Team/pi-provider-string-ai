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

The Percho startup patch and the original host's provider-composer admission limitations are unchanged by this model-data fix.
