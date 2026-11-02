import assert from 'node:assert/strict';
import test from 'node:test';
import { CatalogError } from '../src/catalog.js';
import { fixture, refreshContext } from './helpers/provider-fixture.js';
const observed_at = '2026-10-26T03:04:05Z';
const response = async (url: string | URL | Request) => Response.json(String(url).includes('/balance')
  ? { object: 'sub2api.key_balance', schema_version: 1, currency: 'USD', balance: 5, observed_at }
  : String(url).includes('/billing') ? { schema_version: 1, effective_rate_multiplier: 1.2, observed_at }
  : { object: 'sub2api.key_pricing', schema_version: 1, currency: 'USD', unit: 'per_million_tokens', observed_at, effective_rate_multiplier: 1.2,
    data: [{ id: 'fixture-model', available: true, billing_mode: 'tokens', estimated: true, input: 8, output: 16, cache_read: null, cache_write: null }] });

test('Provider装饰名称不改变精确ID/协议/端点/能力/参考cost，身份切换销毁标签', async () => {
  const f = await fixture();
  try {
    await f.setKey('fixture-a'); await f.models.refresh({ allowNetwork: true });
    const before = f.provider.getModels()[0];
    await f.provider.account.refresh(before ? [before.id] : [], response);
    const after = f.provider.getModels()[0];
    assert.match(after.name, /String 积分\/百万token in 8 out 16/);
    assert.doesNotMatch(after.name, /USD|\$|美元/);
    assert.deepEqual({ ...after, name: before.name }, before);
    await f.models.refresh({ allowNetwork: false });
    assert.match(f.models.getModels().find((m) => m.provider === 'string-ai')!.name, /String 积分/);
    await f.setKey('fixture-b'); await f.models.getAuth('string-ai');
    assert.equal(f.provider.account.snapshot().balance.value, undefined);
    await f.setKey('fixture-a'); await f.models.getAuth('string-ai');
    assert.deepEqual(f.provider.getModels(), []);
    await f.models.refresh({ allowNetwork: true });
    assert.ok(!f.provider.getModels()[0].name.includes('String 积分'));
    await f.provider.account.refresh(['fixture-model'], response);
    await f.provider.refreshModels!(refreshContext('fixture-a', { baseUrl: f.baseUrl.replace('/v1', '/other/v1'), allowNetwork: false }).context);
    assert.equal(f.provider.account.snapshot().balance.value, undefined);
    await f.models.logout('string-ai'); await f.models.getAuth('string-ai');
    assert.equal(f.provider.account.snapshot().balance.value, undefined);
  } finally { await f.close(); }
});

test('宿主有效端点同步只更新账户与目录身份，不使用旧目录向新端点询价', async () => {
  const f = await fixture();
  try {
    await f.setKey('fixture-a'); await f.models.refresh({ allowNetwork: true });
    await f.provider.account.refresh(['fixture-model'], response);
    const target = f.baseUrl.replace('/v1', '/effective/v1');
    f.provider.setAccountEndpoint(target);
    assert.equal(f.provider.account.snapshot().balance.value, undefined);
    assert.deepEqual(f.provider.getModels(), []);
    await f.provider.account.refresh([], response);
    await f.models.getAuth('string-ai');
    assert.equal(f.provider.account.snapshot().balance.value?.balance, 5, 'native re-resolution must not reset effective endpoint');
  } finally { await f.close(); }
});

