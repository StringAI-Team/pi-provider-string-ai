import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { createSandbox, childEnvironment } from './sandbox.js';

test('传输护栏在DNS和连接前拒绝非回环fetch及socket', () => {
  const sandbox = createSandbox('network-guard');
  const guard = new URL('./network-guard.mjs', import.meta.url).href;
  const code = `import assert from 'node:assert/strict';
    import net from 'node:net';
    const guard = await import(${JSON.stringify(guard)});
    await assert.rejects(fetch('https://example.invalid/must-not-connect'), /INTEGRATION_NETWORK_DENIED/);
    assert.throws(() => net.connect({host:'192.0.2.1',port:443}), /INTEGRATION_NETWORK_DENIED/);
    assert.equal(guard.blockedConnections.length,2);
    console.log('blocked-before-network');`;
  const result = spawnSync(process.execPath, ['--input-type=module', '--eval', code], {
    cwd: sandbox.cwd, env: childEnvironment(sandbox), encoding: 'utf8', timeout: 15_000,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /blocked-before-network/);
});
