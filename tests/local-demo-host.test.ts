import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
const ownRoot = resolve(import.meta.dirname, '..');
const repo = /[\\/]\.runtime[\\/]pi-local[\\/]workspace$/.test(ownRoot) ? resolve(ownRoot, '../../..') : ownRoot;
const relativeHost = 'node_modules/@earendil-works/pi-coding-agent';

async function fixture() {
  const { sha256, patchHostFile } = await import('../host-patch/admission.mjs' as string);
  const { demoPatchPaths } = await import('../host-patch/demo-commands.mjs' as string);
  const root = mkdtempSync(join(tmpdir(), 'demo-host-'));
  const workspaceRoot = join(root, 'base', 'workspace'); mkdirSync(workspaceRoot, { recursive: true });
  const files: Record<string, string> = {};
  for (const path of demoPatchPaths) {
    let bytes = readFileSync(join(repo, relativeHost, path));
    if (path.includes('/bundle/')) bytes = patchHostFile(path, bytes, '1.4.0');
    const name = relativeHost + '/' + path, target = join(workspaceRoot, name);
    mkdirSync(resolve(target, '..'), { recursive: true }); writeFileSync(target, bytes); files[name] = sha256(bytes);
  }
  const manifestPath = join(workspaceRoot, '..', 'managed.json');
  writeFileSync(manifestPath, JSON.stringify({ format: 1, workspaceRoot, files, links: {} }));
  const host = { workspaceRoot, hostVersion: '1.4.0', cliPath: join(workspaceRoot, relativeHost, 'dist/bundle/cli.js'), patched: true };
  const run = { root: join(root, 'run') }; mkdirSync(run.root);
  return { root, host, run, manifestPath, files };
}

test('per-run demo host preserves generic ownership and refuses tamper or reuse', async () => {
  const { prepareDemoHost } = await import('../scripts/demo/host.mjs' as string);
  const { sha256 } = await import('../host-patch/admission.mjs' as string);
  const f = await fixture(), before = readFileSync(f.manifestPath);
  const demo = prepareDemoHost(f.host, f.run);
  assert.notEqual(demo.workspaceRoot, f.host.workspaceRoot);
  assert.equal(demo.demoGuard, true);
  assert.deepEqual(readFileSync(f.manifestPath), before);
  for (const [name, hash] of Object.entries(f.files)) {
    assert.equal(sha256(readFileSync(join(f.host.workspaceRoot, name))), hash);
    assert.notEqual(sha256(readFileSync(join(demo.workspaceRoot, name))), hash);
  }
  assert.throws(() => prepareDemoHost(f.host, f.run), /EEXIST/);
  const tampered = await fixture();
  writeFileSync(join(tampered.host.workspaceRoot, Object.keys(tampered.files)[0]), 'tampered');
  assert.throws(() => prepareDemoHost(tampered.host, tampered.run), /hash/);
  assert.equal(existsSync(join(tampered.run.root, 'pi-local')), false);
  const missing = await fixture();
  const manifest = JSON.parse(readFileSync(missing.manifestPath, 'utf8'));
  delete manifest.files[Object.keys(manifest.files)[0]];
  writeFileSync(missing.manifestPath, JSON.stringify(manifest));
  assert.throws(() => prepareDemoHost(missing.host, missing.run), /missing/);
  assert.equal(existsSync(join(missing.run.root, 'pi-local')), false, 'missing patch never degrades to unguarded CLI');
});

test('demo copy refuses linked root before reading or writing a snapshot', async () => {
  const { prepareDemoHost } = await import('../scripts/demo/host.mjs' as string);
  const f = await fixture();
  const linked = join(f.root, 'linked'); symlinkSync(f.host.workspaceRoot, linked, 'junction');
  const manifest = JSON.parse(readFileSync(f.manifestPath, 'utf8'));
  manifest.workspaceRoot = linked;
  writeFileSync(join(f.root, 'managed.json'), JSON.stringify(manifest));
  assert.throws(() => prepareDemoHost({ ...f.host, workspaceRoot: linked }, f.run), /link|Unsafe/);
  assert.equal(existsSync(join(f.run.root, 'pi-local')), false);
});
