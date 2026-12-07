#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createDemoWorkspace, childEnvironment, discoverBash, parseArguments } from './demo/runtime.mjs';
import { startDemoServer, fixtureProfile, banner } from './demo/model.mjs';
import { runSmoke } from './demo/smoke.mjs';
import { prepareDemoHost } from './demo/host.mjs';

const repository = resolve(fileURLToPath(new URL('../', import.meta.url)));
async function main() {
  const options = parseArguments(process.argv.slice(2));
  if (options.help) { console.log('本地 Pi 交互演示（无需全局 Pi，无网页，无真实 Key）\nnode scripts/local-demo.mjs       打开真实 Pi TUI\nnode scripts/local-demo.mjs --smoke  同一 CLI 的 RPC 验证\n进入后输入 /demo-run；/exit 退出。'); return; }
  if (!options.smoke && (!process.stdin.isTTY || !process.stdout.isTTY)) throw new Error('交互演示需要真实终端。请在终端运行 node scripts/local-demo.mjs；自动验证请用 --smoke。');
  const bash = discoverBash();
  const { prepareLocalHost } = await import('./local-host.mjs');
  const baseHost = await prepareLocalHost();
  if (!baseHost.patched) throw new Error('独立本地宿主补丁未就绪');
  const run = createDemoWorkspace(repository);
  const host = prepareDemoHost(baseHost, run);
  const key = 'local-demo-synthetic-' + randomBytes(24).toString('hex');
  const server = await startDemoServer(key);
  let child, exitCode, interrupted = false;
  const env = { ...childEnvironment(run, bash), STRING_AI_API_KEY: key,
    LOCAL_DEMO_PORT: String(server.port), LOCAL_DEMO_WORK: run.work,
    LOCAL_DEMO_NETWORK_LOG: join(run.root, 'network.jsonl'), LOCAL_DEMO_TOOL_LOG: join(run.root, 'tools.jsonl'),
    PI_OFFLINE: '1' };
  const signal = () => { interrupted = true; child?.kill('SIGTERM'); };
  process.on('SIGINT', signal); process.on('SIGTERM', signal);
  let report;
  try {
    // 只提供临时合成环境凭据，不复制用户 auth.json。
    writeFileSync(join(run.agent, 'string-ai.json'), JSON.stringify({ version: 1, baseUrl: server.baseUrl, allowInsecureLocalhost: true, timeoutMs: 5000, models: [fixtureProfile] }), { flag: 'wx' });
    writeFileSync(join(run.agent, 'settings.json'), JSON.stringify({ enableInstallTelemetry: false, enableAnalytics: false,
      cacheWarming: 'off', compaction: { enabled: false }, retry: { enabled: false, maxRetries: 0, provider: { maxRetries: 0, timeoutMs: 10000 } },
      shellPath: bash, defaultProvider: 'string-ai', defaultModel: fixtureProfile.id, defaultThinkingLevel: 'off',
      packages: [], extensions: [], skills: [], prompts: [], themes: [] }), { flag: 'wx' });
    const guard = pathToFileURL(join(host.workspaceRoot, 'scripts/demo/network-guard.mjs')).href;
    const args = ['--import', guard, host.cliPath, '--no-extensions', '--no-skills', '--no-prompt-templates', '--no-themes', '--no-context-files', '--no-mcp',
      '--no-session', '--approve', '--tools', 'read,edit,write,bash', '-e', host.workspaceRoot, '-e', join(host.workspaceRoot, 'scripts/demo/extension.mjs'),
      '--system-prompt', '这是固定流程的本地模拟，不是真实AI。只允许本次示例中的受限工具。',
      ...(options.smoke ? ['--mode', 'rpc'] : [])];
    console.log(`${banner}\n实际文件工具仅限：${run.work}\n输入 /demo-run 开始；/demo-help 帮助；/exit 退出。\n此护栏不是操作系统沙箱，请勿用于真实仓库或输入真实凭据。`);
    child = spawn(process.execPath, args, { cwd: run.work, env, stdio: options.smoke ? ['pipe', 'pipe', 'pipe'] : 'inherit', windowsHide: options.smoke });
    const closed = new Promise((done, fail) => { child.once('error', fail); child.once('close', (code) => { exitCode = code; done(code); }); });
    if (options.smoke) report = await runSmoke(child, closed, run, host);
    else { await closed; if (exitCode !== 0 && !interrupted) throw new Error(`Pi 退出码：${exitCode}`); }
  } finally {
    process.removeListener('SIGINT', signal); process.removeListener('SIGTERM', signal);
    if (child && child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM');
      await new Promise((done) => { child.once('close', done); setTimeout(done, 3000).unref(); });
    }
    await server.close();
    writeFileSync(join(run.root, 'http-actions.json'), JSON.stringify({ actions: server.actions, failures: server.failures }, null, 2));
    console.log(`演示已退出；成果保留：${run.work}`);
  }
  if (options.smoke) {
    const network = existsSync(env.LOCAL_DEMO_NETWORK_LOG) ? readFileSync(env.LOCAL_DEMO_NETWORK_LOG, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [];
    const blocked = network.filter((event) => event.type === 'blocked').length;
    const connections = network.filter((event) => event.type === 'connect');
    if (blocked || server.failures.length || connections.length === 0 || connections.some((event) => event.host !== '127.0.0.1' || event.port !== server.port))
      throw new Error('本地演示出现网络拒绝、证据缺失或协议失败，请检查证据');
    if (server.actions.some((action) => action.status !== 200 || !['/v1/models', '/v1/responses'].includes(action.path))) throw new Error('非预期HTTP请求');
    Object.assign(report, { success: true, serverClosed: true, childPid: child.pid, childExitCode: exitCode, publicNetworkRequests: 0,
      node: process.version, baseUrl: server.baseUrl, networkTraceVerified: true, loopbackConnections: connections.length,
      blockedConnections: blocked, modelRequests: server.actions.filter((action) => action.path === '/v1/models').length,
      responseRequests: server.actions.filter((action) => action.path === '/v1/responses').length, networkGuard: 'process-level, not OS sandbox' });
    const reportPath = join(run.root, 'report.json');
    writeFileSync(reportPath, JSON.stringify(report, null, 2));
    console.log('LOCAL_DEMO_REPORT=' + reportPath);
  }
}
main().catch((error) => { console.error('本地演示未完成：' + error.message); process.exitCode = 1; });
