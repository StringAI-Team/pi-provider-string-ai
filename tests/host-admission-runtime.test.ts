import assert from 'node:assert/strict';
import { existsSync, readFileSync, lstatSync, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import test from 'node:test';

const ownRoot = fileURLToPath(new URL('../', import.meta.url));
const repository = /[\\/]\.runtime[\\/]pi-local[\\/]workspace[\\/]?$/.test(ownRoot)
  ? fileURLToPath(new URL('../../../../', import.meta.url)) : ownRoot;
const sha = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');

test('本地测试入口默认包括单测、集成、打包、check和lint', async () => {
  const entry = new URL('../scripts/run-local-tests.mjs', import.meta.url);
  assert.ok(existsSync(entry), '缺少本地完整测试运行器');
  const runner = await import(entry.href);
  assert.deepEqual(runner.defaultGates, ['unit', 'integration', 'package', 'check', 'lint']);
  assert.equal(typeof runner.runLocalTests, 'function');
});

test('本地测试统计：拒绝空spec输出、不完整TAP和计数不一致', async () => {
  const runner = await import(new URL('../scripts/run-local-tests.mjs', import.meta.url).href);
  assert.equal(typeof runner.parseTapCounts, 'function', '缺少fail-closed TAP统计校验');
  const tap = '# tests 2\n# pass 2\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n';
  assert.deepEqual(runner.parseTapCounts(tap), { tests: 2, pass: 2, fail: 0, cancelled: 0, skipped: 0, todo: 0 });
  for (const invalid of ['', '✔ all passed', '# tests 2\n# pass 2', tap.replace('# pass 2', '# pass 1'), tap + tap, tap.replace('# tests 2', '# tests 0')]) {
    assert.throws(() => runner.parseTapCounts(invalid), /TAP/);
  }
});

test('隔离宿主：prepareLocalHost可导入、重复执行且不修改原包', async () => {
  const entry = new URL('../scripts/local-host.mjs', import.meta.url);
  assert.ok(existsSync(entry), '缺少可复用且导入无副作用的prepareLocalHost');
  // @ts-ignore 本地JavaScript入口有意不附带类型声明。
  const { prepareLocalHost } = await import(entry.href);
  const original = join(repository, 'node_modules/@earendil-works/pi-coding-agent/dist/core/provider-composer.js');
  const before = sha(original);
  const first = await prepareLocalHost();
  const second = await prepareLocalHost();
  assert.deepEqual(first, second);
  assert.equal(first.hostVersion, '1.4.0');
  assert.equal(first.patched, true);
  assert.ok(existsSync(first.cliPath));
  assert.equal(lstatSync(first.hostRoot).isSymbolicLink(), false);
  assert.notEqual(realpathSync(first.hostRoot), realpathSync(join(repository, 'node_modules/@earendil-works/pi-coding-agent')));
  assert.equal(sha(original), before);
  assert.notEqual(sha(join(first.hostRoot, 'dist/core/provider-composer.js')), before);
  assert.equal(realpathSync(join(first.workspaceRoot, 'node_modules/@earendil-works/pi-ai')), realpathSync(join(repository, 'node_modules/@earendil-works/pi-ai')));
  assert.equal(readFileSync(join(first.workspaceRoot, 'package.json'), 'utf8'), readFileSync(join(repository, 'package.json'), 'utf8'));
});
