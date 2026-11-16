import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { childEnvironment, createSandbox, repository } from './sandbox.js';

test('real Percho settings and plugin manifest confirm rotated keys without a session', {
  timeout: 60_000, skip: !process.env.STRING_AI_TEST_PERCHO,
}, () => {
  const sandbox = createSandbox('percho-key');
  const env = { ...childEnvironment(sandbox), TEST_WORK: sandbox.cwd,
    TEST_PERCHO: resolve(process.env.STRING_AI_TEST_PERCHO!),
    TEST_PACKAGE: process.env.STRING_AI_TEST_PACKAGE_ROOT ?? repository };
  const child = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'),
    fileURLToPath(new URL('./percho-key-confirmation-runner.mjs', import.meta.url))], {
    cwd: sandbox.cwd, env, windowsHide: true, encoding: 'utf8', timeout: 45_000,
  });
  assert.equal(child.status, 0, child.stdout + child.stderr);
  assert.match(child.stdout, /"success":true/);
  assert.match(child.stdout, /"inferenceRequests":0/);
  console.log(child.stdout.trim());
});
