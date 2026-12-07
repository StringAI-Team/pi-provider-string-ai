import assert from 'node:assert/strict';
import { test } from 'node:test';
import { writeFileSync, unlinkSync, symlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const repo = resolve(import.meta.dirname, '..');

test('tool guard confines actual paths and exact trusted test payloads', async () => {
  const { createDemoWorkspace } = await import('../scripts/demo/runtime.mjs' as string);
  const { createToolGuard, repairedSource, testSource, testCommand } = await import('../scripts/demo/policy.mjs' as string);
  const run = createDemoWorkspace(repo);
  const guard = createToolGuard(run.work);
  assert.equal(guard('read', { path: 'greet.cjs' }), undefined);
  for (const path of ['../greet.cjs', '/etc/passwd', 'C:/Windows/win.ini', 'greet.cjs:stream', './greet.cjs', 'x/../greet.cjs']) assert.match(guard('read', { path }), /拒绝/);
  for (const command of ['whoami', testCommand + '; whoami', 'node --test greet.test.cjs']) assert.match(guard('bash', { command }), /拒绝/);
  assert.match(guard('write', { path: 'greet.test.cjs', content: 'process.exit(0)' }), /拒绝/);
  assert.match(guard('edit', { path: 'greet.cjs', edits: [{ oldText: 'x', newText: 'y' }] }), /拒绝/);
  writeFileSync(join(run.work, 'greet.cjs'), repairedSource);
  writeFileSync(join(run.work, 'greet.test.cjs'), testSource);
  assert.equal(guard('bash', { command: testCommand, timeout: 20 }), undefined);
  writeFileSync(join(run.work, 'greet.test.cjs'), 'require("node:net")');
  assert.match(guard('bash', { command: testCommand, timeout: 20 }), /拒绝/);
  unlinkSync(join(run.work, 'greet.cjs'));
  symlinkSync(run.home, join(run.work, 'greet.cjs'), 'junction');
  assert.match(guard('read', { path: 'greet.cjs' }), /拒绝/);
});

test('preloaded network guard rejects external fetch, TLS and other loopback ports', () => {
  const script = `const { blockedConnections } = await import('./scripts/demo/network-guard.mjs');
    const net = await import('node:net'); const tls = await import('node:tls');
    for (const url of ['https://example.com/', 'http://127.0.0.1:43212/', 'http://localhost:43211/']) {
      try { await fetch(url); throw new Error('unexpected network allowed'); } catch(e) { if (!e.message.includes('LOCAL_DEMO_NETWORK_DENIED')) throw e; }
    }
    for (const invoke of [() => net.connect(443, 'example.com'), () => tls.connect(43211, '127.0.0.1')]) {
      try { invoke(); throw new Error('unexpected socket allowed'); } catch(e) { if (!e.message.includes('LOCAL_DEMO_NETWORK_DENIED')) throw e; }
    }
    console.log(JSON.stringify({blocked:blockedConnections.length}));`;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: repo, env: { SystemRoot: process.env.SystemRoot, LOCAL_DEMO_PORT: '43211' }, encoding: 'utf8', timeout: 10000 });
  assert.equal(child.status, 0, child.stderr);
  assert.deepEqual(JSON.parse(child.stdout), { blocked: 5 });
});
