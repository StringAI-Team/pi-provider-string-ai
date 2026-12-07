import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeContext } from '@earendil-works/pi-ai';
import { fixture, profile, config, refreshContext } from './helpers/provider-fixture.js';
import { createStringAiProvider } from '../src/provider.js';

// 模拟共享运行时替换 Provider 后仍持有同一模型的两个会话。
test('新实例请求前合并同身份目录确认且每次推理只发送一次', async () => {
  const f = await fixture();
  try {
    await f.setKey('fixture-key-a'); await f.models.refresh();
    const held = f.provider.getModels()[0];
    const replacement = createStringAiProvider(config(f.baseUrl));
    f.models.setProvider(replacement);
    await f.models.refresh({ allowNetwork: false });
    const before = f.requests.length;
    let posts = 0;
    f.state.handler = (req, res) => {
      if (req.method === 'GET' && req.url === '/v1/models') {
        setTimeout(() => res.end(JSON.stringify({ data: [{ id: profile.id }] })), 20); return;
      }
      assert.equal(req.method, 'POST'); assert.equal(req.url, '/v1/responses'); posts++;
      res.writeHead(503); res.end('{}');
    };
    const results = await Promise.all([
      f.models.complete(held, { messages: [] }),
      f.models.completeSimple(held, { messages: [] }),
    ]);
    assert.equal(replacement.getStatus().modelCount, 1);
    assert.equal(f.requests.slice(before).filter((r) => r.url === '/v1/models').length, 1);
    assert.equal(posts, 2);
    for (const result of results) assert.doesNotMatch(result.errorMessage ?? '', /尚未确认/);
    assert.equal(replacement.validateRequest(held, { apiKey: 'fixture-key-a' }), undefined);
  } finally { await f.close(); }
});


test('目录等待期间 Key 切走再切回也必须拒绝原请求', async () => {
  const f = await fixture();
  try {
    await f.setKey('fixture-key-a'); await f.models.getAuth('string-ai');
    let reached!: () => void;
    const ready = new Promise<void>((resolve) => { reached = resolve; });
    let held!: import('node:http').ServerResponse;
    f.state.handler = (_req, res) => { held = res; reached(); };
    const pending = f.models.complete({ ...profile, api: 'openai-responses', provider: 'string-ai', baseUrl: f.baseUrl }, { messages: [] });
    await ready;
    await f.setKey('fixture-key-b'); await f.models.getAuth('string-ai');
    await f.setKey('fixture-key-a'); await f.models.getAuth('string-ai');
    held.end(JSON.stringify({ data: [{ id: profile.id }] }));
    const result = await pending;
    assert.equal(result.stopReason, 'error');
    assert.equal(f.requests.filter((r) => r.method === 'POST').length, 0);
    assert.deepEqual(f.provider.getModels(), []);
  } finally { await f.close(); }
});


test('本地宿主可等待冷目录准入，钩子到流之间的身份变化仍拒绝', async () => {
  const f = await fixture();
  try {
    await f.setKey('fixture-key-a'); await f.models.getAuth('string-ai');
    const model = { ...profile, api: 'openai-responses' as const, provider: 'string-ai', baseUrl: f.baseUrl };
    const options = { apiKey: 'fixture-key-a' };
    await f.provider.validateRequest(model, options);
    assert.equal(f.provider.getModels().length, 1);
    model.id = 'changed-model';
    const result = await f.provider.stream(model, normalizeContext({ messages: [] }), options).result();
    assert.equal(result.stopReason, 'error');
    assert.equal(f.requests.filter((r) => r.method === 'POST').length, 0);
  } finally { await f.close(); }
});


