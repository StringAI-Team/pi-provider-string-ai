import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import { ModelRuntime } from '../../node_modules/@earendil-works/pi-coding-agent/dist/core/model-runtime.js';
import { ModelRegistry } from '../../node_modules/@earendil-works/pi-coding-agent/dist/core/model-registry.js';
import { InMemoryCredentialStore, InMemoryModelsStore } from '@earendil-works/pi-ai';
import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import { registerAccountUI } from '../../src/account-ui.js';
import { CatalogError } from '../../src/catalog.js';
import { fixture } from '../helpers/provider-fixture.js';
// @ts-ignore 隔离子进程在SDK导入前预加载护栏，仅允许本次回环端口。
import { allowFixturePort, blockedConnections } from './network-guard.mjs';

const { catalogStatus } = JSON.parse(readFileSync(process.argv[2], 'utf8'));
assert.ok(catalogStatus === 403 || catalogStatus === 401);
const f = await fixture(); allowFixturePort(new URL(f.baseUrl).port);
let held: ServerResponse | undefined;
let failAuth = false; let accountRequests = 0;
const notices: string[] = [];
const commands = new Map<string, { handler: (args: string, ctx: ExtensionContext) => Promise<void> }>();
try {
  assert.equal(process.version, 'v22.23.2');
  await assert.rejects(fetch('https://example.invalid/guard-negative'), /INTEGRATION_NETWORK_DENIED/);
  const runtime = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsStore: new InMemoryModelsStore(),
    modelsPath: null, allowModelNetwork: false });
  runtime.registerNativeProvider(f.provider);
  await runtime.setRuntimeApiKey('string-ai', 'fixture-auth-recovery-key');
  const registry = new ModelRegistry(runtime);
  const originalAuth = registry.getProviderAuth.bind(registry);
  registry.getProviderAuth = async (...args) => {
    if (failAuth) throw new Error('fixture-local-auth-error');
    return originalAuth(...args);
  };
  const pi = { on() {}, registerCommand: (name: string, command: any) => commands.set(name, command) } as unknown as ExtensionAPI;
  const ctx = { mode: 'rpc', hasUI: false, modelRegistry: registry,
    ui: { notify: (text: string) => notices.push(text) } } as unknown as ExtensionContext;
  const ui = registerAccountUI(pi, f.provider, { fetch: async () => { accountRequests++; throw new Error('unexpected-account-network'); } });
  await ui.refresh(ctx);
  f.state.handler = (req, res) => {
    assert.equal(req.method, 'GET'); assert.equal(req.url, '/v1/models'); held = res;
  };
  delete process.env.PI_OFFLINE;
  const pending = runtime.refresh({ providers: ['string-ai'], allowNetwork: true, force: true });
  for (let i = 0; i < 200 && !held; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(held, '目录HTTP请求必须先在途');
  process.env.PI_OFFLINE = ''; failAuth = true;
  await ui.refresh(ctx);
  for (const slot of Object.values(f.provider.account.snapshot())) assert.equal(slot.error, 'auth_resolution');
  held.writeHead(catalogStatus, { 'content-type': 'application/json' }); held.end('{}');
  const result = await pending;
  assert.equal(result.aborted, false);
  const catalogError = result.errors.get('string-ai');
  assert.ok(catalogError instanceof CatalogError);
  assert.equal(catalogError.code, catalogStatus === 403 ? 'permission' : 'auth');
  const before = f.provider.account.snapshot();
  if (catalogStatus === 403) assert.deepEqual(before, {
    balance: { stale: false, error: 'auth_resolution' }, billing: { stale: false, error: 'auth_resolution' },
    pricing: { stale: false, error: 'permission' },
  });
  else for (const slot of Object.values(before)) assert.deepEqual(slot, { stale: false }, '目录401既有语义为全局清空');
  failAuth = false; await commands.get('string-ai-balance')!.handler('', ctx);
  const after = f.provider.account.snapshot();
  console.log(JSON.stringify({ catalogStatus, node: process.version, nativeRuntime: true, nativeRegistry: true,
    before, after, notice: notices.at(-1), priceLabel: f.provider.account.priceLabel('fixture-model'),
    accountRequests, paths: f.requests.map((request) => request.url) }));
  if (catalogStatus === 403) assert.deepEqual(after, {
    balance: { stale: false }, billing: { stale: false }, pricing: { stale: false, error: 'permission' },
  }, '本地认证解析恢复必须保留较新的真实403价卡拒绝');
  else assert.deepEqual(after, before, '本地认证解析成功不能复活目录401清除的数据');
  if (catalogStatus === 403) {
    assert.match(f.provider.account.priceLabel('fixture-model'), /权限不足（403）/);
    assert.doesNotMatch(notices.at(-1)!, /认证解析失败|账户信息待查询，尚未验证接口/);
  } else {
    assert.equal(f.provider.account.priceLabel('fixture-model'), '');
    assert.equal(f.provider.getStatus().lastError?.code, 'auth');
  }
  assert.equal(accountRequests, 0);
  assert.deepEqual(f.requests.map((request) => request.url), ['/v1/models']);
  assert.deepEqual(f.provider.getModels(), []);
  assert.ok(runtime.getAvailableSnapshot().every((model) => model.provider !== 'string-ai'));
  assert.deepEqual(blockedConnections, ['https://example.invalid']);
  console.log(JSON.stringify({ success: true, catalogStatus, node: process.version }));
} finally { held?.destroy(); await f.close(); }
