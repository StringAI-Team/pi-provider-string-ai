import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { childEnvironment, createSandbox } from './sandbox.js';

for (const scenario of ['wallet-first', 'catalog-first', 'pricing-last', 'no-group-wallet-first', 'no-group-catalog-first', 'auth-wallet-first', 'auth-catalog-first'] as const) {
  test(`ACCOUNT-403-01真实ModelRuntime/Registry：${scenario}`, { timeout: 30_000 }, async () => {
    const sandbox = createSandbox(`account-permission-${scenario}`);
    const input = join(sandbox.root, 'input.json');
    writeFileSync(input, JSON.stringify({ scenario }));
    const child = spawn(process.execPath, ['--import', import.meta.resolve('tsx'),
      fileURLToPath(new URL('./account-permission-runner.ts', import.meta.url)), input],
      { cwd: sandbox.cwd, env: childEnvironment(sandbox), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let output = '';
    child.stdout.setEncoding('utf8').on('data', (text) => { output += text; });
    child.stderr.setEncoding('utf8').on('data', (text) => { output += text; });
    const timer = setTimeout(() => child.kill(), 25_000);
    let status: number | null;
    try { status = await new Promise<number | null>((resolve, reject) => { child.once('error', reject); child.once('close', resolve); }); }
    finally { clearTimeout(timer); }
    writeFileSync(join(sandbox.root, 'result.log'), output);
    assert.equal(status, 0, `${sandbox.root}\n${output}`);
    assert.match(output, /"success":true/);
    console.log(JSON.stringify({ evidence: sandbox.root })); console.log(output);
  });
}
