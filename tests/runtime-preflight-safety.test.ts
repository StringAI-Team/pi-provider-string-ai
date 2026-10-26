import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync, linkSync, lstatSync, unlinkSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const own = fileURLToPath(new URL('../', import.meta.url));
const repository = /[\\/]\.runtime[\\/]pi-local[\\/]workspace[\\/]?$/.test(own) ? resolve(own, '../../..') : own;
const host = 'node_modules/@earendil-works/pi-coding-agent';

async function fixture(t: TestContext) {
  // 每个测试独占系统临时目录；验证命令把 TMPDIR 指向新建的审查 scratch。
  const root = mkdtempSync(join(tmpdir(), 'pi-runtime-preflight-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const copy = (path: string) => {
    mkdirSync(join(root, path, '..'), { recursive: true });
    cpSync(join(repository, path), join(root, path));
  };
  const { patches } = await import(pathToFileURL(join(repository, 'host-patch/admission.mjs')).href);
  const patchPaths: string[] = patches.map((patch: { path: string }) => patch.path);
  for (const path of ['scripts/local-host.mjs', 'host-patch/admission.mjs', 'package.json', 'package-lock.json', 'README.md', 'CHANGELOG.md', 'tsconfig.json', 'biome.json', `${host}/package.json`, `${host}/dist/bundle/cli.js`, ...patchPaths.map((path) => `${host}/${path}`)]) copy(path);
  for (const path of ['src', 'tests', 'node_modules/fixture-dependency']) mkdirSync(join(root, path), { recursive: true });
  writeFileSync(join(root, 'src/sentinel.ts'), 'export const sentinel = 1;\n');
  const module = await import(pathToFileURL(join(root, 'scripts/local-host.mjs')).href);
  return { root, prepare: module.prepareLocalHost, patchPaths, workspace: join(root, '.runtime/pi-local/workspace'), statePath: join(root, '.runtime/pi-local/managed.json') };
}

for (const kind of ['managed file', 'ownership manifest'] as const) {
  test(`I/O safety: partial ${kind} write preserves the previous inode and unknown files`, async (t) => {
    const f = await fixture(t);
    await f.prepare();
    const target = kind === 'managed file' ? join(f.workspace, 'src/sentinel.ts') : f.statePath;
    const before = readFileSync(target);
    const unknown = join(f.workspace, 'user-note.txt');
    const unknownTemporary = `${target}.user-owned.tmp`;
    writeFileSync(unknown, 'user-owned');
    writeFileSync(unknownTemporary, 'not-our-temporary');
    writeFileSync(join(f.root, 'src/sentinel.ts'), 'export const sentinel = 2;\n');
    const parent = join(target, '..');
    const entriesBefore = readdirSync(parent).sort();
    const realWrite = fs.writeFileSync;
    let injected = false;
    const interception = t.mock.method(fs, 'writeFileSync', (...[file, bytes, options]: Parameters<typeof fs.writeFileSync>) => {
      const text = typeof bytes === 'string' ? bytes : Buffer.from(bytes as Uint8Array).toString();
      const matches = kind === 'managed file' ? text === 'export const sentinel = 2;\n' : text.startsWith('{\n  "format": 1');
      if (matches && !injected) {
        injected = true;
        realWrite(file, text.slice(0, 5), options);
        throw Object.assign(new Error('Injected partial write failure'), { code: 'EIO' });
      }
      return realWrite(file, bytes, options);
    });
    syncBuiltinESMExports();
    try { await assert.rejects(f.prepare(), /Injected partial write failure/); }
    finally { interception.mock.restore(); syncBuiltinESMExports(); }
    assert.equal(injected, true, 'fault must reach the real write path');
    assert.deepEqual(readFileSync(target), before, 'failed write must not truncate the previous inode');
    assert.deepEqual(readdirSync(parent).sort(), entriesBefore, 'only our temporary file may be cleaned');
    assert.equal(readFileSync(unknown, 'utf8'), 'user-owned');
    assert.equal(readFileSync(unknownTemporary, 'utf8'), 'not-our-temporary');
    assert.equal(existsSync(join(f.root, '.runtime/pi-local/prepare.lock')), false);
    if (kind === 'managed file') {
      await f.prepare();
      assert.equal(readFileSync(target, 'utf8'), 'export const sentinel = 2;\n');
    } else {
      // 数据已更新而清单未提交时不擅自回滚或接管，重试必须保守拒绝。
      await assert.rejects(f.prepare(), /Managed file was modified/);
      assert.deepEqual(readFileSync(target), before);
    }
    assert.equal(readFileSync(unknown, 'utf8'), 'user-owned');
    assert.equal(readFileSync(unknownTemporary, 'utf8'), 'not-our-temporary');
  });
}

test('I/O safety: interrupted initial preparation never deletes or adopts unknown user files', async (t) => {
  const f = await fixture(t);
  const unknown = join(f.workspace, 'user-note.txt');
  const realWrite = fs.writeFileSync;
  let injected = false;
  const interception = t.mock.method(fs, 'writeFileSync', (...[file, bytes, options]: Parameters<typeof fs.writeFileSync>) => {
    if (!injected && typeof file === 'string' && file.startsWith(f.workspace)) {
      injected = true;
      realWrite(unknown, 'created-by-user');
      realWrite(file, 'partial', options);
      throw Object.assign(new Error('Injected initial write failure'), { code: 'EIO' });
    }
    return realWrite(file, bytes, options);
  });
  syncBuiltinESMExports();
  try { await assert.rejects(f.prepare(), /Injected initial write failure/); }
  finally { interception.mock.restore(); syncBuiltinESMExports(); }
  assert.equal(injected, true);
  assert.equal(readFileSync(unknown, 'utf8'), 'created-by-user');
  assert.equal(existsSync(f.statePath), false);
  assert.equal(existsSync(join(f.root, '.runtime/pi-local/prepare.lock')), false);
  await assert.rejects(f.prepare(), /unowned runtime workspace/);
  assert.equal(readFileSync(unknown, 'utf8'), 'created-by-user');
});

for (const existing of [false, true]) {
  test(`LOGIC-RUNTIME-02: missing CLI leaves ${existing ? 'existing workspace unchanged' : 'no workspace'} and restored source is retryable`, async (t) => {
    const f = await fixture(t);
    if (existing) await f.prepare();
    const stateBefore = existing ? readFileSync(f.statePath) : undefined;
    const managed = join(f.workspace, 'src/sentinel.ts');
    const unknown = join(f.workspace, 'user-note.txt');
    if (existing) writeFileSync(unknown, 'user-owned');
    const sourceCLI = join(f.root, host, 'dist/bundle/cli.js');
    const originalCLI = readFileSync(sourceCLI);
    unlinkSync(sourceCLI);
    writeFileSync(join(f.root, 'src/sentinel.ts'), 'export const sentinel = 2;\n');
    let failure: unknown;
    try { await f.prepare(); } catch (error) { failure = error; }
    assert.ok(failure instanceof Error, 'missing CLI must fail');
    assert.equal(existsSync(f.workspace), existing, 'preflight must not leave an unowned workspace');
    assert.equal(existsSync(f.statePath), existing);
    if (existing) {
      assert.deepEqual(readFileSync(f.statePath), stateBefore);
      assert.equal(readFileSync(managed, 'utf8'), 'export const sentinel = 1;\n');
      assert.equal(readFileSync(unknown, 'utf8'), 'user-owned');
    }
    assert.match(failure.message, /missing.*cli|cli.*missing/i);
    assert.equal(existsSync(join(f.root, '.runtime/pi-local/prepare.lock')), false);
    writeFileSync(sourceCLI, originalCLI);
    const result = await f.prepare();
    assert.equal(result.patched, true);
    assert.deepEqual(readFileSync(result.cliPath), originalCLI);
    assert.equal(readFileSync(managed, 'utf8'), 'export const sentinel = 2;\n');
    if (existing) assert.equal(readFileSync(unknown, 'utf8'), 'user-owned');
  });
}

for (const missing of ['first', 'second', 'all'] as const) {
  test(`LOGIC-RUNTIME-01: ${missing} missing declared patch targets fail before workspace writes and allow retry`, async (t) => {
    const f = await fixture(t);
    const paths = missing === 'all' ? f.patchPaths : f.patchPaths.slice(missing === 'first' ? 0 : 1, missing === 'first' ? 1 : 2);
    assert.ok(paths.length > 0, 'fixture must remove a declared patch target');
    const originals = paths.map((path) => [path, readFileSync(join(f.root, host, path))] as const);
    for (const [path] of originals) unlinkSync(join(f.root, host, path));
    let failure: unknown;
    try { await f.prepare(); } catch (error) { failure = error; }
    assert.equal(existsSync(f.workspace), false, 'missing patch targets must not leave a workspace');
    assert.equal(existsSync(f.statePath), false, 'missing patch targets must not claim ownership');
    assert.ok(failure instanceof Error, 'every declared patch target must exist');
    assert.match(failure.message, /missing.*patch|patch.*missing/i);
    for (const [path, bytes] of originals) writeFileSync(join(f.root, host, path), bytes);
    const result = await f.prepare();
    assert.equal(result.patched, true);
    const state = JSON.parse(readFileSync(f.statePath, 'utf8'));
    assert.deepEqual(Object.keys(state.patchedHashes).sort(), [...f.patchPaths].sort());
    for (const path of f.patchPaths) assert.notEqual(state.patchedHashes[path].before, state.patchedHashes[path].after);
  });
}

for (const index of [0, 1]) {
  test(`LOGIC-RUNTIME-01: declared patch ${index} original hash is checked before writes`, async (t) => {
    const f = await fixture(t);
    const path = join(f.root, host, f.patchPaths[index]);
    writeFileSync(path, Buffer.concat([readFileSync(path), Buffer.from('\n')]));
    await assert.rejects(f.prepare(), /Host source hash mismatch/);
    assert.equal(existsSync(f.workspace), false);
    assert.equal(existsSync(f.statePath), false);
  });
}

for (const missing of ['src', 'tests', 'scripts', 'host-patch', 'package.json', 'package-lock.json', 'README.md', 'CHANGELOG.md', 'tsconfig.json', 'biome.json', `${host}/package.json`]) {
  test(`Preflight control: missing required input ${missing} makes no workspace writes`, async (t) => {
    const f = await fixture(t);
    // 模块已加载后移除夹具输入，只检查 prepare 的源文件完整性。
    rmSync(join(f.root, missing), { recursive: true });
    await assert.rejects(f.prepare());
    assert.equal(existsSync(f.workspace), false);
    assert.equal(existsSync(f.statePath), false);
    assert.equal(existsSync(join(f.root, '.runtime/pi-local/prepare.lock')), false);
  });
}

for (const invalid of ['no-op', 'duplicate', 'empty'] as const) {
  test(`LOGIC-RUNTIME-01: ${invalid} patch declarations cannot claim a complete patched runtime`, async (t) => {
    const f = await fixture(t);
    // 仅改变独占夹具的模块对象，不写原仓库或 node_modules。
    const { patches } = await import(pathToFileURL(join(f.root, 'host-patch/admission.mjs')).href);
    if (invalid === 'no-op') patches[0].edits = [];
    else if (invalid === 'duplicate') patches.push(patches[0]);
    else patches.length = 0;
    let failure: unknown;
    try { await f.prepare(); } catch (error) { failure = error; }
    assert.equal(existsSync(f.workspace), false, 'incomplete patch counts must fail before workspace writes');
    assert.equal(existsSync(f.statePath), false);
    assert.ok(failure instanceof Error, 'patch count must match all distinct declarations');
    assert.match(failure.message, /patch.*(count|empty|duplicate)|incomplete.*patch/i);
  });
}

for (const kind of ['managed file', 'ownership manifest'] as const) {
  test(`SEC-RUNTIME-01: updates replace ${kind} instead of truncating its inode`, async (t) => {
    const f = await fixture(t);
    await f.prepare();
    const target = kind === 'managed file' ? join(f.workspace, 'src/sentinel.ts') : f.statePath;
    const before = lstatSync(target, { bigint: true });
    const unknown = join(f.workspace, 'user-note.txt');
    writeFileSync(unknown, 'user-owned');
    writeFileSync(join(f.root, 'src/sentinel.ts'), 'export const sentinel = 2;\n');
    await f.prepare();
    assert.equal(readFileSync(join(f.workspace, 'src/sentinel.ts'), 'utf8'), 'export const sentinel = 2;\n');
    assert.notEqual(lstatSync(target, { bigint: true }).ino, before.ino, 'update must replace, not truncate, its inode');
    assert.equal(readFileSync(unknown, 'utf8'), 'user-owned');
    await f.prepare();
  });
}

for (const kind of ['managed file', 'ownership manifest'] as const) {
  test(`SEC-RUNTIME-01: refuses a same-content hardlink in ${kind} without changing its outside inode`, async (t) => {
    const f = await fixture(t);
    await f.prepare();
    const target = kind === 'managed file' ? join(f.workspace, 'src/sentinel.ts') : f.statePath;
    const outside = join(f.root, 'outside-user-file');
    const before = readFileSync(target);
    writeFileSync(outside, before);
    unlinkSync(target);
    linkSync(outside, target);
    assert.equal(lstatSync(target).nlink, 2, 'fixture must create a real hardlink');
    writeFileSync(join(f.root, 'src/sentinel.ts'), 'export const sentinel = 2;\n');
    let failure: unknown;
    try { await f.prepare(); } catch (error) { failure = error; }
    assert.deepEqual(readFileSync(outside), before, 'preparation must not overwrite the outside hardlink');
    assert.ok(failure instanceof Error, 'multiply linked managed files must be rejected');
    assert.match(failure.message, /hardlink|multiple links|single.link/i);
    assert.equal(existsSync(join(f.root, '.runtime/pi-local/prepare.lock')), false);
  });
}
