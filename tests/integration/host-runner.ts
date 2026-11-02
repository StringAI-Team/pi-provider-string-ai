import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startResponsesServer, finalText, fixtureProfile } from '../helpers/responses-server.js';
import { fixtureKey, originalSource, repairedSource } from './sandbox.js';
// @ts-ignore 测试专用 JavaScript 预加载模块没有类型声明。
import { allowFixturePort, blockedConnections, fetchActions } from './network-guard.mjs';

const input = JSON.parse(readFileSync(process.argv[2], 'utf8'));
assert.equal(process.cwd(), input.cwd);
assert.equal(process.env.HOME, input.home);
assert.equal(process.env.USERPROFILE, input.home);
assert.equal(process.env.PI_CODING_AGENT_DIR, input.agentDir);
for (const name of ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'HTTP_PROXY', 'HTTPS_PROXY', 'NODE_PATH']) assert.equal(process.env[name], undefined);
const beforeSource = readFileSync(join(input.cwd, 'greet.cjs'), 'utf8');
assert.equal(beforeSource, originalSource);
const modelId = input.profileMode === 'builtin' ? 'gpt-6-astra' : fixtureProfile.id;
const server = await startResponsesServer(modelId);
allowFixturePort(server.port);
const events: unknown[] = [];
let session: import('@earendil-works/pi-coding-agent').AgentSession | undefined;
try {
  writeFileSync(join(input.agentDir, 'string-ai.json'), JSON.stringify({ version: 1, baseUrl: server.baseUrl,
    allowInsecureLocalhost: true, timeoutMs: 5000,
    ...(input.profileMode === 'builtin' ? { useBuiltinOpenAIModels: true } : { models: [fixtureProfile] }) }));
  const { createAgentSessionServices, createAgentSession, SessionManager, SettingsManager } = await import('@earendil-works/pi-coding-agent');
  const settingsManager = SettingsManager.inMemory({
    enableInstallTelemetry: false, enableAnalytics: false, cacheWarming: 'off',
    compaction: { enabled: false }, retry: { enabled: false, provider: { maxRetries: 0, timeoutMs: 10000 } },
  });
  assert.equal(settingsManager.getTransport(), 'auto', '使用宿主默认传输，不能靠测试专用SSE设置绕过兼容问题');
  // 独立源入口诊断绕过 jiti；不能替代必须通过的 manifest 包验收。
  const extensionFactories = input.loaderMode === 'native-source'
    ? [(await import('../../src/index.js')).default] : undefined;
  const services = await createAgentSessionServices({ cwd: input.cwd, agentDir: input.agentDir, settingsManager,
    resourceLoaderOptions: { additionalExtensionPaths: extensionFactories ? [] : [input.packageRoot], extensionFactories, noExtensions: true, noSkills: true,
      noPromptTemplates: true, noThemes: true, noContextFiles: true,
      systemPrompt: 'You are executing a deterministic MOCK integration fixture. Only operate on relative files in the sandbox.' } });
  assert.deepEqual(services.diagnostics, []);
  assert.deepEqual(services.resourceLoader.getExtensions().errors, []);
  assert.equal(services.resourceLoader.getExtensions().extensions.length, 1);
  const runtime = services.modelRuntime;
  assert.equal(runtime.getRegisteredNativeProvider('string-ai'), undefined, 'factory 阶段不得提前注册共享 Provider');
  const bootstrap = await createAgentSession({ cwd: input.cwd, agentDir: input.agentDir, modelRuntime: runtime,
    resourceLoader: services.resourceLoader, settingsManager, tools: [], sessionManager: SessionManager.inMemory(input.cwd) });
  try { await bootstrap.session.bindExtensions({}); } finally { bootstrap.session.dispose(); }
  assert.ok(runtime.getProvider('string-ai'), 'manifest session_start must register native provider');
  assert.equal(server.actions.length, 0, 'startup/registration must remain offline');
  let loginPrompts = 0;
  if (input.authMode === 'login') {
    assert.equal(process.env.STRING_AI_API_KEY, undefined);
    await runtime.login('string-ai', 'api_key', {
      async prompt(prompt) { assert.equal(prompt.type, 'secret'); loginPrompts++; return fixtureKey; },
      notify(event) {
        assert.equal(event.type, 'info', '只允许说明文字，不触发 OAuth 或打开网页');
        assert.equal(JSON.stringify(event).includes(fixtureKey), false);
      },
    });
    assert.equal(loginPrompts, 1);
  }
  assert.equal(server.actions.length, 0, 'native login synchronizes offline; discovery requires explicit refresh');
  // 本阶段显式联网到已授权回环；PI_OFFLINE 存在时插件现在严格禁止目录GET。
  delete process.env.PI_OFFLINE;
  const refreshed = await runtime.refresh({ providers: ['string-ai'], allowNetwork: true, force: true });
  process.env.PI_OFFLINE = '1';
  assert.equal(refreshed.aborted, false);
  assert.equal(refreshed.errors.size, 0, JSON.stringify([...refreshed.errors]));
  assert.deepEqual(server.actions.map(({ method, path }) => ({ method, path })), [{ method: 'GET', path: '/v1/models' }]);
  const model = runtime.getModel('string-ai', modelId);
  assert.ok(model, 'profiled discovered model must be available after explicit host refresh');
  assert.equal(model.api, 'openai-responses');
  assert.equal(model.baseUrl, server.baseUrl);
  assert.equal(runtime.getModel('string-ai', 'unprofiled-must-not-be-enabled'), undefined);
  const created = await createAgentSession({ cwd: input.cwd, agentDir: input.agentDir, modelRuntime: runtime,
    resourceLoader: services.resourceLoader, settingsManager, model, thinkingLevel: input.profileMode === 'builtin' ? 'xhigh' : 'off',
    tools: ['read', 'edit', 'write', 'bash'], sessionManager: SessionManager.inMemory(input.cwd) });
  session = created.session;
  session.subscribe((event) => events.push(JSON.parse(JSON.stringify(event))));
  await session.bindExtensions({});
  await session.prompt('请读取 greet.cjs，修复中文问候为「你好，Pi 👋」，写入测试，用 bash 运行真实测试并总结。');
  const messages = session.messages;
  const assistants = messages.filter((message) => message.role === 'assistant');
  const results = messages.filter((message) => message.role === 'toolResult');
  assert.deepEqual(server.failures, [], 'fixture HTTP assertions must succeed');
  assert.equal(assistants.length, 5, JSON.stringify(assistants));
  assert.deepEqual(results.map((message) => message.toolName), ['read', 'edit', 'write', 'bash']);
  assert.ok(results.every((message) => !message.isError), JSON.stringify(results));
  assert.equal(assistants.at(-1)?.stopReason, 'stop');
  assert.equal(assistants.at(-1)?.content.filter((block) => block.type === 'text').map((block) => block.text).join(''), finalText);
  const deltas = (events as Array<{ type: string; assistantMessageEvent?: { type: string; delta?: string } }>)
    .filter((event) => event.type === 'message_update' && event.assistantMessageEvent?.type === 'text_delta')
    .map((event) => event.assistantMessageEvent?.delta ?? '').join('');
  assert.equal(deltas, finalText, 'streamed UTF-8/emoji deltas must match final text, not just output_item.done');
  for (const message of assistants) {
    assert.equal(message.api, 'openai-responses');
    assert.equal(message.provider, 'string-ai');
    assert.equal(message.model, modelId);
    assert.equal(message.usage.input, 85); assert.equal(message.usage.output, 23);
    assert.equal(message.usage.cacheRead, 10); assert.equal(message.usage.cacheWrite, 5);
    assert.equal(message.usage.reasoning, 2); assert.equal(message.usage.totalTokens, 123);
    assert.ok(message.usage.cost.total > 0);
  }
  assert.deepEqual(server.failures, []);
  assert.equal(server.actions.length, 6);
  assert.ok(server.actions.every((action) => action.status === 200));
  assert.equal(server.actions.filter((action) => action.path.includes('/chat/completions')).length, 0);
  assert.deepEqual(blockedConnections, [], 'there must be no attempted nonfixture network access');
  assert.deepEqual(fetchActions, server.actions.map(({ method, path }) => ({ method, path })),
    'every fetch action must correspond to an asserted fixture HTTP request');
  assert.equal(readFileSync(join(input.cwd, 'greet.cjs'), 'utf8'), repairedSource);
  assert.deepEqual(JSON.parse(readFileSync(join(input.cwd, 'test-artifact.json'), 'utf8')), { passed: true, message: '你好，Pi 👋' });
  const afterSource = readFileSync(join(input.cwd, 'greet.cjs'), 'utf8');
  assert.notEqual(beforeSource, afterSource);
  const diff = `--- a/greet.cjs\n+++ b/greet.cjs\n@@ -1 +1 @@\n-${beforeSource}+${afterSource}`;
  writeFileSync(join(input.root, 'sandbox.diff'), diff);
  writeFileSync(join(input.root, 'report.json'), JSON.stringify({ fixture: 'MOCK SSE; not a live model',
    host: '@earendil-works/pi-coding-agent@1.4.0', node: process.version, platform: process.platform,
    authMode: input.authMode, loaderMode: input.loaderMode, profileMode: input.profileMode, modelId, transport: settingsManager.getTransport(), loginPrompts, packageRoot: input.packageRoot,
    packageHasNodeModules: existsSync(join(input.packageRoot, 'node_modules')),
    modelRequests: server.actions.filter((action) => action.path === '/v1/models').length,
    responseRequests: server.actions.filter((action) => action.path === '/v1/responses').length,
    toolResultRounds: results.length, toolNames: results.map((message) => message.toolName),
    totalTokens: assistants.reduce((sum, message) => sum + message.usage.totalTokens, 0),
    publicNetworkRequests: 0, blockedConnections, finalText, evidenceFiles: ['http-actions.json', 'events.json', 'sandbox.diff', 'work/test-output.tap', 'work/test-artifact.json'] }, null, 2));
} finally {
  session?.dispose();
  writeFileSync(join(input.root, 'http-actions.json'), JSON.stringify({ actions: server.actions.map((action) => ({ ...action, authorization: '[REDACTED]' })), failures: server.failures, fetchActions, blockedConnections }, null, 2));
  writeFileSync(join(input.root, 'events.json'), JSON.stringify(events, null, 2));
  await server.close();
}
