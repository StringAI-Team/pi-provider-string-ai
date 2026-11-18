import assert from 'node:assert/strict';
import test from 'node:test';
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { childEnvironment, createSandbox, repository } from './sandbox.js';

for (const authMode of ['stored', 'env']) test(`native manifest catalog auto startup and Key rotation: ${authMode}`, { timeout: 60000 }, () => {
  const sandbox = createSandbox('catalog-auto');
  const packageRoot = process.env.STRING_AI_TEST_PACKAGE_ROOT ?? join(sandbox.root, 'package');
  if (!process.env.STRING_AI_TEST_PACKAGE_ROOT) {
    mkdirSync(packageRoot); cpSync(join(repository, 'src'), join(packageRoot, 'src'), { recursive: true });
    cpSync(join(repository, 'package.json'), join(packageRoot, 'package.json'));
  }
  const input = join(sandbox.root, 'input.json');
  writeFileSync(input, JSON.stringify({ ...sandbox, packageRoot, authMode }));
  const env = childEnvironment(sandbox);
  if (authMode === 'env') env.STRING_AI_API_KEY = 'fixture-auto-a';
  const child = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'),
    fileURLToPath(new URL('./catalog-auto-runner.ts', import.meta.url)), input],
  { cwd: sandbox.cwd, env, encoding: 'utf8', timeout: 55000, windowsHide: true });
  writeFileSync(join(sandbox.root, 'result.log'), child.stdout + child.stderr);
  assert.equal(child.status, 0, child.stdout + child.stderr);
  assert.equal(JSON.parse(child.stdout.trim()).success, true);
});