for (const change of ['key', 'endpoint', 'account401'] as const) test(`身份失效立即终止在途目录GET：${change}`, async () => {
  const f = await readyFixture();
  try {
    const originalFetch = globalThis.fetch;
    const received = deferred<AbortSignal>();
    globalThis.fetch = async (_input, init) => {
      const signal = init!.signal!;
      received.resolve(signal);
      return new Promise<Response>((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
    };
    try {
      const pending = f.provider.stream(heldModel(f.baseUrl), normalizeContext({ messages: [] }), { apiKey: 'fixture-key-a' }).result();
      const signal = await received.promise;
      if (change === 'key') { await f.setKey('fixture-key-b'); await f.models.getAuth('string-ai'); }
      else if (change === 'endpoint') f.provider.setAccountEndpoint(f.baseUrl.replace('/v1', '/other/v1'));
      else await f.provider.account.refresh([profile.id], async () => new Response('{}', { status: 401 }));
      const abortedAtInvalidation = signal.aborted;
      await pending;
      assert.equal(abortedAtInvalidation, true, 'identity invalidation must abort transport, not merely discard its result');
      assert.deepEqual(f.provider.getModels(), []);
    } finally { globalThis.fetch = originalFetch; }
  } finally { await f.close(); }
});

const heldModel = (baseUrl: string) => ({ ...profile, api: 'openai-responses' as const, provider: 'string-ai', baseUrl });
async function readyFixture() {
  const f = await fixture(); await f.setKey('fixture-key-a'); await f.models.getAuth('string-ai'); return f;
}
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((done) => { resolve = done; }); return { promise, resolve }; }

test('单个等待者取消不取消其他请求的目录确认', async () => {
  const f = await readyFixture();
  try {
    const received = deferred<import('node:http').ServerResponse>();
    f.state.handler = (req, res) => {
      if (req.method === 'GET') received.resolve(res);
      else { res.writeHead(503); res.end('{}'); }
    };
    const controller = new AbortController();
    const first = f.models.complete(heldModel(f.baseUrl), { messages: [] }, { signal: controller.signal });
    const second = f.models.completeSimple(heldModel(f.baseUrl), { messages: [] });
    const response = await received.promise; controller.abort();
    // 原生 lazyStream 将准备阶段拒绝表示为 error，而非适配器已启动后的 aborted。
    const cancelled = await first;
    assert.equal(cancelled.stopReason, 'error'); assert.match(cancelled.errorMessage ?? '', /cancelled/);
    response.end(JSON.stringify({ data: [{ id: profile.id }] })); await second;
    assert.equal(f.requests.filter((r) => r.method === 'GET').length, 1);
    assert.equal(f.requests.filter((r) => r.method === 'POST').length, 1);
    assert.equal(f.provider.getStatus().modelCount, 1);
  } finally { await f.close(); }
});

for (const marker of ['', '0', '1']) test(`PI_OFFLINE存在即禁止冷目录确认：${JSON.stringify(marker)}`, async () => {
  const before = process.env.PI_OFFLINE; const f = await readyFixture();
  try {
    process.env.PI_OFFLINE = marker;
    await f.provider.refreshModels!(refreshContext().context);
    const result = await f.models.complete(heldModel(f.baseUrl), { messages: [] });
    assert.equal(result.stopReason, 'error'); assert.equal(f.requests.length, 0);
  } finally { if (before === undefined) delete process.env.PI_OFFLINE; else process.env.PI_OFFLINE = before; await f.close(); }
});

for (const status of [401, 403, 429, 503]) test(`冷目录${status}不发推理且不隐藏失败`, async () => {
  const f = await readyFixture();
  try {
    f.state.status = status;
    const result = await f.models.complete(heldModel(f.baseUrl), { messages: [] });
    assert.equal(result.stopReason, 'error'); assert.equal(f.requests.length, 1);
    assert.equal(f.requests[0].method, 'GET'); assert.equal(f.provider.getStatus().lastError?.status, status);
    if (status === 401 || status === 403) {
      f.state.status = 200;
      assert.equal((await f.models.complete(heldModel(f.baseUrl), { messages: [] })).stopReason, 'error');
      assert.equal(f.requests.length, 1, '撤销后必须显式刷新，不自动兜底重试');
    }
  } finally { await f.close(); }
});

test('冷目录超时有界且不发推理', async () => {
  const f = await fixture();
  try {
    const p = createStringAiProvider({ ...config(f.baseUrl), timeoutMs: 80 });
    f.models.setProvider(p); await f.setKey('fixture-key-a'); await f.models.getAuth('string-ai');
    f.state.handler = () => {};
    const start = performance.now();
    const result = await f.models.complete(heldModel(f.baseUrl), { messages: [] });
    assert.match(result.errorMessage ?? '', /timeout/); assert.ok(performance.now() - start < 2000);
    assert.equal(f.requests.filter((r) => r.method === 'POST').length, 0);
  } finally { await f.close(); }
});

test('首个await之后修改请求对象不能切换模型', async () => {
  const f = await readyFixture();
  try {
    const received = deferred<import('node:http').ServerResponse>();
    f.state.handler = (_req, res) => received.resolve(res);
    const model = heldModel(f.baseUrl); const options = { apiKey: 'fixture-key-a' };
    const pending = f.provider.stream(model, normalizeContext({ messages: [] }), options).result();
    const res = await received.promise; model.id = 'other';
    res.end(JSON.stringify({ data: [{ id: profile.id }, { id: 'other' }] }));
    assert.equal((await pending).stopReason, 'error');
    assert.equal(f.requests.filter((r) => r.method === 'POST').length, 0);
  } finally { await f.close(); }
});

for (const blockPublish of [false, true]) test(`自主确认与宿主共享GET，宿主发布延迟=${blockPublish}`, async () => {
  const f = await readyFixture();
  try {
    const received = deferred<import('node:http').ServerResponse>(); const published = deferred<void>(); const release = deferred<void>();
    f.state.handler = (_req, res) => received.resolve(res);
    const pending = f.models.complete(heldModel(f.baseUrl), { messages: [] });
    const res = await received.promise; let count = 0;
    const host = f.provider.refreshModels!(refreshContext('fixture-key-a', { publish: async (publication) => {
      if (++count === 2) { published.resolve(); if (blockPublish) await release.promise; return false; }
      publication.update?.(); return true;
    } }).context);
    await new Promise((resolve) => setTimeout(resolve, 20));
    res.end(JSON.stringify({ data: [{ id: profile.id }] }));
    await published.promise;
    assert.equal((await pending).stopReason, 'error');
    release.resolve(); await host;
    assert.deepEqual(f.provider.getModels(), []);
    assert.equal(f.requests.length, 1); assert.equal(f.requests[0].method, 'GET');
  } finally { await f.close(); }
});

for (const abort of [false, true]) test(`宿主publish拒绝或取消不能被自主确认绕过：取消=${abort}`, async () => {
  const f = await readyFixture();
  try {
    const publication = deferred<void>(); const release = deferred<void>(); const controller = new AbortController();
    const host = f.provider.refreshModels!(refreshContext('fixture-key-a', {
      signal: controller.signal, publish: async () => { publication.resolve(); await release.promise; return false; },
    }).context);
    await publication.promise;
    const request = f.models.complete(heldModel(f.baseUrl), { messages: [] });
    await new Promise((resolve) => setTimeout(resolve, 20));
    if (abort) controller.abort(); release.resolve();
    await host;
    assert.equal((await request).stopReason, 'error'); assert.equal(f.requests.length, 0);
  } finally { await f.close(); }
});


test('同身份宿主并发刷新共享GET，各自保留发布授权', async () => {
  const f = await readyFixture();
  try {
    const received = deferred<import('node:http').ServerResponse>();
    let gets = 0;
    f.state.handler = (_req, res) => { gets++; received.resolve(res); };
    const first = f.provider.refreshModels!(refreshContext().context);
    const res = await received.promise;
    const second = f.provider.refreshModels!(refreshContext().context);
    await new Promise((resolve) => setTimeout(resolve, 20));
    res.end(JSON.stringify({ data: [{ id: profile.id }] }));
    // 多余GET不制造悬挂；测试断言仍要求恰好一个。
    assert.equal(gets, 1);
    await Promise.all([first, second]); assert.equal(f.provider.getModels().length, 1);
  } finally { await f.close(); }
});


test('账户接口401撤销同身份目录，不允许继续使用旧快照', async () => {
  const f = await readyFixture();
  try {
    await f.models.refresh();
    const model = f.provider.getModels()[0];
    await f.provider.account.refresh([profile.id], async () => new Response('{}', { status: 401 }));
    assert.deepEqual(f.provider.getModels(), []);
    assert.equal(f.provider.getStatus().lastError?.code, 'auth');
    const result = await f.models.complete(model, { messages: [] });
    assert.equal(result.stopReason, 'error'); assert.equal(f.requests.length, 1);
  } finally { await f.close(); }
});


for (const failure of [false, true]) test(`端点ABA废弃自主确认迟到结果：失败=${failure}`, async () => {
  const f = await readyFixture();
  try {
    const received = deferred<import('node:http').ServerResponse>();
    f.state.handler = (_req, res) => received.resolve(res);
    const pending = f.models.complete(heldModel(f.baseUrl), { messages: [] });
    const res = await received.promise;
    f.provider.setAccountEndpoint(f.baseUrl.replace('/v1', '/other/v1'));
    f.provider.setAccountEndpoint(f.baseUrl);
    if (failure) res.writeHead(401);
    res.end(JSON.stringify({ data: [{ id: profile.id }] }));
    assert.equal((await pending).stopReason, 'error');
    assert.deepEqual(f.provider.getModels(), []);
    assert.equal(f.provider.getStatus().lastError, undefined);
    assert.equal(f.requests.length, 1);
  } finally { await f.close(); }
});


test('首次宿主有效端点覆盖不是身份切换，冷实例仍可确认', async () => {
  const f = await fixture();
  try {
    const provider = createStringAiProvider({ ...config('https://unused.invalid/v1'), models: [profile] });
    await provider.refreshModels!(refreshContext('fixture-key-a', { baseUrl: f.baseUrl, allowNetwork: false }).context);
    let posts = 0;
    const result = await provider.stream(heldModel(f.baseUrl), normalizeContext({ messages: [] }), { apiKey: 'fixture-key-a',
      fetch: async () => { posts++; return new Response('{}', { status: 503 }); },
    }).result();
    assert.equal(provider.getModels().length, 1); assert.equal(posts, 1);
    assert.doesNotMatch(result.errorMessage ?? '', /尚未确认/);
    assert.equal(f.requests.length, 1); assert.equal(f.requests[0].url, '/v1/models');
  } finally { await f.close(); }
});
