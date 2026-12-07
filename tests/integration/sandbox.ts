import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const repository = fileURLToPath(new URL('../../', import.meta.url));
export const fixtureKey = 'fixture-not-a-real-api-key';
export const originalSource = `exports.greet = (name) => '你好' + name;\n`;
export const repairedSource = `exports.greet = (name) => '你好，' + name + ' 👋';\n`;
export const testSource = `const assert = require('node:assert/strict');
const { test } = require('node:test');
const { writeFileSync } = require('node:fs');
const { greet } = require('./greet.cjs');
test('中文与emoji问候', () => {
  assert.equal(greet('Pi'), '你好，Pi 👋');
  writeFileSync('test-artifact.json', JSON.stringify({ passed: true, message: greet('Pi') }));
});
`;
export interface Sandbox { root: string; cwd: string; home: string; agentDir: string; temp: string }
export function createSandbox(label: string): Sandbox {
  assert.ok(process.env.TMPDIR, 'TMPDIR must explicitly point to the Hermes scratch directory');
  const root = mkdtempSync(join(process.env.TMPDIR, `string-ai-${label}-`));
  const sandbox = { root, cwd: join(root, 'work'), home: join(root, 'home'), agentDir: join(root, 'agent'), temp: join(root, 'tmp') };
  for (const value of Object.values(sandbox)) mkdirSync(value, { recursive: true });
  return sandbox;
}
export function childEnvironment(sandbox: Sandbox): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  // 不展开 process.env，避免继承凭据、代理、自定义预加载和 npm 配置。
  for (const name of ['PATH', 'SystemRoot', 'WINDIR', 'COMSPEC', 'PATHEXT', 'ProgramFiles', 'ProgramFiles(x86)']) {
    const key = Object.keys(process.env).find((key) => key.toLowerCase() === name.toLowerCase());
    if (key && process.env[key]) env[name] = process.env[key];
  }
  return { ...env, HOME: sandbox.home, USERPROFILE: sandbox.home, APPDATA: join(sandbox.home, 'AppData', 'Roaming'),
    LOCALAPPDATA: join(sandbox.home, 'AppData', 'Local'), XDG_CONFIG_HOME: join(sandbox.home, '.config'),
    XDG_CACHE_HOME: join(sandbox.home, '.cache'), TMPDIR: sandbox.temp, TEMP: sandbox.temp, TMP: sandbox.temp,
    PI_CODING_AGENT_DIR: sandbox.agentDir, PI_OFFLINE: '1', NO_COLOR: '1', CI: '1',
    BASH_ENV: '', ENV: '', NODE_OPTIONS: `--import=${new URL('./network-guard.mjs', import.meta.url).href}`,
    GIT_CONFIG_GLOBAL: join(sandbox.home, '.gitconfig'), GIT_CONFIG_NOSYSTEM: '1',
    npm_config_userconfig: join(sandbox.home, '.npmrc'), npm_config_globalconfig: join(sandbox.home, 'global.npmrc'),
    npm_config_cache: join(sandbox.temp, 'npm-cache'), npm_config_offline: 'true',
    npm_config_audit: 'false', npm_config_fund: 'false', npm_config_update_notifier: 'false' };
}
export async function runHostScenario(options: { authMode?: 'env' | 'login'; packageRoot?: string; loaderMode?: 'manifest' | 'native-source'; profileMode?: 'explicit' | 'builtin'; } = {}) {
  const sandbox = createSandbox(options.packageRoot ? 'packed' : 'development');
  const packageRoot = options.packageRoot ?? join(sandbox.root, 'development-package');
  if (!options.packageRoot) {
    mkdirSync(packageRoot);
    cpSync(join(repository, 'src'), join(packageRoot, 'src'), { recursive: true });
    cpSync(join(repository, 'package.json'), join(packageRoot, 'package.json'));
  }
  assert.equal(existsSync(join(packageRoot, 'node_modules')), false);
  writeFileSync(join(sandbox.cwd, 'greet.cjs'), originalSource);
  const auth = { 'unrelated-fixture': { type: 'api_key', key: 'fixture-unrelated' } };
  writeFileSync(join(sandbox.agentDir, 'auth.json'), JSON.stringify(auth));
  const input = { ...sandbox, packageRoot: resolve(packageRoot), authMode: options.authMode ?? 'env', loaderMode: options.loaderMode ?? 'manifest', profileMode: options.profileMode ?? 'explicit' };
  const inputPath = join(sandbox.root, 'input.json');
  writeFileSync(inputPath, JSON.stringify(input));
  const env = childEnvironment(sandbox);
  if (input.authMode === 'env') env.STRING_AI_API_KEY = fixtureKey;
  const child = spawn(process.execPath, ['--import', import.meta.resolve('tsx'),
    fileURLToPath(new URL('./host-runner.ts', import.meta.url)), inputPath], {
    cwd: sandbox.cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  let stdout = ''; let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (data: string) => { stdout += data; });
  child.stderr.setEncoding('utf8').on('data', (data: string) => { stderr += data; });
  const timeout = setTimeout(() => child.kill(), 90_000);
  let status: number | null;
  try {
    status = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject); child.once('close', resolve);
    });
  } finally { clearTimeout(timeout); }
  writeFileSync(join(sandbox.root, 'child.stdout.txt'), stdout);
  writeFileSync(join(sandbox.root, 'child.stderr.txt'), stderr);
  assert.equal(status, 0, `Host failed. Evidence: ${sandbox.root}\n${stderr}\n${stdout}`);
  const report = JSON.parse(readFileSync(join(sandbox.root, 'report.json'), 'utf8'));
  assert.equal(readFileSync(join(sandbox.cwd, 'greet.cjs'), 'utf8'), repairedSource);
  assert.equal(readFileSync(join(sandbox.cwd, 'greet.test.cjs'), 'utf8'), testSource);
  assert.deepEqual(JSON.parse(readFileSync(join(sandbox.cwd, 'test-artifact.json'), 'utf8')), { passed: true, message: '你好，Pi 👋' });
  assert.match(readFileSync(join(sandbox.cwd, 'test-output.tap'), 'utf8'), /# pass 1/);
  const afterAuth = JSON.parse(readFileSync(join(sandbox.agentDir, 'auth.json'), 'utf8'));
  assert.deepEqual(afterAuth['unrelated-fixture'], auth['unrelated-fixture']);
  if (input.authMode === 'env') assert.equal(afterAuth['string-ai'], undefined, 'env key must not persist');
  else assert.deepEqual(afterAuth['string-ai'], { type: 'api_key', key: fixtureKey });
  return { report, evidenceDir: sandbox.root };
}
