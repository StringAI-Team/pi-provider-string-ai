import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { childEnvironment, createSandbox } from './sandbox.js';

for (const catalogStatus of [403, 401]) {
  test(`R2真实Pi认证解析恢复保留在途目录${catalogStatus}拒绝`, { timeout: 30_000 }, async () => {
    const sandbox = createSandbox(`account-auth-recovery-${catalogStatus}`);
    const input = join(sandbox.root, 'input.json');
    writeFileSync(input, JSON.stringify({ catalogStatus }));
    const child = spawn(process.execPath, ['--import', import.meta.resolve('tsx'),
      fileURLToPath(new URL('./account-auth-recovery-runner.ts', import.meta.url)), input],
      { cwd: sandbox.cwd, env: childEnvironment(sandbox), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let output = '';
    child.stdout.setEncoding('utf8').on('data', (text) => { output += text; });
    child.stderr.setEncoding('utf8').on('data', (text) => { output += text; });
    const timer = setTimeout(() => child.kill(), 25_000);
    let status: number | null;
    try { status = await new Promise<number | null>((resolve, reject) => { child.once('error', reject); child.once('close', resolve); }); }
    finally { clearTimeout(timer); }
    writeFileSync(join(sandbox.root, 'result.log'), output);
    assert.equal(status, 0, `${sandbox.root}
${output}`);
    assert.match(output, /"success":true/);
    console.log(JSON.stringify({ evidence: sandbox.root })); console.log(output);
  });
}
