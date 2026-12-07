# Percho Key Rotation Catalog Confirmation

This is a host-source patch, not an npm runtime hook. It accompanies registry `2026-11-16.1` and is not included in the plugin tarball. It has already been applied to the local `<path-to-percho>` source checkout, not to an installed desktop application.

## Exact Baseline

- Host commit: `0f2dc76a021c9cfb9e429ec18e89dba0c3edd4f1`.
- This baseline already includes provider startup and host refresh coordination. Do not apply the older `percho-provider-startup` patch again on this baseline.
- `manifest.json` binds all five changed files and package/lock/SDK-patch prerequisites. Hashing normalizes CRLF to LF only.
- Use `percho-key-confirmation.patch` as the complete delivery. Intermediate development fragments are not part of this release; do not apply additional patches on top of it.

## Behavior

Credential save, successful interactive login, custom-provider changes and endpoint changes perform a local identity refresh followed by bounded full network confirmation. Credential/provider removal stays local. Full refresh retains other providers' filtering instead of using the old SDK's unsafe partial refresh path.

The renderer invalidates pre-mutation publications immediately. Network work is shared only within the same mutation epoch. A superseded save cannot start another confirmation; overlapping local panel reads cannot overwrite the automatic confirmation or hide its failure. Previous provider snapshots and connection-test badges are cleared after mutation even if local reload fails. No model is automatically selected or written as a default.

Backend provider failures and timeouts are reported with sanitized messages; raw SDK errors and credentials are not interpolated. A confirmation failure does not undo a successfully saved credential. Local/SSH stores retain their environment scope. Ordinary panel reads do not trigger new retries.

## Apply and Verify

Use a separate clean checkout at the exact commit. Preserve existing user edits; do not force-apply or reset a dirty host.

```sh
node <plugin>/host-patch/percho-key-confirmation/verify.mjs <host> base
git -C <host> apply --check <plugin>/host-patch/percho-key-confirmation/percho-key-confirmation.patch
git -C <host> apply <plugin>/host-patch/percho-key-confirmation/percho-key-confirmation.patch
node <plugin>/host-patch/percho-key-confirmation/verify.mjs <host> applied
```

From the host's respective workspace packages, run the existing Vitest and TypeScript commands:

```sh
npm run test --workspace packages/desktop -- src/renderer/src/stores/settings-catalog.test.ts
npm run test --workspace packages/backend -- test/settings-catalog-confirmation.test.ts
npm run typecheck --workspace packages/desktop
```

The plugin integration requires an existing temporary directory and host source path:

```powershell
$env:TMPDIR = $env:TEMP
$env:STRING_AI_TEST_PERCHO = '<path-to-percho>'
node --import tsx --test tests/integration/percho-key-confirmation.test.ts
```

Validation uses real renderer stores and backend/manifest entrypoints with synthetic credentials. It does not launch the Electron UI, change installed applications, contact production with a Key, or send real inference. The generic SDK composer admission limitation still requires its existing separate patch.
