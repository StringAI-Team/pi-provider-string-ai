import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createSandbox, childEnvironment, fixtureKey, repository } from './sandbox.js';

test('真实manifest叠加仍保护身份与最终请求体边界', { timeout: 120000 }, async () => {
  const sandbox = createSandbox('boundaries');
  const packageRoot = join(sandbox.root, 'package');
  mkdirSync(packageRoot);
  cpSync(join(repository, 'src'), join(packageRoot, 'src'), { recursive: true });
  cpSync(join(repository, 'package.json'), join(packageRoot, 'package.json'));
  const input = join(sandbox.root, 'input.json');
  writeFileSync(input, JSON.stringify({ ...sandbox, packageRoot }));
  const child = spawn(process.execPath, ['--import', import.meta.resolve('tsx'), fileURLToPath(new URL('./boundaries-runner.ts', import.meta.url)), input], {
    cwd: sandbox.cwd, env: { ...childEnvironment(sandbox), STRING_AI_API_KEY: fixtureKey }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = ''; let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (text: string) => { stdout += text; });
  child.stderr.setEncoding('utf8').on('data', (text: string) => { stderr += text; });
  const timer = setTimeout(() => child.kill(), 90000);
  let status: number | null;
  try {
    status = await new Promise<number | null>((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
  } finally { clearTimeout(timer); }
  writeFileSync(join(sandbox.root, 'child.stdout.txt'), stdout);
  writeFileSync(join(sandbox.root, 'child.stderr.txt'), stderr);
  assert.equal(status, 0, `边界验收失败，证据：${sandbox.root}\n${stderr}`);
  const report = JSON.parse(readFileSync(join(sandbox.root, 'boundaries-report.json'), 'utf8'));
  assert.equal(report.observations.length, 7);
  assert.ok(report.observations.every((entry: { requests: number; stopReason: string }) => entry.requests === 0 && entry.stopReason === 'error'));
  console.log(JSON.stringify({ boundaryEvidence: sandbox.root, ...report }));
});
