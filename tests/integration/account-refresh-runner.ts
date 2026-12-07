import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import type { AgentSession, ExtensionUIContext } from '@earendil-works/pi-coding-agent';
import { config, fixture, profile } from '../helpers/provider-fixture.js';
// @ts-ignore 护栏在 SDK 导入前由隔离子进程预加载。
import { allowFixturePort, blockedConnections } from './network-guard.mjs';

const input = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const observed_at = '2026-10-26T03:04:05Z';
const f = await fixture(); allowFixturePort(new URL(f.baseUrl).port);
const statuses: (string | undefined)[] = []; const notices: string[] = [];
const wait = async (condition: () => boolean, message: string) => {
  for (let i = 0; i < 300 && !condition(); i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(condition(), message);
};
let session: AgentSession | undefined;
let selector: any;
let releasePricing: (() => void) | undefined;
let holdPricing = input.scenario === 'late-selector';
let holdCatalogs = false;
let releaseCatalog: (() => void) | undefined;
let heldCatalog: import('node:http').ServerResponse | undefined;
let releaseOther: (() => void) | undefined;
let otherAborted = false;
let otherRefreshes = 0;
try {
  assert.equal(process.version, 'v22.23.2');
  assert.equal(JSON.parse(readFileSync(join(input.repository, 'node_modules/@earendil-works/pi-coding-agent/package.json'), 'utf8')).version, '1.4.0');
  await assert.rejects(fetch('https://example.invalid/guard-negative'), /INTEGRATION_NETWORK_DENIED/);
  assert.deepEqual(blockedConnections, ['https://example.invalid']);
  f.state.handler = (req, res) => {
    const path = new URL(req.url!, f.baseUrl).pathname;
    let body: unknown;
    if (path.endsWith('/models')) body = { data: [{ id: 'fixture-model' }] };
    else if (path.endsWith('/balance')) body = { object: 'sub2api.key_balance', schema_version: 1, currency: 'USD', balance: 42, observed_at };
    else if (path.endsWith('/billing')) body = { schema_version: 1, effective_rate_multiplier: 0.75, observed_at };
    else if (path.endsWith('/pricing')) body = { object: 'sub2api.key_pricing', schema_version: 1, currency: 'USD', unit: 'per_million_tokens',
      observed_at, effective_rate_multiplier: 0.75, data: [{ id: 'fixture-model', available: true, billing_mode: 'tokens', estimated: true,
        input: 7, output: 9, cache_read: null, cache_write: 1, price_multiplier: 1.5 }] };
    else { res.statusCode = 404; body = {}; }
    const send = () => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(body)); };
    if (holdPricing && path.endsWith('/pricing')) { releasePricing = send; return; }
    if (holdCatalogs && path.endsWith('/models')) { heldCatalog = res; releaseCatalog = send; return; }
    send();
  };
  writeFileSync(join(input.agentDir, 'string-ai.json'), JSON.stringify({ ...config(f.baseUrl), timeoutMs: 10_000 }));
  const sdk = await import('@earendil-works/pi-coding-agent');
  const { envApiKeyAuth, InMemoryCredentialStore, InMemoryModelsStore } = await import('@earendil-works/pi-ai');
  // 宿主在创建时捕获离线设置；构建可联网的真实 runtime，目录端点仅限回环。
  delete process.env.PI_OFFLINE;
  const runtime = await sdk.ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsStore: new InMemoryModelsStore(),
    modelsPath: null, catalogBaseUrl: f.baseUrl, allowModelNetwork: false });
  process.env.PI_OFFLINE = '1';
  const settings = sdk.SettingsManager.inMemory({ enableInstallTelemetry: false, enableAnalytics: false, cacheWarming: 'off',
    retry: { enabled: false }, defaultProvider: 'string-ai', defaultModel: 'fixture-model' });
  const services = await sdk.createAgentSessionServices({ cwd: input.cwd, agentDir: input.agentDir, settingsManager: settings, modelRuntime: runtime,
    resourceLoaderOptions: { additionalExtensionPaths: [input.packageRoot], noExtensions: true, noSkills: true,
      noPromptTemplates: true, noThemes: true, noContextFiles: true } });
  assert.deepEqual(services.diagnostics, []); assert.deepEqual(services.resourceLoader.getExtensions().errors, []);
  assert.equal(services.modelRuntime, runtime);
  const filteredId = 'account-refresh-filtered-fixture';
  const filteredModels = ['public', 'denied'].map((id) => ({ ...structuredClone(profile), id, name: id,
    provider: filteredId, api: 'openai-responses' as const, baseUrl: f.baseUrl }));
  runtime.registerNativeProvider({ id: filteredId, name: '过滤对照', auth: { apiKey: envApiKeyAuth('隔离测试 Key', []) },
    stream: () => { throw new Error('账户测试不得推理'); }, streamSimple: () => { throw new Error('账户测试不得推理'); },
    getModels: () => structuredClone(filteredModels), filterModels: (models) => models.filter((model) => model.id === 'public'),
    refreshModels: async (context) => {
      otherRefreshes++;
      if (!holdCatalogs) return;
      await new Promise<void>((resolve) => {
        const abort = () => { otherAborted = true; resolve(); };
        releaseOther = () => { context.signal.removeEventListener('abort', abort); resolve(); };
        context.signal.addEventListener('abort', abort, { once: true });
      });
    } });
  await runtime.setRuntimeApiKey(filteredId, 'fixture-filtered-key');
  const created = await sdk.createAgentSession({ cwd: input.cwd, agentDir: input.agentDir, modelRuntime: runtime,
    resourceLoader: services.resourceLoader, settingsManager: settings, tools: [], sessionManager: sdk.SessionManager.inMemory(input.cwd) });
  session = created.session;
  const ui = { notify: (text: string) => notices.push(text), setStatus: (_key: string, text?: string) => statuses.push(text) } as unknown as ExtensionUIContext;
  await session.bindExtensions({ mode: 'tui', uiContext: ui });
  await runtime.login('string-ai', 'api_key', { prompt: async () => 'fixture-account-key', notify() {} });
  // 本阶段显式联网到已授权回环；PI_OFFLINE 存在时插件现在严格禁止目录GET。
  delete process.env.PI_OFFLINE;
  await runtime.refresh({ allowNetwork: true, force: true });
  const selected = runtime.getAvailableSnapshot().find((model) => model.provider === 'string-ai')!;
  assert.ok(selected); await session.setModel(selected);
  const provider = runtime.getRegisteredNativeProvider('string-ai') as import('../../src/provider.js').StringAiProvider;
  const filtered = () => runtime.getAvailableSnapshot().filter((model) => model.provider === filteredId).map((model) => model.id);
  assert.deepEqual(filtered(), ['public'], '前置条件：真实宿主已认证且过滤掉 denied');
  delete process.env.PI_OFFLINE;
  await (session as any)._extensionRunner.emit({ type: 'session_start' });
  if (input.scenario === 'late-selector') {
    await wait(() => !!releasePricing, '真实回环价卡请求应挂起');
    const host = join(input.repository, 'node_modules/@earendil-works/pi-coding-agent/dist');
    const { ModelSelectorComponent } = await import(pathToFileURL(join(host, 'modes/interactive/components/model-selector.js')).href);
    const { initTheme } = await import(pathToFileURL(join(host, 'modes/interactive/theme/theme.js')).href);
    initTheme('dark', false);
    const open = () => new ModelSelectorComponent({ requestRender() {} }, selected, runtime, [],
      () => assert.fail('插件不得选择模型'), () => {}, 'fixture-model', () => assert.fail('插件不得保存默认'));
    const render = () => stripVTControlCharacters(selector.render(240).join('\n'));
    const catalogsBeforeOpen = f.requests.filter((request) => request.url?.endsWith('/models')).length;
    selector = open();
    await wait(() => selector.refreshStatusMessage !== 'Refreshing model catalogs…', '原生选模初次刷新完成');
    assert.equal(f.requests.filter((request) => request.url?.endsWith('/models')).length, catalogsBeforeOpen + 1, '原生选择器应实际联网刷新回环目录');
    assert.ok(!render().includes('String 积分'), '慢价卡尚未到达');
    holdPricing = false; releasePricing!();
    await wait(() => !!provider.account.snapshot().pricing.value, '慢价卡应完成');
    assert.ok(!render().includes('String 积分'), '宿主已打开选择器不会订阅迟到价卡');
    assert.ok(notices.some((text) => /价卡.*重新打开.*\/model/.test(text)), '慢价卡必须明确提示重新打开 /model');
    assert.match(statuses.at(-1)!, /价卡.*重新打开.*\/model/, '提示保留在状态栏，不能只依赖一次通知');
    writeFileSync(join(input.root, 'selector-before-reopen.txt'), render());
    selector.dispose(); selector = open();
    await wait(() => selector.refreshStatusMessage !== 'Refreshing model catalogs…', '重开原生选择器完成刷新');
    assert.equal(f.requests.filter((request) => request.url?.endsWith('/models')).length, catalogsBeforeOpen + 2, '重开选择器使用原生刷新而非手工重建快照');
    assert.match(render(), /String 积分/); assert.match(render(), /in 7 out 9/);
    assert.deepEqual(filtered(), ['public'], '原生全量选模刷新保留另一 Provider 过滤');
    writeFileSync(join(input.root, 'selector-after-reopen.txt'), render());
    selector.dispose(); selector = undefined;
  }
  await wait(() => !!provider.account.snapshot().pricing.value, '后台价卡应完成');
  await session.prompt('/string-ai-balance');
  assert.deepEqual(filtered(), ['public'], '账户后台/命令刷新不能重新暴露其他 Provider 的 denied 模型');
  if (input.scenario === 'in-flight-catalogs') {
    const beforeCatalog = f.requests.filter((request) => request.url?.endsWith('/models')).length;
    const beforeOther = otherRefreshes;
    holdCatalogs = true;
    const pending = runtime.refresh({ allowNetwork: true, force: true });
    try {
      await wait(() => !!releaseCatalog && !!releaseOther, '两个 Provider 的目录都在途');
      await session.prompt('/string-ai-balance');
      await (session as any)._extensionRunner.emit({ type: 'agent_end', messages: [] });
      await session.prompt('/string-ai-balance');
      assert.equal(heldCatalog!.destroyed, false, '余额刷新不得取消 String 目录 HTTP 请求');
      assert.equal(otherAborted, false, '余额刷新不得取消其他 Provider 的目录');
      assert.equal(otherRefreshes, beforeOther + 1, '余额更新不得触发全量刷新或循环');
      assert.equal(f.requests.filter((request) => request.url?.endsWith('/models')).length, beforeCatalog + 1);
    } finally { holdCatalogs = false; releaseCatalog?.(); releaseOther?.(); }
    const result = await pending;
    assert.equal(result.aborted, false); assert.equal(result.errors.size, 0);
    assert.deepEqual(filtered(), ['public'], '原生在途刷新完成后过滤仍正确');
    await session.prompt('/string-ai-balance');
    assert.deepEqual(filtered(), ['public'], '目录完成后的价卡更新仍不得清除过滤');
  }
  assert.match(statuses.at(-1)!, /42.*0.75/);
  assert.equal(session.model, selected); assert.deepEqual(provider.getModels()[0].cost, profile.cost);
  assert.equal(settings.getDefaultProvider(), 'string-ai'); assert.equal(settings.getDefaultModel(), 'fixture-model');
  assert.deepEqual(blockedConnections, ['https://example.invalid']);
  await (session as any)._extensionRunner.emit({ type: 'session_shutdown' });
  assert.equal(statuses.at(-1), undefined);
  console.log(JSON.stringify({ success: true, scenario: input.scenario, node: process.version, pi: '1.4.0', manifest: true,
    filtered: filtered(), selectedAndDefaultsUnchanged: true, requests: f.requests.map((request) => request.url) }));
} finally { releaseOther?.(); selector?.dispose(); session?.dispose(); await f.close(); }
