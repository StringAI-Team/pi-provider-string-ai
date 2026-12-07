import assert from 'node:assert/strict';
import test from 'node:test';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync, symlinkSync, renameSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const own = fileURLToPath(new URL('../', import.meta.url));
const repository = /[\\/]\.runtime[\\/]pi-local[\\/]workspace[\\/]?$/.test(own) ? resolve(own, '../../..') : own;
const host = 'node_modules/@earendil-works/pi-coding-agent';

async function fixture() {
  const probes = join(repository, '.runtime/pi-local/probes'); mkdirSync(probes, { recursive: true });
  const root = mkdtempSync(join(probes, 'safety-'));
  const copy = (path: string) => { mkdirSync(join(root, path, '..'), { recursive: true }); cpSync(join(repository, path), join(root, path)); };
  for (const path of ['scripts/local-host.mjs', 'host-patch/admission.mjs', 'package.json', 'package-lock.json', 'README.md', 'CHANGELOG.md', 'tsconfig.json', 'biome.json', `${host}/package.json`, `${host}/dist/core/provider-composer.js`, `${host}/dist/bundle/chunks/chunk-MM3LKT73.js`, `${host}/dist/bundle/cli.js`]) copy(path);
  for (const path of ['src', 'tests', 'node_modules/fixture-dependency']) mkdirSync(join(root, path), { recursive: true });
  writeFileSync(join(root, 'src/sentinel.ts'), 'export const sentinel = 1;\n');
  const module = await import(pathToFileURL(join(root, 'scripts/local-host.mjs')).href);
  const statePath = join(root, '.runtime/pi-local/managed.json');
  return { root, prepare: module.prepareLocalHost, statePath };
}

test('运行时：导入无副作用，未知文件保留，已修改托管文件fail closed', async () => {
  const f = await fixture();
  assert.equal(existsSync(join(f.root, '.runtime')), false, 'import不得创建工作区');
  const runtime = await f.prepare();
  const unknown = join(runtime.workspaceRoot, 'user-note.txt');
  writeFileSync(unknown, 'user-owned');
  await f.prepare();
  assert.equal(readFileSync(unknown, 'utf8'), 'user-owned');
  const managed = join(runtime.workspaceRoot, 'src/sentinel.ts');
  writeFileSync(managed, 'user-edited');
  await assert.rejects(f.prepare(), /Managed file was modified/);
  assert.equal(readFileSync(managed, 'utf8'), 'user-edited');
  assert.equal(readFileSync(unknown, 'utf8'), 'user-owned');
});

test('运行时：目标目录被junction替换不能写出工作区', async () => {
  const f = await fixture(); const runtime = await f.prepare();
  const destination = join(runtime.workspaceRoot, 'src');
  const moved = join(f.root, 'outside-src');
  renameSync(destination, moved);
  symlinkSync(moved, destination, process.platform === 'win32' ? 'junction' : 'dir');
  writeFileSync(join(f.root, 'src/sentinel.ts'), 'new-source');
  await assert.rejects(f.prepare(), /Unsafe runtime directory/);
  assert.equal(readFileSync(join(moved, 'sentinel.ts'), 'utf8'), 'export const sentinel = 1;\n');
});

test('运行时：未知工作区/同名新文件不得覆盖，版本和源码hash漂移拒绝', async () => {
  const f = await fixture(); const runtime = await f.prepare();
  writeFileSync(join(runtime.workspaceRoot, 'src/new.ts'), 'user-data');
  writeFileSync(join(f.root, 'src/new.ts'), 'new-source');
  await assert.rejects(f.prepare(), /Unknown file collision/);
  assert.equal(readFileSync(join(runtime.workspaceRoot, 'src/new.ts'), 'utf8'), 'user-data');
  const source = join(f.root, host, 'dist/core/provider-composer.js');
  writeFileSync(source, readFileSync(source, 'utf8') + '\n');
  await assert.rejects(f.prepare(), /Host source hash mismatch/);
  const manifest = join(f.root, host, 'package.json');
  const json = JSON.parse(readFileSync(manifest, 'utf8')); json.version = '1.4.1';
  writeFileSync(manifest, JSON.stringify(json));
  await assert.rejects(f.prepare(), /Unsupported host manifest/);
});

test('运行时：未知根目录保留，不自动接管用户工作区', async () => {
  const f = await fixture();
  const workspace = join(f.root, '.runtime/pi-local/workspace');
  mkdirSync(workspace, { recursive: true });
  writeFileSync(join(workspace, 'user.txt'), 'owned-by-user');
  await assert.rejects(f.prepare(), /unowned runtime workspace/);
  assert.equal(readFileSync(join(workspace, 'user.txt'), 'utf8'), 'owned-by-user');
});

test('运行时：缺失链接目标也不能覆盖已有junction', async () => {
  const f = await fixture(); const runtime = await f.prepare();
  const broken = join(runtime.workspaceRoot, 'src/new.ts');
  const absent = join(f.root, 'not-created');
  symlinkSync(absent, broken, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(existsSync(absent), false, '仅创建junction不得创建目标');
  writeFileSync(join(f.root, 'src/new.ts'), 'new-source');
  await assert.rejects(f.prepare());
  assert.equal(existsSync(absent), false);
});

test('运行时：托管清单中的逃逸路径fail closed', async () => {
  const f = await fixture(); await f.prepare();
  const state = JSON.parse(readFileSync(f.statePath, 'utf8'));
  state.files['../../outside.txt'] = 'unused';
  writeFileSync(f.statePath, JSON.stringify(state));
  await assert.rejects(f.prepare(), /path escaped/);
});

test('补丁：版本、字节hash及唯一锚点检查不能被跳过', async () => {
  const { patchHostFile, patches, sha256 } = await import(pathToFileURL(join(repository, 'host-patch/admission.mjs')).href);
  const path = 'dist/core/provider-composer.js'; const bytes = readFileSync(join(repository, host, path));
  assert.throws(() => patchHostFile(path, bytes, '1.4.1'), /version/);
  assert.throws(() => patchHostFile(path, Buffer.concat([bytes, Buffer.from(' ')]), '1.4.0'), /hash mismatch/);
  // 仅在测试中改变描述符hash，以独立检验唯一锚点防护，不修改宿主。
  const descriptor = patches.find((item: { path: string }) => item.path === path); const before = descriptor.before;
  const duplicate = Buffer.concat([bytes, bytes]);
  descriptor.before = sha256(duplicate);
  try { assert.throws(() => patchHostFile(path, duplicate, '1.4.0'), /not unique/); }
  finally { descriptor.before = before; }
});
