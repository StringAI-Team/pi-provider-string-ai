import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { childEnvironment, createSandbox, repository } from './sandbox.js';

test('真实SDK首请求与设置只读刷新：四类凭据身份不漂移', { timeout: 60_000 }, async () => {
  const sandbox = createSandbox('first-request'); const env = childEnvironment(sandbox); delete env.PI_OFFLINE;
  env.FIRST_REQUEST_PACKAGE = process.env.FIRST_REQUEST_PACKAGE ?? repository;
  const child = spawn(process.execPath, ['--import', import.meta.resolve('tsx'), fileURLToPath(new URL('./first-request-catalog-runner.mjs', import.meta.url))], { cwd: sandbox.cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let output = ''; child.stdout.setEncoding('utf8').on('data', s => { output += s; }); child.stderr.setEncoding('utf8').on('data', s => { output += s; });
  const timer = setTimeout(() => child.kill(), 55_000); let code;
  try { code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); }); } finally { clearTimeout(timer); }
  writeFileSync(join(sandbox.root, 'result.log'), output); console.log(JSON.stringify({ evidence: sandbox.root })); console.log(output);
  assert.equal(code, 0, output); assert.match(output, /"success":true/);
});
