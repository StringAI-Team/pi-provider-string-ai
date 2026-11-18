import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startResponsesServer } from '../helpers/responses-server.js';
import { childEnvironment, createSandbox, fixtureKey, originalSource, repairedSource, repository } from './sandbox.js';
// @ts-ignore 测试复用既有严格终态检查器，不使用演示宿主或演示模型。
import { assertSuccessfulRun } from '../../scripts/demo/smoke.mjs';

test('原版 bundled CLI：manifest加载、参考模型选择、xhigh与真实四工具', { timeout: 120_000 }, async () => {
  const sandbox = createSandbox('official-cli');
  const packageRoot = join(sandbox.root, 'package');
  mkdirSync(packageRoot);
  cpSync(join(repository, 'src'), join(packageRoot, 'src'), { recursive: true });
  cpSync(join(repository, 'package.json'), join(packageRoot, 'package.json'));
  writeFileSync(join(sandbox.cwd, 'greet.cjs'), originalSource);
  writeFileSync(join(sandbox.agentDir, 'settings.json'), JSON.stringify({
    enableInstallTelemetry: false, enableAnalytics: false, cacheWarming: 'off',
    compaction: { enabled: false }, retry: { enabled: false },
  }));
  const server = await startResponsesServer('gpt-6-astra');
  writeFileSync(join(sandbox.agentDir, 'string-ai.json'), JSON.stringify({
    version: 1, baseUrl: server.baseUrl, allowInsecureLocalhost: true, useBuiltinOpenAIModels: true,
  }));
  const env = childEnvironment(sandbox);
  delete env.PI_OFFLINE;
  env.STRING_AI_API_KEY = fixtureKey;
  env.STRING_AI_TEST_PORT = String(server.port);
  env.NODE_OPTIONS = `--import=${new URL('./onboarding-guard.mjs', import.meta.url).href}`;
  const hostRoot = join(repository, 'node_modules/@earendil-works/pi-coding-agent');
  const hostManifest = JSON.parse(readFileSync(join(hostRoot, 'package.json'), 'utf8'));
  assert.equal(hostManifest.version, '1.4.0');
  const cli = join(hostRoot, hostManifest.bin.pi);
  const child = spawn(process.execPath, [cli, '--mode', 'rpc', '--no-session', '--no-extensions',
    '-e', packageRoot, '--no-mcp', '--no-skills', '--no-prompt-templates', '--no-themes',
    '--no-context-files', '--tools', 'read,edit,write,bash'], {
    cwd: sandbox.cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
  });
  const events: any[] = [];
  let buffer = '', stderr = '', ended = false, sequence = 0;
  const closed = new Promise<number | null>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code) => { ended = true; resolve(code); });
  });
  child.stdout.setEncoding('utf8').on('data', (text: string) => {
    buffer += text;
    while (buffer.includes('\n')) {
      const end = buffer.indexOf('\n'), line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      if (!line.trim()) continue;
      try { events.push(JSON.parse(line)); } catch { events.push({ type: 'invalid_stdout' }); }
    }
  });
  child.stderr.setEncoding('utf8').on('data', (text: string) => { stderr += text; });
  const wait = async (predicate: (event: any) => boolean, label: string) => {
    const deadline = Date.now() + 45_000;
    while (Date.now() < deadline) {
      const found = events.find(predicate);
      if (found) return found;
      if (ended) throw new Error(`CLI提前退出：${label}`);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(`CLI等待超时：${label}`);
  };
  const request = async (type: string, extra: Record<string, unknown> = {}) => {
    const id = `acceptance-${++sequence}`;
    child.stdin.write(JSON.stringify({ id, type, ...extra }) + '\n');
    const response = await wait((event) => event.type === 'response' && event.id === id, type);
    assert.equal(response.success, true, `${type}失败（仅保留脱敏摘要）`);
    return response.data;
  };
  let passed = false;
  try {
    const commands = (await request('get_commands')).commands.map((item: any) => item.name);
    for (const command of ['string-ai-help', 'string-ai-status', 'string-ai-refresh']) assert.ok(commands.includes(command));
    await request('prompt', { message: '/string-ai-help' });
    // 启动刷新可能仍在进行，显式命令用于确定目录已提交，不发送推理。
    await request('prompt', { message: '/string-ai-refresh' });
    const models = (await request('get_available_models')).models.filter((model: any) => model.provider === 'string-ai');
    assert.deepEqual(models.map((model: any) => model.id), ['gpt-6-astra']);
    assert.doesNotMatch(models[0].name, /Pi参考|插件参考/);
    await request('set_model', { provider: 'string-ai', modelId: 'gpt-6-astra' });
    await request('set_thinking_level', { level: 'xhigh' });
    await request('set_auto_retry', { enabled: false });
    await request('set_auto_compaction', { enabled: false });
    await request('prompt', { message: '/string-ai-status' });
    const start = events.length;
    await request('prompt', { message: '请读取greet.cjs，修复问候，写测试并运行测试。' });
    await wait((event) => events.indexOf(event) >= start && event.type === 'agent_end', '任务终态');
    assertSuccessfulRun(events.slice(start));
    const messages = (await request('get_messages')).messages;
    const tools = messages.filter((message: any) => message.role === 'toolResult');
    assert.deepEqual(tools.map((message: any) => message.toolName), ['read', 'edit', 'write', 'bash']);
    assert.ok(tools.every((message: any) => !message.isError));
    assert.equal(readFileSync(join(sandbox.cwd, 'greet.cjs'), 'utf8'), repairedSource);
    assert.match(readFileSync(join(sandbox.cwd, 'test-output.tap'), 'utf8'), /# pass 1/);
    assert.deepEqual(server.failures, []);
    assert.equal(server.actions.filter((action) => action.path === '/v1/responses').length, 5);
    assert.equal(events.some((event) => event.type === 'invalid_stdout'), false);
    child.stdin.end();
    const code = await Promise.race([closed, new Promise((_, reject) => setTimeout(() => reject(new Error('CLI退出超时')), 10_000).unref())]);
    assert.equal(code, 0);
    passed = true;
    const report = { passed, mock: true, unmodifiedOfficialCli: cli, hostVersion: hostManifest.version,
      node: process.version, modelId: 'gpt-6-astra', thinking: 'xhigh', toolNames: tools.map((tool: any) => tool.toolName),
      responseRequests: 5, modelRequests: server.actions.filter((action) => action.path === '/v1/models').length,
      storeFalse: true, groupParameterAbsent: true, successfulTerminalsVerified: true, publicNetworkAllowed: false, exitCode: code };
    writeFileSync(join(sandbox.root, 'report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ evidence: sandbox.root, ...report }));
  } finally {
    if (!ended) { child.kill(); await closed.catch(() => {}); }
    // 不落完整会话或认证；只写安全测试摘要，stderr按模拟值脱敏。
    writeFileSync(join(sandbox.root, 'stderr.txt'), stderr.replaceAll(fixtureKey, '[REDACTED]'));
    writeFileSync(join(sandbox.root, 'summary.json'), JSON.stringify({ passed, childClosed: ended, eventTypes: events.map((event) => event.type),
      actions: server.actions.map((action) => ({ method: action.method, path: action.path, status: action.status })) }, null, 2));
    await server.close();
  }
});
