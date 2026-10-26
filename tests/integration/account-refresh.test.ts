import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { childEnvironment, createSandbox, repository } from './sandbox.js';

for (const scenario of ['filters', 'late-selector', 'in-flight-catalogs'] as const) {
  test(`真实Pi账户刷新边界：${scenario}`, { timeout: 45_000 }, async () => {
    const sandbox = createSandbox(`account-refresh-${scenario}`);
    const packageRoot = join(sandbox.root, 'package'); mkdirSync(packageRoot);
    cpSync(join(repository, 'src'), join(packageRoot, 'src'), { recursive: true });
    cpSync(join(repository, 'package.json'), join(packageRoot, 'package.json'));
    const input = join(sandbox.root, 'input.json');
    writeFileSync(input, JSON.stringify({ ...sandbox, packageRoot, repository, scenario }));
    const child = spawn(process.execPath, ['--import', import.meta.resolve('tsx'),
      fileURLToPath(new URL('./account-refresh-runner.ts', import.meta.url)), input],
      { cwd: sandbox.cwd, env: childEnvironment(sandbox), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let output = '';
    child.stdout.setEncoding('utf8').on('data', (s) => { output += s; });
    child.stderr.setEncoding('utf8').on('data', (s) => { output += s; });
    const timer = setTimeout(() => child.kill(), 40_000);
    let status: number | null;
    try { status = await new Promise<number | null>((resolve, reject) => { child.once('error', reject); child.once('close', resolve); }); }
    finally { clearTimeout(timer); }
    writeFileSync(join(sandbox.root, 'result.log'), output);
    assert.equal(status, 0, `${sandbox.root}\n${output}`);
    assert.match(output, /"success":true/);
    console.log(JSON.stringify({ evidence: sandbox.root }));
    console.log(output);
  });
}
