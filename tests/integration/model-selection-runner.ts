import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fixture as catalogFixture, config } from '../helpers/provider-fixture.js';
import type { AgentSession, ExtensionUIContext } from '@earendil-works/pi-coding-agent';
// @ts-ignore 测试护栏没有类型声明。
import { allowFixturePort, blockedConnections } from './network-guard.mjs';

const input = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const server = await catalogFixture(); allowFixturePort(new URL(server.baseUrl).port);
let session: AgentSession | undefined;
let releaseSlow: (() => void) | undefined;
try {
  const profiles = config(server.baseUrl);
  if (input.multiple) {
    profiles.models.push({ ...profiles.models[0], id: 'fixture-second', name: '第二个测试模型' });
    server.state.data.push({ id: 'fixture-second' });
  }
  // 在线目录阶段允许真实账户钩子执行；元数据只返回明确404，不伪装目录。
  server.state.handler = (req, res) => {
    assert.equal(req.method, 'GET');
    if (req.url === '/v1/models') { res.end(JSON.stringify({ data: server.state.data })); return; }
    assert.ok(['/v1/sub2api/balance', '/v1/sub2api/billing', `/v1/sub2api/pricing?${new URLSearchParams(server.state.data.map((m) => ['model', m.id])).toString()}`].includes(req.url!), req.url);
    res.writeHead(404); res.end('{}');
  };
  const catalogRequests = () => server.requests.filter((r) => r.url === '/v1/models');
  writeFileSync(join(input.agentDir, 'string-ai.json'), JSON.stringify(profiles));
  const sdk = await import('@earendil-works/pi-coding-agent');
  const { createAgentSessionServices, createAgentSession, SessionManager, SettingsManager } = sdk;
  const settingsManager = SettingsManager.inMemory({ enableInstallTelemetry: false, enableAnalytics: false, cacheWarming: 'off', retry: { enabled: false } });
  const services = await createAgentSessionServices({ cwd: input.cwd, agentDir: input.agentDir, settingsManager,
    resourceLoaderOptions: { additionalExtensionPaths: [input.packageRoot], noExtensions: true, noSkills: true,
      noPromptTemplates: true, noThemes: true, noContextFiles: true } });
  assert.deepEqual(services.diagnostics, []);
  assert.deepEqual(services.resourceLoader.getExtensions().errors, []);
  const runtime = services.modelRuntime;
  const created = await createAgentSession({ cwd: input.cwd, agentDir: input.agentDir, modelRuntime: runtime,
    resourceLoader: services.resourceLoader, settingsManager, tools: [], sessionManager: SessionManager.inMemory(input.cwd) });
  session = created.session;
  const beforeModel = session.model;
  assert.ok(!beforeModel || beforeModel.provider === 'unknown');
  const settingsPath = join(input.agentDir, 'settings.json');
  const originalSettings = JSON.stringify({ defaultProvider: 'other', defaultModel: 'concurrent-user-choice' });
  writeFileSync(settingsPath, originalSettings);
  const notices: string[] = [];
  const ui = { notify: (text: string) => notices.push(text),
    select: async () => { assert.fail('插件不得弹出自己的选模框'); },
    confirm: async () => { assert.fail('插件不得排队写默认值'); },
  } as unknown as ExtensionUIContext;
  await session.bindExtensions({ mode: 'tui', uiContext: ui });
  await runtime.login('string-ai', 'api_key', { prompt: async () => 'fixture-not-real', notify: () => {} });
  // 只在在线目录阶段解除进程离线门，回环护栏仍有效。
  delete process.env.PI_OFFLINE;
  const hostErrors: string[] = [];
  if (input.multiple) {
    // 另一个已认证 Provider 挂起全量刷新，复现本 Provider 先发布、宿主快照未就绪。
    const { createProvider, envApiKeyAuth } = await import('@earendil-works/pi-ai');
    const gate = new Promise<void>((resolve) => { releaseSlow = resolve; });
    const slow = createProvider({ id: 'slow-fixture', name: 'slow fixture', models: [],
      auth: { apiKey: envApiKeyAuth('Fixture only', []) },
      api: { stream: () => { throw new Error('不应推理'); }, streamSimple: () => { throw new Error('不应推理'); } },
    });
    runtime.registerNativeProvider({ ...slow, refreshModels: async (ctx) => { if (ctx.allowNetwork) await gate; } });
    await runtime.login('slow-fixture', 'api_key', { prompt: async () => 'fixture-slow', notify: () => {} });
    const refresh = runtime.refresh({ allowNetwork: true, force: true });
    for (let i = 0; i < 100 && catalogRequests().length === 0; i++) await wait(10);
    assert.equal(catalogRequests().length, 1);
    await wait(250);
    assert.equal(runtime.getAvailableSnapshot().filter((m) => m.provider === 'string-ai').length, 0);
    assert.equal(notices.filter((text) => !text.includes('价卡')).length, 0, '快照未就绪前不误报无模型');
    releaseSlow!();
    const result = await refresh; assert.equal(result.errors.size, 0);
  } else {
    // 调用实际 TUI 登录完成方法；仅终端渲染为替身，不修改宿主安装或原型。
    const entry = pathToFileURL(join(input.repository, 'node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/interactive-mode.js')).href;
    const { InteractiveMode } = await import(entry);
    let refreshed: Promise<unknown> | undefined;
    const receiver = { session: { model: session.model, modelRuntime: {
      getAvailableSnapshot: () => runtime.getAvailableSnapshot(),
      refresh: (options: object) => { refreshed = runtime.refresh({ ...options, allowNetwork: true }); return refreshed; },
    } }, updateAvailableProviderCount: async () => {}, footer: { invalidate() {} },
      updateEditorBorderColor() {}, showStatus() {}, showError: (text: string) => hostErrors.push(text),
      showWarning: (text: string) => { assert.fail(text); }, ui: { requestRender() {} },
    };
    await InteractiveMode.prototype.completeProviderAuthentication.call(receiver, 'string-ai', 'String AI', 'api_key',
      { provider: 'unknown', id: 'unknown', api: 'unknown' });
    assert.ok(refreshed); await refreshed;
    assert.ok(hostErrors.some((text) => text.includes('no default model')), '保留宿主既有红字，不伪装已消除');
  }
  for (let i = 0; i < 100 && !notices.some((text) => text.includes('Ctrl+S')); i++) await wait(20);
  assert.equal(notices.filter((text) => text.includes('Ctrl+S')).length, 1);
  assert.equal(session.model, beforeModel, '插件不在背景改模型');
  assert.equal(readFileSync(settingsPath, 'utf8'), originalSettings, '插件不写默认设置');
  assert.equal(settingsManager.getDefaultProvider(), undefined);
  assert.equal(catalogRequests().length, 1);
  assert.equal(server.requests.filter((req) => req.url !== '/v1/models').length, 3, '在线账户只执行一轮明确元数据GET');
  assert.deepEqual(blockedConnections, []);
  assert.equal(existsSync(join(input.cwd, '.pi', 'settings.json')), false);
  console.log(JSON.stringify({ success: true, scenario: input.multiple ? 'real all-provider refresh with slow provider' : 'real completeProviderAuthentication with renderer facade',
    guidanceCount: 1, hostWarningRetained: hostErrors.length > 0, modelUnchanged: true, defaultsUnchanged: true, catalogRequests: 1, inferenceRequests: 0 }));
} finally { releaseSlow?.(); session?.dispose(); await server.close(); }
