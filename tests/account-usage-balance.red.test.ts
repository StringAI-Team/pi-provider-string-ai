import assert from 'node:assert/strict';
import test from 'node:test';

const observed_at = '2026-10-28T02:24:24Z';
const balance = {
  object: 'sub2api.key_balance',
  schema_version: 1,
  currency: 'USD',
  balance: 81.26692085,
  observed_at,
};

test('界面时间按上海时区显示到秒，不带 Z 或小数秒', async () => {
  const { AccountState } = await import('../src/account-state.js');
  const state = new AccountState(1000);
  state.identify('fixture-key', 'https://example.invalid/v1');
  await state.refresh(['known'], async (url) => {
    const path = String(url);
    if (path.includes('/balance')) return Response.json({ object: 'sub2api.key_balance', schema_version: 1, currency: 'USD', balance: 81.26692085, observed_at: '2026-10-28T02:24:24.505088355Z' });
    if (path.includes('/billing')) return Response.json({ schema_version: 1, effective_rate_multiplier: 1, observed_at: '2026-10-26T16:00:00Z' });
    return Response.json({ object: 'sub2api.key_pricing', schema_version: 1, currency: 'USD', unit: 'per_million_tokens', observed_at: '2026-10-28T02:24:24.505088355Z', effective_rate_multiplier: 1,
      data: [{ id: 'known', available: true, billing_mode: 'token', estimated: true, input: 2, output: 10, cache_read: 0.2, cache_write: 2.5 }] });
  });
  assert.match(state.statusLabel(), /更新 2026-10-27 00:00:00/);
  assert.match(state.priceLabel('known'), /@2026-10-28 10:24:24(?!Z)/);
  assert.doesNotMatch(`${state.statusLabel()} ${state.priceLabel('known')}`, /Z/);
  assert.equal(state.snapshot().balance.value?.observedAt, '2026-10-28T02:24:24.505088355Z');
});

test('钱包余额读取已部署的 /v1/sub2api/balance', async () => {
  const { fetchBalance } = await import('../src/account-api.js');
  const paths: string[] = [];
  const result = await fetchBalance({
    baseUrl: 'https://example.invalid/v1',
    apiKey: 'fixture-key',
    signal: new AbortController().signal,
    timeoutMs: 30,
    fetch: async (url) => {
      paths.push(new URL(String(url)).pathname);
      return Response.json(balance);
    },
  });
  assert.deepEqual(paths, ['/v1/sub2api/balance']);
  assert.equal(result.balance, balance.balance);
  assert.equal(result.currency, 'USD');
  assert.equal(result.observedAt, observed_at);
});
