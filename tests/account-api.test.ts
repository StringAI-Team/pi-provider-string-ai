import assert from 'node:assert/strict';
import test from 'node:test';

const observed_at = '2026-10-26T03:04:05Z';
const valid = { object: 'sub2api.key_balance', schema_version: 1, currency: 'USD', balance: 2, observed_at };
const options = (fetch: typeof globalThis.fetch, timeoutMs = 30) => ({ baseUrl: 'https://example.invalid/v1', apiKey: 'fixture-secret', signal: new AbortController().signal, timeoutMs, fetch });

test('账户GET严格校验、固定错误文本、流式上限与无视signal的timeout/cancel', async () => {
  const { fetchBalance } = await import('../src/account-api.js');
  for (const body of [null, [], { ...valid, balance: '2' }, { ...valid, balance: null }, { ...valid, currency: 'EUR' },
    { ...valid, schema_version: 2 }, { ...valid, object: 'other' }, { ...valid, observed_at: 'yesterday' },
    { ...valid, observed_at: '2026-02-30T03:04:05Z' }, { ...valid, observed_at: '2026-10-26' }]) {
    await assert.rejects(fetchBalance(options(async () => Response.json(body))), { code: 'invalid_schema' });
  }
  for (const [status, code] of [[401, 'auth'], [403, 'permission'], [404, 'unsupported'], [429, 'rate_limit'], [500, 'server'], [302, 'http']] as const) {
    await assert.rejects(fetchBalance(options(async () => new Response('fixture-secret-response', { status }))), (e: any) => e.code === code && !e.message.includes('fixture-secret'));
  }
  await assert.rejects(fetchBalance(options(async () => new Response('x'.repeat(1024 * 1024 + 1)))), { code: 'too_large' });
  await assert.rejects(fetchBalance(options(async () => new Response('{}', { headers: { 'Content-Length': '1048577' } }))), { code: 'too_large' });
  await assert.rejects(fetchBalance(options(async () => new Response(new Uint8Array([0xff])))), { code: 'invalid_schema' });
  await assert.rejects(fetchBalance(options(async () => { throw new Error('fixture-secret'); })), (e: any) => e.code === 'network' && !e.message.includes('fixture-secret'));
  await assert.rejects(fetchBalance(options(async () => new Promise(() => {}))), { code: 'timeout' });
  const controller = new AbortController();
  const pending = fetchBalance({ ...options(async () => new Promise(() => {}), 1000), signal: controller.signal });
  controller.abort(); await assert.rejects(pending, { code: 'cancelled' });
  const stalled = new Response(new ReadableStream({ start() {} }));
  await assert.rejects(fetchBalance(options(async () => stalled)), { code: 'timeout' });
  let release!: (r: Response) => void; let cancelled = false;
  await assert.rejects(fetchBalance(options(async () => new Promise((r) => { release = r; }))), { code: 'timeout' });
  release(new Response(new ReadableStream({ cancel() { cancelled = true; } })));
  await new Promise((r) => setTimeout(r, 0)); assert.equal(cancelled, true);
});
test('价卡倍率仅接受非负有限数值，分批条件仅保留共同已知项', async () => {
  const { fetchPricing } = await import('../src/account-api.js');
  const row = (id: string, price_multiplier?: unknown) => ({ id, available: true, billing_mode: 'token', estimated: true,
    input: 2, output: 3, cache_read: null, cache_write: 0, price_multiplier });
  const body = (data: unknown[], conditions?: unknown) => ({ object: 'sub2api.key_pricing', schema_version: 1, currency: 'USD',
    unit: 'per_million_tokens', observed_at, effective_rate_multiplier: 0, conditions, data });
  for (const price_multiplier of [-1, '1', null]) {
    await assert.rejects(fetchPricing({ ...options(async () => Response.json(body([row('known', price_multiplier)]))), modelIds: ['known'] }), { code: 'invalid_schema' });
  }
  const zero = await fetchPricing({ ...options(async () => Response.json(body([row('known', 0)]))), modelIds: ['known'] });
  assert.equal(zero.multiplier, 0); assert.equal(zero.data[0].price_multiplier, 0); assert.equal(zero.data[0].input, 2);
  const ids = Array.from({ length: 101 }, (_, i) => `model-${i}`);
  let batch = 0;
  const split = await fetchPricing({ ...options(async (url) => Response.json(body(
    new URL(String(url)).searchParams.getAll('model').map((id) => row(id)),
    batch++ === 0 ? ['standard_tier', 'short_context'] : ['standard_tier', 'default_reasoning'],
  ))), modelIds: ids });
  assert.deepEqual(split.conditions, ['standard_tier']); assert.equal(split.data.length, 101);
});