for (const change of ['key', 'key-aba', 'endpoint', 'endpoint-aba'] as const) {
  test(`目录403及账户响应迟到时隔离身份切换：${change}`, async () => {
    const f = await fixture();
    let heldCatalog: import('node:http').ServerResponse | undefined;
    const releases: (() => Promise<void>)[] = [];
    try {
      await f.setKey('fixture-a'); await f.models.refresh({ allowNetwork: true });
      await f.provider.account.refresh(['fixture-model'], response);
      let started!: () => void;
      const catalogStarted = new Promise<void>((resolve) => { started = resolve; });
      let holdCatalog = true;
      f.state.handler = (_req, res) => {
        if (holdCatalog) { heldCatalog = res; started(); return; }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'fixture-model' }] }));
      };
      const catalog = f.provider.refreshModels!(refreshContext('fixture-a').context);
      // 立即观察两种终态，避免取消先于后续断言造成未处理拒绝。
      const catalogOutcome = catalog.then(
        () => ({ status: 'fulfilled' as const }),
        (reason: unknown) => ({ status: 'rejected' as const, reason }),
      );
      await catalogStarted;
      const signals: AbortSignal[] = [];
      const account = f.provider.account.refresh(['fixture-model'], (url, init) => new Promise<Response>((resolve) => {
        signals.push(init!.signal!); releases.push(async () => { resolve(await response(url)); });
      }));
      assert.equal(signals.length, 3);
      let key = 'fixture-a'; let endpoint = f.baseUrl;
      if (change.startsWith('key')) {
        key = 'fixture-b'; await f.setKey(key); await f.models.getAuth('string-ai');
        if (change === 'key-aba') { key = 'fixture-a'; await f.setKey(key); await f.models.getAuth('string-ai'); }
      } else {
        endpoint = f.baseUrl.replace('/v1', '/other/v1'); f.provider.setAccountEndpoint(endpoint);
        if (change === 'endpoint-aba') { endpoint = f.baseUrl; f.provider.setAccountEndpoint(endpoint); }
      }
      const outcome = await catalogOutcome;
      assert.equal(outcome.status, 'rejected', '身份变化必须取消在途目录，而非等待迟到403');
      if (outcome.status !== 'rejected') assert.fail('目录请求意外成功');
      assert.ok(outcome.reason instanceof CatalogError);
      assert.equal(outcome.reason.code, 'cancelled');
      assert.equal(outcome.reason.status, undefined);
      assert.ok(signals.every((signal) => signal.aborted), '身份变化必须取消全部旧账户请求');
      for (const slot of Object.values(f.provider.account.snapshot())) assert.equal(slot.value, undefined);
      assert.deepEqual(f.provider.getModels(), [], '切回旧身份也不得复活旧目录');
      holdCatalog = false;
      await f.provider.refreshModels!(refreshContext(key, { baseUrl: endpoint }).context);
      await f.provider.account.refresh(['fixture-model'], async (url) => {
        const value = await (await response(url)).json();
        if (new URL(String(url)).pathname.endsWith('/balance')) { value.balance = 17; }
        return Response.json(value);
      });
      const before = f.provider.account.snapshot();
      assert.equal(before.balance.value?.balance, 17); assert.ok(before.pricing.value);
      const models = f.provider.getModels();
      heldCatalog!.writeHead(403, { 'content-type': 'application/json' }); heldCatalog!.end('{}');
      await Promise.all(releases.map((release) => release())); await account;
      assert.deepEqual(f.provider.account.snapshot(), before, '旧身份目录403不得撤销新身份价卡或钱包');
      assert.deepEqual(f.provider.getModels(), models, '旧目录发布不得覆盖新授权');
    } finally { heldCatalog?.destroy(); await f.close(); }
  });
}

test('目录欠费失败不阻塞独立余额查询，价格只请求已确认目录', async () => {
  const f = await fixture();
  try {
    f.state.status = 402; await f.setKey('fixture-a');
    const result = await f.models.refresh({ allowNetwork: true }); assert.equal(result.errors.size, 1);
    const auth = await f.models.getAuth('string-ai'); assert.ok(auth?.auth.apiKey);
    const calls: string[] = [];
    await f.provider.account.refresh(f.provider.getModels().map((m) => m.id), async (url) => { calls.push(String(url)); return response(url); });
    assert.equal(f.provider.account.snapshot().balance.value?.balance, 5);
    assert.equal(calls.length, 2); assert.ok(calls.every((url) => !url.includes('/pricing')));
  } finally { await f.close(); }
});
