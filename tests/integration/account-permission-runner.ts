import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ModelRuntime } from '../../node_modules/@earendil-works/pi-coding-agent/dist/core/model-runtime.js';
import { ModelRegistry } from '../../node_modules/@earendil-works/pi-coding-agent/dist/core/model-registry.js';
import { InMemoryCredentialStore, InMemoryModelsStore } from '@earendil-works/pi-ai';
import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import type { ServerResponse } from 'node:http';
import { registerAccountUI } from '../../src/account-ui.js';
import { CatalogError } from '../../src/catalog.js';
import { fixture } from '../helpers/provider-fixture.js';
// @ts-ignore 隔离子进程预加载网络护栏，只有本次分配的回环端口可访问。
import { allowFixturePort, blockedConnections } from './network-guard.mjs';

const input = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const f = await fixture();
allowFixturePort(new URL(f.baseUrl).port);
const observed_at = '2026-10-26T03:04:05Z';
const events = new Map<string, Function>();
const commands = new Map<string, { handler: (args: string, ctx: ExtensionContext) => Promise<void> }>();
const statuses: (string | undefined)[] = [];
let heldCatalog: ServerResponse | undefined;
let holdCatalog = false;
let holdAccount = false;
let holdPricing = false;
let balance = 42;
let multiplier = 1;
const noGroup = input.scenario.startsWith('no-group-');
const authFailure = input.scenario.startsWith('auth-');
const heldAccount = new Map<string, { response: ServerResponse; send: () => void }>();
const wait = async (condition: () => boolean) => {
  for (let i = 0; i < 200 && !condition(); i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(condition(), '等待真实回环请求到达');
};
const send = (res: ServerResponse, body: unknown, status = 200) => {
  res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body));
};
f.state.handler = (req, res) => {
  const path = new URL(req.url!, f.baseUrl).pathname;
  if (path === '/v1/models' && holdCatalog) { heldCatalog = res; return; }
  let body: unknown;
  const denied = noGroup && (path.endsWith('/billing') || path.endsWith('/pricing'));
  if (path === '/v1/models') body = { data: [{ id: 'fixture-model' }] };
  else if (path === '/v1/sub2api/balance') body = { object: 'sub2api.key_balance', schema_version: 1, currency: 'USD', balance, observed_at };
  else if (path === '/v1/sub2api/billing') body = { schema_version: 1, effective_rate_multiplier: multiplier, observed_at };
  else if (path === '/v1/sub2api/pricing') body = { object: 'sub2api.key_pricing', schema_version: 1, currency: 'USD', unit: 'per_million_tokens', observed_at,
    effective_rate_multiplier: multiplier, data: [{ id: 'fixture-model', available: true, billing_mode: 'token', estimated: true, input: 7, output: 9, cache_read: null, cache_write: null }] };
  else assert.fail(`未预期的路径：${path}`);
  const release = () => send(res, denied ? { error: { code: 'GROUP_REQUIRED' } } : body, denied ? 403 : 200);
  if ((holdAccount && ['/v1/sub2api/balance', '/v1/sub2api/billing', '/v1/sub2api/pricing'].includes(path)) || (holdPricing && path.endsWith('/pricing'))) {
    heldAccount.set(path.split('/').at(-1)!, { response: res, send: release }); return;
  }
  release();
};
let ctx: ExtensionContext | undefined;
try {
  assert.equal(process.version, 'v22.23.2');
  await assert.rejects(fetch('https://example.invalid/guard-negative'), /INTEGRATION_NETWORK_DENIED/);
  const runtime = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsStore: new InMemoryModelsStore(), modelsPath: null, allowModelNetwork: false });
  runtime.registerNativeProvider(f.provider);
  await runtime.setRuntimeApiKey('string-ai', 'fixture-account-permission-key');
  // 本阶段显式联网到已授权回环；PI_OFFLINE 存在时插件现在严格禁止目录GET。
  delete process.env.PI_OFFLINE;
  await runtime.refresh({ providers: ['string-ai'], allowNetwork: true });
  const pi = { on: (name: string, handler: Function) => events.set(name, handler),
    registerCommand: (name: string, command: any) => commands.set(name, command) } as unknown as ExtensionAPI;
  ctx = { mode: 'tui', hasUI: true, modelRegistry: new ModelRegistry(runtime),
    ui: { setStatus: (_key: string, text?: string) => statuses.push(text), notify() {} } } as unknown as ExtensionContext;
  const ui = registerAccountUI(pi, f.provider, { setInterval: () => 1, clearInterval() {} });
  delete process.env.PI_OFFLINE;
  await events.get('session_start')!({}, ctx); await ui.refresh(ctx, true);
  assert.equal(f.provider.account.snapshot().balance.value?.balance, 42);
  if (noGroup) assert.equal(f.provider.account.snapshot().pricing.error, 'permission');
  else assert.ok(f.provider.account.snapshot().pricing.value);
  holdCatalog = true;
  const pending = runtime.refresh({ providers: ['string-ai'], allowNetwork: true, force: true });
  await wait(() => !!heldCatalog);
  holdAccount = input.scenario.endsWith('catalog-first');
  holdPricing = input.scenario === 'pricing-last';
  if (holdAccount || holdPricing) { balance = 84; multiplier = 0.5; }
  const accountPending = commands.get('string-ai-balance')!.handler('', ctx);
  if (holdAccount) await wait(() => heldAccount.size === 3);
  else if (holdPricing) await wait(() => heldAccount.has('pricing') && f.provider.account.snapshot().balance.value?.balance === 84
    && f.provider.account.snapshot().billing.value?.multiplier === 0.5);
  else await accountPending;
  const before = f.provider.account.snapshot();
  if (input.scenario === 'wallet-first') assert.equal(before.balance.value?.balance, 42);
  send(heldCatalog!, { error: { code: authFailure ? 'UNAUTHORIZED' : 'GROUP_REQUIRED' } }, authFailure ? 401 : 403);
  const result = await pending;
  assert.equal(result.aborted, false);
  const catalogError = result.errors.get('string-ai');
  assert.ok(catalogError instanceof CatalogError);
  assert.equal(catalogError.code, authFailure ? 'auth' : 'permission');
  if (authFailure) {
    await accountPending;
    for (const slot of Object.values(f.provider.account.snapshot())) assert.equal(slot.value, undefined, '目录401全局清除已完成账户数据');
    if (holdAccount) await wait(() => [...heldAccount.values()].every(({ response }) => response.destroyed));
    for (const { send: release } of heldAccount.values()) release();
    await new Promise<void>((resolve) => setImmediate(resolve));
    for (const slot of Object.values(f.provider.account.snapshot())) assert.equal(slot.value, undefined, '401后迟到成功不得复活');
    assert.ok(!statuses.at(-1)?.includes('账本余额 42') && !statuses.at(-1)?.includes('账本余额 84'));
  } else {
    assert.equal(f.provider.account.snapshot().pricing.value, undefined, '目录403立即撤销旧价卡');
    assert.deepEqual(f.provider.account.snapshot().balance, before.balance, '目录403不清空独立钱包快照');
    assert.deepEqual(f.provider.account.snapshot().billing, before.billing, '目录403不撤销独立合法billing');
    for (const { response, send: release } of heldAccount.values()) {
      assert.equal(response.destroyed, false, '目录403不得取消尚在途的账户请求'); release();
    }
    await accountPending;
    const after = f.provider.account.snapshot();
    if (input.scenario === 'wallet-first') {
      assert.equal(after.balance.value?.balance, 42, '目录独立403不得清空已成功钱包');
      assert.deepEqual(after.balance, before.balance);
      assert.deepEqual(after.billing, before.billing, '目录403不撤销独立合法billing');
    } else if (noGroup) {
      assert.equal(after.balance.value?.balance, holdAccount ? 84 : 42);
      assert.deepEqual(after.billing, { stale: false, error: 'permission' });
    } else {
      assert.equal(after.balance.value?.balance, 84, '403先到仍接收独立钱包成功响应');
      assert.equal(after.billing.value?.multiplier, 0.5, '403先到仍接收独立billing成功响应');
    }
    assert.equal(after.pricing.value, undefined, '目录403必须撤销相关价卡，迟到成功不得复活');
    if (noGroup) assert.match(statuses.at(-1)!, /账本余额 (42|84) 积分.*Key 权限不足（403）/);
    else assert.match(statuses.at(-1)!, input.scenario === 'wallet-first' ? /账本余额 42 积分.*Key 1×/ : /账本余额 84 积分.*Key 0\.5×/);
  }
  assert.deepEqual(f.provider.getModels(), []);
  assert.ok(runtime.getAvailableSnapshot().every((model) => model.provider !== 'string-ai'));
  assert.deepEqual(blockedConnections, ['https://example.invalid']);
  console.log(JSON.stringify({ success: true, scenario: input.scenario, node: process.version, nativeRuntime: true, nativeRegistry: true,
    before, after: f.provider.account.snapshot(), status: statuses.at(-1), requests: f.requests.map((request) => request.url) }));
} finally { if (ctx) await events.get('session_shutdown')?.({}, ctx); heldCatalog?.destroy(); for (const { response } of heldAccount.values()) response.destroy(); await f.close(); }