test('阻止任何重定向目标且预取消不发请求，pricing元数据严格校验', async () => {
  const { fetchBalance, fetchPricing } = await import('../src/account-api.js');
  let calls = 0; const controller = new AbortController(); controller.abort();
  await assert.rejects(fetchBalance({ ...options(async () => { calls++; return Response.json(valid); }), signal: controller.signal }), { code: 'cancelled' });
  assert.equal(calls, 0);
  const redirected = Response.json(valid); Object.defineProperty(redirected, 'url', { value: 'https://another.invalid/v1/sub2api/balance' });
  await assert.rejects(fetchBalance(options(async () => redirected)), { code: 'http' });
  const sameOrigin = Response.json(valid); Object.defineProperty(sameOrigin, 'redirected', { value: true });
  await assert.rejects(fetchBalance(options(async () => sameOrigin)), { code: 'http' });
  const base = { object: 'sub2api.key_pricing', schema_version: 1, currency: 'USD', unit: 'per_million_tokens', observed_at, effective_rate_multiplier: 1, data: [] };
  for (const bad of [{ unit: 'per_token' }, { currency: 'EUR' }, { object: 'wrong' }, { observed_at: 'bad' },
    { effective_rate_multiplier: -1 }, { data: {} }]) {
    await assert.rejects(fetchPricing({ ...options(async () => Response.json({ ...base, ...bad })), modelIds: ['known'] }), { code: 'invalid_schema' });
  }
});

test('价卡按ID匹配分批100、拒绝未知重复项，未知/不可用不变成免费', async () => {
  const { fetchPricing, fetchBilling } = await import('../src/account-api.js');
  const ids = Array.from({ length: 201 }, (_, i) => `model ${i}/x`);
  const batches: string[][] = [];
  const row = (id: string) => ({ id, available: true, billing_mode: 'token', estimated: true,
    input: 1, output: 2, cache_read: null, cache_write: 0 });
  const body = (data: unknown[]) => ({ object: 'sub2api.key_pricing', schema_version: 1, currency: 'USD',
    unit: 'per_million_tokens', observed_at, effective_rate_multiplier: 0.8, data });
  const result = await fetchPricing({ ...options(async (url) => {
    const batch = new URL(String(url)).searchParams.getAll('model'); batches.push(batch);
    assert.ok(String(url).includes('model=model%20'));
    return Response.json(body(batch.toReversed().map(row)));
  }), modelIds: ids });
  assert.deepEqual(batches.map((b) => b.length), [100, 100, 1]);
  assert.deepEqual(result.data.map((r) => r.id), ids);
  assert.equal(result.data[0].cache_read, null);
  assert.deepEqual(await fetchBilling(options(async () => Response.json({ schema_version: 1, effective_rate_multiplier: 0, observed_at }))),
    { multiplier: 0, observedAt: observed_at });
  for (const bad of [-1, '1', null]) await assert.rejects(fetchBilling(options(async () => Response.json({ schema_version: 1, effective_rate_multiplier: bad, observed_at }))), { code: 'invalid_schema' });
  for (const rows of [[row('unknown')], [row(ids[0]), row(ids[0])], [{ ...row(ids[0]), estimated: false }],
    [{ ...row(ids[0]), available: 'true' }], [{ ...row(ids[0]), input: -1 }], [{ ...row(ids[0]), output: '2' }]]) {
    await assert.rejects(fetchPricing({ ...options(async () => Response.json(body(rows))), modelIds: [ids[0]] }), { code: 'invalid_schema' });
  }
  const missing = await fetchPricing({ ...options(async () => Response.json(body([]))), modelIds: [ids[0]] });
  assert.equal(missing.data.length, 0);
  const unavailable = { ...row(ids[0]), available: false, input: null, output: null, reason: 'untrusted text' };
  assert.equal((await fetchPricing({ ...options(async () => Response.json(body([unavailable]))), modelIds: [ids[0]] })).data[0].available, false);
  let calls = 0;
  await fetchPricing({ ...options(async () => { calls++; throw new Error(); }), modelIds: [] });
  assert.equal(calls, 0);
});

