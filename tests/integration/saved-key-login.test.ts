import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { childEnvironment, createSandbox, repository } from './sandbox.js';

test('named-key actual manifest + Windows DPAPI + native runtime login switches only authorized group models',
  { timeout: 180_000, skip: process.platform !== 'win32' }, async () => {
    const sandbox = createSandbox('saved-key-login');
    const packageRoot = process.env.STRING_AI_TEST_PACKAGE_ROOT ?? join(sandbox.root, 'package');
    if (!process.env.STRING_AI_TEST_PACKAGE_ROOT) {
      mkdirSync(packageRoot);
      cpSync(join(repository, 'src'), join(packageRoot, 'src'), { recursive: true });
      cpSync(join(repository, 'package.json'), join(packageRoot, 'package.json'));
    }
    const input = join(sandbox.root, 'input.json');
    writeFileSync(input, JSON.stringify({ ...sandbox, packageRoot }));
    const child = spawn(process.execPath, ['--import', import.meta.resolve('tsx'),
      fileURLToPath(new URL('./saved-key-login-runner.ts', import.meta.url)), input], {
      cwd: sandbox.cwd, env: childEnvironment(sandbox), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    });
    let output = '';
    child.stdout.on('data', data => { output += data; }); child.stderr.on('data', data => { output += data; });
    const timer = setTimeout(() => child.kill(), 160_000);
    let code: number | null;
    try { code = await new Promise<number | null>((resolve, reject) => { child.once('error', reject); child.once('close', resolve); }); }
    finally { clearTimeout(timer); }
    writeFileSync(join(sandbox.root, 'result.log'), output);
    assert.equal(code, 0, `${sandbox.root}\n${output}`);
    assert.match(output, /"success":true/);
    console.log(JSON.stringify({ evidence: sandbox.root }));
    console.log(output);
  });
