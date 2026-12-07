import { existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';

export const originalSource = "exports.greet = (name) => '你好' + name;\n";

export function parseArguments(args) {
  if (args.length === 0) return { smoke: false, help: false };
  if (args.length === 1 && ['--smoke', '--help', '-h'].includes(args[0]))
    return { smoke: args[0] === '--smoke', help: args[0] !== '--smoke' };
  throw new Error('不支持的参数。仅接受 --smoke 或 --help；不接受真实 Key、端点或外部配置。');
}

export function createDemoWorkspace(repository) {
  const parent = join(resolve(repository), '.runtime', 'demo');
  for (const directory of [join(repository, '.runtime'), parent]) {
    if (existsSync(directory) && lstatSync(directory).isSymbolicLink()) throw new Error('拒绝符号链接运行目录');
    mkdirSync(directory, { recursive: true });
  }
  const root = mkdtempSync(join(parent, 'run-'));
  const run = { root, work: join(root, 'work'), home: join(root, 'home'), agent: join(root, 'agent'), temp: join(root, 'temp') };
  for (const directory of [run.work, run.home, run.agent, run.temp]) mkdirSync(directory);
  writeFileSync(join(run.work, 'greet.cjs'), originalSource, { flag: 'wx' });
  return run;
}

export function discoverBash(source = process.env) {
  const path = Object.entries(source).find(([key]) => key.toLowerCase() === 'path')?.[1] ?? '';
  const candidates = process.platform === 'win32'
    ? ['D:/Git/bin/bash.exe', 'C:/Program Files/Git/bin/bash.exe', 'C:/Program Files (x86)/Git/bin/bash.exe', ...path.split(delimiter).map((entry) => join(entry, 'bash.exe'))]
    : ['/bin/bash', '/usr/bin/bash', ...path.split(delimiter).map((entry) => join(entry, 'bash'))];
  const found = candidates.find((file) => existsSync(file) && lstatSync(file).isFile());
  if (!found) throw new Error('未找到 Bash。请安装 Git for Windows（无需修改系统 PATH），或将 Bash 放入 PATH。');
  return realpathSync(found);
}

export function childEnvironment(run, bash, source = process.env) {
  const env = {};
  for (const name of ['PATH', 'SystemRoot', 'WINDIR', 'COMSPEC', 'PATHEXT', 'ProgramFiles', 'ProgramFiles(x86)', 'TERM', 'COLORTERM']) {
    const entry = Object.entries(source).find(([key]) => key.toLowerCase() === name.toLowerCase());
    if (entry?.[1]) env[name] = entry[1];
  }
  env.PATH = [dirname(process.execPath), dirname(bash), env.PATH ?? ''].join(delimiter);
  return { ...env, HOME: run.home, USERPROFILE: run.home, APPDATA: join(run.home, 'AppData', 'Roaming'),
    LOCALAPPDATA: join(run.home, 'AppData', 'Local'), XDG_CONFIG_HOME: join(run.home, '.config'),
    XDG_CACHE_HOME: join(run.home, '.cache'), TMPDIR: run.temp, TEMP: run.temp, TMP: run.temp,
    PI_CODING_AGENT_DIR: run.agent, PI_SKIP_VERSION_CHECK: '1',
    GIT_CONFIG_GLOBAL: join(run.home, '.gitconfig'), GIT_CONFIG_NOSYSTEM: '1',
    npm_config_userconfig: join(run.home, '.npmrc'), npm_config_globalconfig: join(run.home, 'global.npmrc'),
    npm_config_cache: join(run.temp, 'npm-cache'), npm_config_offline: 'true',
    npm_config_audit: 'false', npm_config_fund: 'false', npm_config_update_notifier: 'false' };
}