test('条件只从顶层解析固定枚举，错误结构拒绝且未知文本不进入快照', async () => {
  const { fetchPricing } = await import('../src/account-api.js');
  const body = { object: 'sub2api.key_pricing', schema_version: 1, currency: 'USD', unit: 'per_million_tokens', observed_at,
    effective_rate_multiplier: 0.8, data: [{ id: 'known', available: true, billing_mode: 'token', estimated: true,
      input: 2, output: 3, cache_read: null, cache_write: 0, conditions: ['fixture-private-item-condition'] }] };
  for (const conditions of ['bad', null, {}, [null], [7], Array(33).fill('standard_tier'), ['x'.repeat(129)]]) {
    await assert.rejects(fetchPricing({ ...options(async () => Response.json({ ...body, conditions })), modelIds: ['known'] }), { code: 'invalid_schema' });
  }
  const result = await fetchPricing({ ...options(async () => Response.json({ ...body,
    conditions: ['standard_tier', 'short_context', 'default_reasoning', 'fixture-private-top-condition', '\x1b[31mprivate', 'constructor', 'short_context'],
  })), modelIds: ['known'] });
  assert.deepEqual((result as { conditions?: string[] }).conditions, ['standard_tier', 'short_context', 'default_reasoning']);
  assert.ok(!JSON.stringify(result).includes('private'));
});

test('价卡只保留固定不可用枚举，任意服务端文本与原型键绝不进入状态', async () => {
  const { fetchPricing } = await import('../src/account-api.js');
  const known = ['invalid_model_id', 'model_not_available', 'route_dependent', 'account_dependent',
    'non_token_billing', 'pricing_missing', 'pricing_incomplete', 'pricing_invalid'];
  const unknown = ['fixture-secret', '\x1b[31mfixture-secret', 'route_dependent\nfixture-secret', 'constructor', '__proto__', 'toString'];
  for (const reason of [...known, ...unknown]) {
    const result = await fetchPricing({ ...options(async () => Response.json({
      object: 'sub2api.key_pricing', schema_version: 1, currency: 'USD', unit: 'per_million_tokens', observed_at,
      effective_rate_multiplier: 0.8, data: [{ id: 'known', available: false, billing_mode: 'unknown', estimated: true,
        input: null, output: null, cache_read: null, cache_write: null, reason }],
    })), modelIds: ['known'] });
    assert.equal((result.data[0] as { reason?: string }).reason, known.includes(reason) ? reason : undefined);
    assert.ok(!JSON.stringify(result).includes('fixture-secret'));
  }
});

test('余额使用有效端点保留前缀、GET和禁止重定向；负余额合法', async () => {
  const module = await import('../src/account-api.js');
  const calls: { url: string; init?: RequestInit }[] = [];
  const result = await module.fetchBalance({ baseUrl: 'https://example.invalid/proxy/v1', apiKey: 'fixture-key',
    signal: new AbortController().signal, timeoutMs: 100,
    fetch: async (url, init) => { calls.push({ url: String(url), init }); return Response.json({
      object: 'sub2api.key_balance', schema_version: 1, currency: 'USD', balance: -2.25, observed_at }); },
  });
  assert.deepEqual(result, { balance: -2.25, observedAt: observed_at });
  assert.equal(calls[0].url, 'https://example.invalid/proxy/v1/sub2api/balance');
  assert.equal(calls[0].init?.method, 'GET');
  assert.equal(calls[0].init?.redirect, 'error');
  assert.equal(new Headers(calls[0].init?.headers).get('Authorization'), 'Bearer fixture-key');
});
