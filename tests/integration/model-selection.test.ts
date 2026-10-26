import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createSandbox, childEnvironment, repository } from './sandbox.js';

for (const multiple of [false, true]) {
  test(`原版 Pi manifest 原生引导：${multiple ? '慢 Provider 全量刷新' : 'TUI 登录完成方法'}`, { timeout: 30_000 }, async () => {
    const sandbox = createSandbox('model-selection');
    const packageRoot = join(sandbox.root, 'package');
    mkdirSync(packageRoot);
    cpSync(join(repository, 'src'), join(packageRoot, 'src'), { recursive: true });
    cpSync(join(repository, 'package.json'), join(packageRoot, 'package.json'));
    const inputPath = join(sandbox.root, 'input.json');
    writeFileSync(inputPath, JSON.stringify({ ...sandbox, packageRoot, multiple, repository }));
    const child = spawn(process.execPath, ['--import', import.meta.resolve('tsx'),
      fileURLToPath(new URL('./model-selection-runner.ts', import.meta.url)), inputPath], {
      cwd: sandbox.cwd, env: childEnvironment(sandbox), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    });
    let output = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
    const timer = setTimeout(() => child.kill(), 25_000);
    let status: number | null;
    try { status = await new Promise<number | null>((resolve, reject) => { child.once('error', reject); child.once('close', resolve); }); }
    finally { clearTimeout(timer); }
    writeFileSync(join(sandbox.root, 'result.log'), output);
    assert.equal(status, 0, `${sandbox.root}\n${output}`);
    assert.match(output, /"success":true/);
    console.log(output.trim());
  });
}
