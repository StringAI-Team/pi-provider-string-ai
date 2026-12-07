import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';

const repository = resolve(import.meta.dirname, '..');
const runtime = () => import('../scripts/demo/runtime.mjs' as string);

test('each local demo owns a new workspace and never inherits credentials or preloads', async () => {
  const { createDemoWorkspace, childEnvironment, discoverBash, parseArguments } = await runtime();
  const first = createDemoWorkspace(repository);
  const second = createDemoWorkspace(repository);
  assert.notEqual(first.root, second.root);
  for (const run of [first, second]) {
    for (const name of ['work', 'home', 'agent', 'temp']) {
      assert.ok(lstatSync(run[name]).isDirectory());
      assert.equal(lstatSync(run[name]).isSymbolicLink(), false);
    }
    assert.ok(run.root.startsWith(join(repository, '.runtime', 'demo')));
    assert.match(readFileSync(join(run.work, 'greet.cjs'), 'utf8'), /你好/);
  }
  const bash = discoverBash();
  assert.ok(existsSync(bash));
  const env = childEnvironment(first, bash, { OPENAI_API_KEY: 'private', STRING_AI_API_KEY: 'real-private', HTTP_PROXY: 'http://bad', NODE_OPTIONS: '--require=bad', BASH_ENV: 'bad', PATH: process.env.PATH, SystemRoot: process.env.SystemRoot });
  for (const key of ['OPENAI_API_KEY', 'STRING_AI_API_KEY', 'HTTP_PROXY', 'NODE_OPTIONS', 'BASH_ENV', 'NODE_PATH']) assert.equal(env[key], undefined);
  assert.equal(env.HOME, first.home);
  assert.equal(env.PI_CODING_AGENT_DIR, first.agent);
  assert.equal(env.TMPDIR, first.temp);
  assert.ok(env.PATH.includes(bash.replace(/[\\/][^\\/]+$/, '')));
  assert.deepEqual(parseArguments([]), { smoke: false, help: false });
  assert.deepEqual(parseArguments(['--smoke']), { smoke: true, help: false });
  for (const args of [['--api-key', 'real'], ['--base-url', 'https://example.com'], ['--config', 'x'], ['--smoke', 'extra']]) assert.throws(() => parseArguments(args), /参数/);
});
