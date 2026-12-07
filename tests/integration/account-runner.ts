import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { fixture, config } from '../helpers/provider-fixture.js';
import type { AgentSession, ExtensionUIContext } from '@earendil-works/pi-coding-agent';
// @ts-ignore 在 SDK 之前预加载 JS 网络护栏。
import { allowFixturePort, blockedConnections } from './network-guard.mjs';
const input = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const f = await fixture(); allowFixturePort(new URL(f.baseUrl).port);
const observed_at = '2026-10-26T03:04:05Z';
let session: AgentSession | undefined; let selector: any;
const statuses: (string | undefined)[] = []; const notices: string[] = [];
const wait = async (condition: () => boolean) => { for (let i = 0; i < 200 && !condition(); i++) await new Promise((r) => setTimeout(r, 10)); assert.ok(condition(), 'bounded host wait'); };
try {
  assert.equal(process.version, 'v22.23.2');
  assert.equal(JSON.parse(readFileSync(join(input.repository, 'node_modules/@earendil-works/pi-coding-agent/package.json'), 'utf8')).version, '1.4.0');
  const base = f.baseUrl.replace('/v1', '/proxy/v1');
  let catalogStatus = 200; let groupRequired = false; let holdCatalog = false; let releaseCatalog: (() => void) | undefined; let heldResponse: import('node:http').ServerResponse | undefined;
  f.state.handler = (req, res) => {
    const path = new URL(req.url!, base).pathname;
    let body: unknown;
    if (path.endsWith('/models') && holdCatalog) {
      heldResponse = res;
      releaseCatalog = () => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ data: [{ id: 'fixture-model' }] })); }; return;
    }
    if (path.endsWith('/models')) { res.statusCode = catalogStatus; body = { data: groupRequired ? [] : [{ id: 'fixture-model' }] }; }
    else if (path.endsWith('/balance')) body = { object: 'sub2api.key_balance', schema_version: 1, currency: 'USD', balance: -7.5, observed_at };
    else if (groupRequired && (path.endsWith('/billing') || path.endsWith('/pricing'))) { res.statusCode = 403; body = { error: { code: 'GROUP_REQUIRED' } }; }
    else if (path.endsWith('/billing')) body = { schema_version: 1, effective_rate_multiplier: 0.75, observed_at };
    else if (path.endsWith('/pricing')) {
      assert.deepEqual(new URL(req.url!, base).searchParams.getAll('model'), ['fixture-model']);
      body = { object: 'sub2api.key_pricing', schema_version: 1, currency: 'USD', unit: 'per_million_tokens', observed_at, effective_rate_multiplier: 0.75, conditions: ['standard_tier', 'short_context', 'default_reasoning'],
        data: [{ id: 'fixture-model', available: true, billing_mode: 'token', estimated: true, input: 7, output: 9, cache_read: null, cache_write: 1, price_multiplier: 1.5 }] };
    } else { res.statusCode = 404; body = {}; }
    res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(body));
  };
  writeFileSync(join(input.agentDir, 'string-ai.json'), JSON.stringify(config(base)));
  const sdk = await import('@earendil-works/pi-coding-agent');
  // runtime 在构建时捕获网络策略；只允许显式在线阶段访问受护栏保护的回环目录。
  delete process.env.PI_OFFLINE;
  const runtime = await sdk.ModelRuntime.create({ authPath: join(input.agentDir, 'auth.json'),
    modelsPath: join(input.agentDir, 'models.json'), catalogBaseUrl: base, allowModelNetwork: false });
  process.env.PI_OFFLINE = '1';
  const settings = sdk.SettingsManager.inMemory({ enableInstallTelemetry: false, enableAnalytics: false, cacheWarming: 'off', retry: { enabled: false } });
  const services = await sdk.createAgentSessionServices({ cwd: input.cwd, agentDir: input.agentDir, settingsManager: settings, modelRuntime: runtime,
    resourceLoaderOptions: { additionalExtensionPaths: [input.packageRoot], noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true } });
  assert.deepEqual(services.diagnostics, []); assert.deepEqual(services.resourceLoader.getExtensions().errors, []);
  assert.equal(services.modelRuntime, runtime);
  const created = await sdk.createAgentSession({ cwd: input.cwd, agentDir: input.agentDir, modelRuntime: runtime, resourceLoader: services.resourceLoader,
    settingsManager: settings, tools: [], sessionManager: sdk.SessionManager.inMemory(input.cwd) });
  session = created.session;
  const ui = { notify: (text: string) => notices.push(text), setStatus: (_key: string, text?: string) => statuses.push(text) } as unknown as ExtensionUIContext;
  await session.bindExtensions({ mode: 'tui', uiContext: ui });
  const nativeProvider = runtime.getRegisteredNativeProvider('string-ai') as import('../../src/provider.js').StringAiProvider;
  assert.ok(nativeProvider, '真实 session_start 后必须注册原生 Provider');
  assert.equal(f.requests.length, 0, 'load/unauthed/offline cannot request');
  await runtime.login('string-ai', 'api_key', { prompt: async () => 'fixture-account-key', notify() {} });
  // 本阶段显式联网到已授权回环；PI_OFFLINE 存在时插件现在严格禁止目录GET。
  delete process.env.PI_OFFLINE;
  await runtime.refresh({ providers: ['string-ai'], allowNetwork: true, force: true });
  const before = runtime.getAvailableSnapshot().find((m) => m.provider === 'string-ai')!;
  assert.ok(before);
  await session.setModel(before); // 模拟用户明确选择，插件不得自动选模。
  const selectedBefore = session.model;
  delete process.env.PI_OFFLINE;
  const walletRequest = (url?: string) => url !== undefined && new URL(url, base).pathname === '/proxy/v1/sub2api/balance';
  const beforeStart = f.requests.filter((r) => walletRequest(r.url)).length;
  await (session as any)._extensionRunner.emit({ type: 'session_start' });
  await wait(() => f.requests.filter((r) => walletRequest(r.url)).length > beforeStart);
  await wait(() => nativeProvider.account.snapshot().pricing.value?.data.length === 1);
  const commands = services.resourceLoader.getExtensions().extensions.flatMap((e: any) => [...e.commands.keys()]);
  assert.ok(commands.includes('string-ai-balance'), 'manifest must register manual balance command');
  await session.prompt('/string-ai-balance');
  await wait(() => nativeProvider.account.snapshot().pricing.value?.data.length === 1);
  const onlineRefresh = await runtime.refresh({ providers: ['string-ai'], allowNetwork: true, force: true });
  assert.equal(onlineRefresh.aborted, false, 'account snapshot update must not cancel catalog refresh');
  assert.equal(onlineRefresh.errors.size, 0);
  const quoted = runtime.getAvailableSnapshot().find((m) => m.provider === 'string-ai')!;
  assert.deepEqual({ ...quoted, name: before.name }, before);
  assert.match(statuses.at(-1)!, /账本余额 -7\.5 积分.*0.75.*2026-10-26/);
  assert.doesNotMatch(statuses.at(-1)!, /USD|\$|美元|未换算/);
  assert.equal(session.model, selectedBefore);
  assert.equal(settings.getDefaultModel(), undefined);
  await session.prompt('/string-ai-balance');
  await new Promise((r) => setTimeout(r, 50));
  nativeProvider.account.clear();
  assert.ok(nativeProvider.getModels().every((m: { name: string }) => !m.name.includes('String 积分')));
  // 内存数据立即清空，宿主快照由下一次原生 /model 全量刷新更新。
  await session.prompt('/string-ai-balance');
  holdCatalog = true;
  const concurrentCatalog = runtime.refresh({ providers: ['string-ai'], allowNetwork: true, force: true });
  await wait(() => releaseCatalog !== undefined);
  await session.prompt('/string-ai-balance');
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(heldResponse!.destroyed, false, 'account refresh must not cancel held catalog transport');
  holdCatalog = false; releaseCatalog!();
  const concurrentResult = await concurrentCatalog;
  assert.equal(concurrentResult.aborted, false, 'display-only snapshot refresh cannot cancel an in-flight catalog');
  assert.equal(concurrentResult.errors.size, 0);
  // 使用真实原生选择器、ModelRuntime 刷新与渲染；仅终端重绘使用替身。
  process.env.PI_OFFLINE = '1';
  const selectorEntry = pathToFileURL(join(input.repository, 'node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/components/model-selector.js')).href;
  const { initTheme } = await import(pathToFileURL(join(input.repository, 'node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js')).href);
  initTheme('dark', false);
  const { ModelSelectorComponent } = await import(selectorEntry);
  selector = new ModelSelectorComponent({ requestRender() {} }, quoted, runtime, [], () => assert.fail('no selection'), () => {}, 'fixture-model');
  await wait(() => selector.refreshStatusMessage !== 'Refreshing model catalogs…');
  const { visibleWidth } = await import(pathToFileURL(join(input.repository, 'node_modules/@earendil-works/pi-tui/dist/index.js')).href);
  const selectorWidths = [80, 120, 240];
  for (const width of selectorWidths) {
    const lines = selector.render(width).map((line: string) => stripVTControlCharacters(line));
    const rendered = lines.join('\n');
    const content = rendered.replace(/\s/g, '');
    for (const text of ['fixture-model', 'String积分', 'Key0.75×', '模型1.5×', '积分/百万token', 'in7', 'out9',
      ]) assert.ok(content.includes(text.replace(/\s/g, '')), `${width}列缺少可读字段：${text}\n${rendered}`);
    assert.doesNotMatch(rendered, /cache R\/W|standard|短上下文|默认reasoning|2026-10-26|Pi参考|插件参考/);
    assert.doesNotMatch(content, /USD|\$|美元/, `${width}列不得把原始积分写成美元`);
    assert.ok(lines.every((line: string) => visibleWidth(line) <= width), `${width}列不得横向溢出`);
    writeFileSync(join(input.root, `model-selector-${width}.txt`), rendered);
  }
  selector.dispose(); selector = undefined;
  delete process.env.PI_OFFLINE;
  const count = () => f.requests.filter((r) => walletRequest(r.url)).length;
  const first = count();
  await (session as any)._extensionRunner.emit({ type: 'agent_end', messages: [] });
  await wait(() => count() > first);
  await wait(() => statuses.at(-1)?.includes('-7.5') === true);
  catalogStatus = 402;
  await session.prompt('/string-ai-refresh');
  assert.ok(count() > first + 1, 'manual refresh queries balance despite catalog 402');
  assert.ok(notices.some((text) => text.includes('失败')));
  const originalRefresh = runtime.refresh.bind(runtime);
  runtime.refresh = async (options) => { if (options?.allowNetwork) throw new Error('fixture-sensitive-host-error'); return originalRefresh(options); };
  const beforeThrownRefresh = count();
  await session.prompt('/string-ai-refresh');
  assert.ok(count() > beforeThrownRefresh, 'throwing catalog path cannot block balance');
  assert.ok(!notices.join('').includes('fixture-sensitive-host-error'));
  runtime.refresh = originalRefresh;
  catalogStatus = 200;
  // 无分组是接口权限差异，不是整个 Key 失效；真实宿主必须仍展示允许的钱包。
  groupRequired = true;
  const beforeGroupDenied = f.requests.length;
  await session.prompt('/string-ai-refresh');
  await wait(() => nativeProvider.account.snapshot().billing.error === 'permission');
  assert.equal(nativeProvider.account.snapshot().balance.value?.balance, -7.5);
  assert.equal(nativeProvider.account.snapshot().billing.value, undefined);
  assert.deepEqual(nativeProvider.account.snapshot().pricing.value?.data, []);
  assert.match(statuses.at(-1)!, /账本余额 -7\.5 积分.*Key 权限不足（403）/);
  assert.ok(!statuses.at(-1)!.includes('0.75'));
  assert.ok(runtime.getAvailableSnapshot().every((m) => m.provider !== 'string-ai'));
  assert.ok(!f.requests.slice(beforeGroupDenied).some((r) => r.url?.includes('/pricing')), '空目录不请求价卡');
  groupRequired = false;
  await session.prompt('/string-ai-refresh');
  await wait(() => nativeProvider.account.snapshot().pricing.value?.data.length === 1);
  const modelsPath = join(input.agentDir, 'models.json');
  const effective = f.baseUrl.replace('/v1', '/effective/v1');
  writeFileSync(modelsPath, JSON.stringify({ providers: { 'string-ai': { baseUrl: effective } } }));
  await runtime.refresh({ providers: ['string-ai'], allowNetwork: false });
  assert.ok(!statuses.at(-1)?.includes('-7.5'), 'endpoint change clears account before new network');
  const requestStart = f.requests.length;
  await session.prompt('/string-ai-balance');
  assert.deepEqual(f.requests.slice(requestStart).map((r) => r.url).sort(), ['/effective/v1/sub2api/balance', '/effective/v1/sub2api/billing']);
  assert.equal(f.requests.slice(requestStart).length, 2, 'no confirmed catalog at new endpoint, no pricing query');
  await runtime.login('string-ai', 'api_key', { prompt: async () => 'fixture-key-b', notify() {} });
  assert.ok(!statuses.at(-1)?.includes('-7.5'));
  await runtime.login('string-ai', 'api_key', { prompt: async () => 'fixture-account-key', notify() {} });
  assert.ok(!statuses.at(-1)?.includes('-7.5'), 'ABA must not resurrect old balance');
  await runtime.logout('string-ai');
  assert.ok(!statuses.at(-1)?.includes('-7.5'), 'logout clears displayed identity');
  assert.ok(runtime.getAvailableSnapshot().every((m) => m.provider !== 'string-ai'));
  await (session as any)._extensionRunner.emit({ type: 'session_shutdown' });
  assert.equal(statuses.at(-1), undefined);
  assert.equal(session.model, selectedBefore); assert.equal(settings.getDefaultProvider(), undefined);
  assert.deepEqual(blockedConnections, []);
  assert.ok(f.requests.every((r) => r.url?.startsWith('/proxy/v1/') || r.url?.startsWith('/effective/v1/')));
  console.log(JSON.stringify({ success: true, fixture: 'local mock contract, not live billing', manifest: true, selectorRendered: true, selectorWidths,
    requests: f.requests.map((r) => r.url), unchangedSelectionAndCost: true, node: process.version, pi: '1.4.0' }));
} finally { selector?.dispose(); session?.dispose(); await f.close(); }
