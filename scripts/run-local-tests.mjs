import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareLocalHost } from './local-host.mjs';

export const defaultGates = Object.freeze(['unit', 'integration', 'package', 'check', 'lint']);

/** 仅接受完整、唯一且总数自洽的TAP统计，防止spec输出被误报为全绿。 */
export function parseTapCounts(stdout) {
  const counts = {};
  for (const key of ['tests', 'pass', 'fail', 'cancelled', 'skipped', 'todo']) {
    const matches = [...stdout.matchAll(new RegExp(`^# ${key} (\\d+)\\r?$`, 'gm'))];
    if (matches.length !== 1) throw new Error(`TAP统计缺失或重复: ${key}`);
    counts[key] = Number(matches[0][1]);
    if (!Number.isSafeInteger(counts[key])) throw new Error(`TAP统计无效: ${key}`);
  }
  if (counts.tests <= 0 || counts.tests !== counts.pass + counts.fail + counts.cancelled + counts.skipped + counts.todo) throw new Error('TAP测试总数不一致');
  return counts;
}

/** 在隔离的修补宿主中运行原项目验收，不省略失败测试。 */
export async function runLocalTests({ gates = defaultGates } = {}) {
  if (!Array.isArray(gates) || !gates.length || gates.some((gate) => !defaultGates.includes(gate)) || new Set(gates).size !== gates.length) throw new Error('Unknown or duplicate local test gates');
  if (!process.env.TMPDIR) throw new Error('Set TMPDIR explicitly to the Hermes scratch directory');
  const runtime = await prepareLocalHost();
  const root = runtime.workspaceRoot;
  const runDirectory = mkdtempSync(join(root, '../test-run-'));
  const home = join(runDirectory, 'home');
  const agent = join(runDirectory, 'agent');
  mkdirSync(home); mkdirSync(agent);
  const env = {};
  for (const name of ['PATH', 'SystemRoot', 'WINDIR', 'COMSPEC', 'PATHEXT', 'ProgramFiles', 'ProgramFiles(x86)']) {
    const key = Object.keys(process.env).find((key) => key.toLowerCase() === name.toLowerCase());
    if (key) env[name] = process.env[key];
  }
  Object.assign(env, { HOME: home, USERPROFILE: home, APPDATA: join(home, 'AppData/Roaming'), LOCALAPPDATA: join(home, 'AppData/Local'), XDG_CONFIG_HOME: join(home, '.config'), XDG_CACHE_HOME: join(home, '.cache'), PI_CODING_AGENT_DIR: agent, PI_OFFLINE: '1', NO_COLOR: '1', CI: '1', TMPDIR: process.env.TMPDIR, TEMP: process.env.TMPDIR, TMP: process.env.TMPDIR, BASH_ENV: '', ENV: '', GIT_CONFIG_GLOBAL: join(home, '.gitconfig'), GIT_CONFIG_NOSYSTEM: '1', npm_config_userconfig: join(home, '.npmrc'), npm_config_globalconfig: join(home, 'global.npmrc'), npm_config_cache: join(runDirectory, 'npm-cache'), npm_config_offline: 'true', npm_config_audit: 'false', npm_config_fund: 'false', npm_config_update_notifier: 'false' });
  const npmCli = join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js');
  if (existsSync(npmCli)) env.npm_execpath = npmCli;
  const testFiles = (path) => readdirSync(join(root, path)).filter((name) => name.endsWith('.test.ts')).sort().map((name) => `${path}/${name}`);
  const commands = {
    unit: ['--import', 'tsx', '--test', '--test-reporter=tap', ...testFiles('tests')],
    integration: ['--import', 'tsx', '--test', '--test-reporter=tap', ...testFiles('tests/integration')],
    package: ['scripts/verify-package.mjs'],
    check: ['node_modules/typescript/bin/tsc', '--noEmit'],
    lint: ['node_modules/@biomejs/biome/bin/biome', 'lint', 'src'],
  };
  const results = [];
  for (const gate of gates) {
    const args = commands[gate];
    const result = spawnSync(process.execPath, args, { cwd: root, env, encoding: 'utf8', windowsHide: true, timeout: 180_000, maxBuffer: 16 * 1024 * 1024 });
    const stdout = result.stdout ?? ''; const stderr = result.stderr ?? '';
    const logPath = join(runDirectory, `${gate}.log`);
    writeFileSync(logPath, stdout + stderr, { flag: 'wx' });
    let counts = {}; let countError;
    if (gate === 'unit' || gate === 'integration') {
      try { counts = parseTapCounts(stdout); } catch (error) { countError = error.message; }
    }
    const allTestsPassed = !('tests' in counts) || counts.tests === counts.pass;
    results.push({ gate, command: [process.execPath, ...args], status: result.status, signal: result.signal, passed: result.status === 0 && !result.error && !countError && allTestsPassed, counts, logPath, ...(result.error ? { error: result.error.message } : {}), ...(countError ? { countError } : {}) });
  }
  const report = { localPatchOnly: true, runtime, runDirectory, passed: results.every((item) => item.passed), results };
  writeFileSync(join(runDirectory, 'result.json'), JSON.stringify(report, null, 2), { flag: 'wx' });
  return report;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    if (args.some((arg) => !arg.startsWith('--only=')) || args.length > 1) throw new Error('Usage: node scripts/run-local-tests.mjs [--only=unit,integration,package,check,lint]');
    const report = await runLocalTests(args.length ? { gates: args[0].slice(7).split(',') } : {});
    console.log(JSON.stringify(report, null, 2));
    if (!report.passed) process.exitCode = 1;
  } catch (error) { console.error(JSON.stringify({ passed: false, error: error.message })); process.exitCode = 1; }
}
