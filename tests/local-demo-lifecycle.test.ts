import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
const repo = resolve(import.meta.dirname, '..');
test('startup write failure closes the loopback listener without leaking a process', { timeout: 15000 }, async () => {
  const { createDemoWorkspace } = await import('../scripts/demo/runtime.mjs' as string);
  const run = createDemoWorkspace(repo);
  const probe = join(run.temp, 'fail-config.mjs');
  writeFileSync(probe, `import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';
const write = fs.writeFileSync; fs.writeFileSync = function(path, ...args) {
if (String(path).endsWith('string-ai.json')) throw new Error('DEMO_TEST_CONFIG_FAILURE');
return write.call(this, path, ...args); }; syncBuiltinESMExports();`);
  const child = spawn(process.execPath, ['--import', pathToFileURL(probe).href, 'scripts/local-demo.mjs', '--smoke'], { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '', forciblyKilled = false;
  child.stdout.setEncoding('utf8').on('data', (s) => { output += s; });
  child.stderr.setEncoding('utf8').on('data', (s) => { output += s; });
  const deadline = setTimeout(() => { forciblyKilled = true; child.kill(); }, 7000);
  const code = await new Promise((done) => child.once('close', done));
  clearTimeout(deadline);
  assert.match(output, /DEMO_TEST_CONFIG_FAILURE/);
  assert.equal(forciblyKilled, false, 'configuration failure left the mock listener running');
  assert.equal(code, 1);
});
