import assert from 'node:assert/strict';
import test from 'node:test';
import { AccountState } from '../src/account-state.js';

test('compact model label shows only credit prices and multipliers without floating point tails', async () => {
  const state = new AccountState(1000); state.identify('fixture', 'https://example.invalid/v1');
  assert.equal(state.priceLabel('model', true), '');
  await state.refresh(['model'], async url => {
    const path = String(url);
    if (path.endsWith('/balance')) return Response.json({ object: 'sub2api.key_balance', schema_version: 1, currency: 'USD', balance: 1, observed_at: '2026-11-18T00:00:00Z' });
    if (path.endsWith('/billing')) return Response.json({ schema_version: 1, effective_rate_multiplier: 1, observed_at: '2026-11-18T00:00:00Z' });
    return Response.json({ object: 'sub2api.key_pricing', schema_version: 1, currency: 'USD', unit: 'per_million_tokens',
      observed_at: '2026-11-18T00:00:00Z', effective_rate_multiplier: 1, conditions: ['standard_tier', 'short_context', 'default_reasoning'],
      data: [{ id: 'model', available: true, billing_mode: 'token', estimated: true, input: 0.39999999999999997, output: 2,
        cache_read: 0.04, cache_write: 0.5, price_multiplier: 0.2 }] });
  });
  assert.equal(state.priceLabel('model', true), ' [String 积分/百万token in 0.4 out 2 · Key 1× 模型 0.2×]');
  assert.equal(state.snapshot().pricing.value?.data[0].input, 0.39999999999999997, 'display must not change billing data');
  assert.match(state.priceLabel('model'), /standard.*短上下文.*默认reasoning.*@2026/);
  await state.refresh(['model'], async () => new Response('{}', { status: 503 }));
  assert.equal(state.priceLabel('model', true), ' [String 积分待更新 · Key ?× 模型 ?×]');
  assert.doesNotMatch(state.priceLabel('model', true), /in 0.4|2026|standard/);
  state.identify('new', 'https://example.invalid/v1'); assert.equal(state.priceLabel('model', true), '');
});
