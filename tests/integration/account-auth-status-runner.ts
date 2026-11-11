import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentSession, ExtensionUIContext } from '@earendil-works/pi-coding-agent';
import { config, fixture } from '../helpers/provider-fixture.js';
import type { StringAiProvider } from '../../src/provider.js';
// @ts-ignore 护栏在SDK导入前预加载，仅允许本次回环服务。
import { allowFixturePort, blockedConnections } from './network-guard.mjs';

const input = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const f = await fixture(); allowFixturePort(new URL(f.baseUrl).port);
const statuses: (string | undefined)[] = []; const notices: string[] = [];
let session: AgentSession | undefined;
let metadataStatus = 404;
const wait = async (predicate: () => boolean) => {
  for (let i = 0; i < 200 && !predicate(); i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(predicate(), '预期账户状态应在有界时间内出现');
};
try {
  assert.equal(process.version, 'v22.23.2');
  assert.equal(JSON.parse(readFileSync(join(input.repository, 'node_modules/@earendil-works/pi-coding-agent/package.json'), 'utf8')).version, '1.4.0');
  await assert.rejects(fetch('https://example.invalid/guard-negative'), /INTEGRATION_NETWORK_DENIED/);
  f.state.handler = (req, res) => {
    const path = new URL(req.url!, f.baseUrl).pathname;
    assert.equal(req.method, 'GET', '账户验收不得发送推理请求');
    if (path === '/v1/models') {
      res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ data: [{ id: 'fixture-model' }] })); return;
    }
    assert.ok(['/v1/sub2api/balance', '/v1/sub2api/billing', '/v1/sub2api/pricing'].includes(path), `非预期metadata路径：${path}`);
    if (metadataStatus !== 200) { res.statusCode = metadataStatus; res.end('{}'); return; }
    const observed_at = '2026-10-27T00:00:00Z';
    const body = path === '/v1/sub2api/balance'
      ? { object: 'sub2api.key_balance', schema_version: 1, currency: 'USD', balance: 42, observed_at }
      : path === '/v1/sub2api/billing' ? { schema_version: 1, effective_rate_multiplier: 0.75, observed_at }
        : { object: 'sub2api.key_pricing', schema_version: 1, currency: 'USD', unit: 'per_million_tokens', observed_at,
          effective_rate_multiplier: 0.75, conditions: ['standard_tier'], data: [] };
    res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(body));
  };
  writeFileSync(join(input.agentDir, 'string-ai.json'), JSON.stringify(config(f.baseUrl)));
  const sdk = await import('@earendil-works/pi-coding-agent');
  const { InMemoryCredentialStore, InMemoryModelsStore } = await import('@earendil-works/pi-ai');
  const runtime = await sdk.ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsStore: new InMemoryModelsStore(),
    modelsPath: null, catalogBaseUrl: f.baseUrl, allowModelNetwork: false });
  const settings = sdk.SettingsManager.inMemory({ enableInstallTelemetry: false, enableAnalytics: false, cacheWarming: 'off', retry: { enabled: false } });
  const services = await sdk.createAgentSessionServices({ cwd: input.cwd, agentDir: input.agentDir, settingsManager: settings, modelRuntime: runtime,
    resourceLoaderOptions: { additionalExtensionPaths: [input.packageRoot], noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true } });
  assert.deepEqual(services.resourceLoader.getExtensions().errors, []);
  const created = await sdk.createAgentSession({ cwd: input.cwd, agentDir: input.agentDir, modelRuntime: runtime,
    resourceLoader: services.resourceLoader, settingsManager: settings, tools: [], sessionManager: sdk.SessionManager.inMemory(input.cwd) });
  session = created.session;
  const ui = { notify: (text: string) => notices.push(text), setStatus: (_key: string, text?: string) => statuses.push(text) } as unknown as ExtensionUIContext;
  await session.bindExtensions({ mode: 'tui', uiContext: ui });
  delete process.env.PI_OFFLINE;
  await (session as any)._extensionRunner.emit({ type: 'session_start' });
  await session.prompt('/string-ai-balance');
  assert.match(statuses.at(-1)!, /未配置 API Key.*\/login string-ai/);
  assert.equal(f.requests.length, 0, '无Key时不查询账户或探测接口');
  assert.doesNotMatch(statuses.filter(Boolean).join(''), /后端未支持|接口未找到/);
  await runtime.login('string-ai', 'api_key', { prompt: async () => 'fixture-account-key', notify() {} });
  await session.prompt('/string-ai-balance');
  await wait(() => /接口未找到（404）/.test(statuses.at(-1) ?? ''));
  assert.equal(runtime.getProviderAuthStatus('string-ai').configured, true);
  assert.doesNotMatch(statuses.at(-1)!, /后端未支持|USD 0|账本余额 0/);
  const afterLogin = f.requests.length; assert.ok(afterLogin > 0);
  await runtime.logout('string-ai');
  await session.prompt('/string-ai-balance');
  assert.match(statuses.at(-1)!, /未配置 API Key/);
  assert.equal(f.requests.length, afterLogin);
  assert.doesNotMatch(notices.at(-1)!, /404|后端未支持/);
  process.env.PI_OFFLINE = '';
  await runtime.login('string-ai', 'api_key', { prompt: async () => 'fixture-other-key', notify() {} });
  await session.prompt('/string-ai-balance');
  assert.match(statuses.at(-1)!, /离线.*未联网/);
  assert.equal(f.requests.length, afterLogin);
  assert.doesNotMatch(statuses.at(-1)!, /404|后端未支持/);
  delete process.env.PI_OFFLINE; metadataStatus = 200;
  await session.prompt('/string-ai-balance');
  assert.match(statuses.at(-1)!, /账本余额 42 积分.*0.75/);
  assert.doesNotMatch(statuses.at(-1)!, /USD|\$|美元|CNY|人民币|未换算/);
  const endpointCounts = Object.fromEntries(Object.entries({ balance: '/v1/sub2api/balance', billing: '/v1/sub2api/billing', pricing: '/v1/sub2api/pricing' }).map(([name, path]) =>
    [name, f.requests.filter((request) => new URL(request.url!, f.baseUrl).pathname === path).length]));
  assert.deepEqual(endpointCounts, { balance: 2, billing: 2, pricing: 0 }, '本用例未取得模型目录，仅查询钱包和倍率');
  assert.deepEqual(blockedConnections, ['https://example.invalid']);
  await (session as any)._extensionRunner.emit({ type: 'session_shutdown' });
  assert.equal(statuses.at(-1), undefined);
  const provider = runtime.getRegisteredNativeProvider('string-ai') as StringAiProvider;
  f.models.setProvider(provider);
  await f.setKey('fixture-other-key');
  metadataStatus = 401;
  for (let round = 0; round < 3; round++) {
    const refreshed = await runtime.refresh({ providers: ['string-ai'], allowNetwork: true, force: true });
    assert.equal(refreshed.errors.size, 0);
    const model = provider.getModels()[0];
    assert.ok(model, 'explicit catalog recovery must work through the manifest-loaded provider');
    await provider.account.refresh([model.id]);
    assert.deepEqual(provider.getModels(), [], `round ${round}: manifest account 401 must revoke again`);
    assert.equal(provider.getModelDiagnostics(), undefined);
    assert.equal(provider.getStatus().lastError?.code, 'auth');
    let sends = 0;
    const fetch = async () => { sends++; return new Response('{}', { status: 400 }); };
    for (const method of ['complete', 'completeSimple'] as const) {
      const result = await f.models[method](model, { messages: [] }, { fetch });
      assert.equal(result.stopReason, 'error');
    }
    assert.equal(sends, 0);
  }
  assert.ok(f.requests.every((request) => request.method === 'GET'));
  assert.deepEqual(blockedConnections, ['https://example.invalid']);
  console.log(JSON.stringify({ success: true, pi: '1.4.0', preloginRequests: 0, nativeLoginAndLogout: true,
    metadata404Classified: true, offlineIdentityIsolated: true, recovery200: true, repeated401Rounds: 3, requestCount: f.requests.length,
    endpointCounts, statuses, notices }));
} finally { session?.dispose(); await f.close(); }
