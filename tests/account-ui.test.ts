import assert from 'node:assert/strict';
import test from 'node:test';
import { createStringAiProvider } from '../src/provider.js';
import { config, fixture, refreshContext } from './helpers/provider-fixture.js';
import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
const observed_at = '2026-10-26T03:04:05Z';
async function harness(mode = 'tui', endpoint = 'https://example.invalid/proxy/v1') {
  const { registerAccountUI } = await import('../src/account-ui.js');
  const events = new Map<string, Function>(); const commands = new Map<string, any>();
  const status: (string | undefined)[] = []; const notices: string[] = []; const calls: string[] = [];
  const refreshes: any[] = []; const timers = new Map<number, () => void>();
  let authGate: Promise<void> | undefined;
  let authFailure = false;
  let configured = true; let key: string | undefined = 'fixture-key';
  let quoteTime = observed_at; let conditions = ['standard_tier'];
  const provider = createStringAiProvider(config(endpoint));
  const pi = { on: (e: string, h: Function) => { events.set(e, h); }, registerCommand: (n: string, h: any) => commands.set(n, h) } as unknown as ExtensionAPI;
  const ctx = { mode, hasUI: mode === 'tui', modelRegistry: { getRegisteredNativeProvider: () => provider,
    getProviderAuthStatus: () => ({ configured }), getProvider: () => ({ baseUrl: endpoint }),
    getProviderAuth: async () => { if (authFailure) throw new Error('fixture-sensitive-error'); const result = await provider.auth.apiKey!.resolve({ credential: key ? { type: 'api_key', key } : undefined,
      ctx: { env: async () => undefined, fileExists: async () => false }, signal: new AbortController().signal }); await authGate; return result; },
    refresh: async (o: any) => { refreshes.push(o); return { aborted: false, errors: new Map() }; },
  }, ui: { setStatus: (_k: string, text?: string) => status.push(text), notify: (text: string) => notices.push(text) } } as unknown as ExtensionContext;
  const ui = registerAccountUI(pi, provider, { fetch: async (url) => { calls.push(String(url)); return Response.json(String(url).endsWith('/balance')
    ? { object: 'sub2api.key_balance', schema_version: 1, currency: 'USD', balance: -5, observed_at }
    : String(url).includes('/pricing')
      ? { object: 'sub2api.key_pricing', schema_version: 1, currency: 'USD', unit: 'per_million_tokens', observed_at: quoteTime, effective_rate_multiplier: 0.5, conditions,
        data: [{ id: 'fixture-model', available: true, billing_mode: 'tokens', estimated: true, input: 7, output: 9, cache_read: null, cache_write: 1, price_multiplier: 1.5 }] }
      : { schema_version: 1, effective_rate_multiplier: 0.5, observed_at }); },
    setInterval: (fn, ms) => { assert.equal(ms, 60_000); timers.set(1, fn); return 1; }, clearInterval: (id) => { timers.delete(id as number); } });
  return { ui, events, commands, ctx, provider, calls, status, notices, timers, refreshes,
    quote: (time: string, nextConditions: string[]) => { quoteTime = time; conditions = nextConditions; },
    failAuth: (value: boolean) => { authFailure = value; },
    gateAuth: (gate: Promise<void> | undefined) => { authGate = gate; },
    configure: (value: boolean) => { configured = value; }, identity: (k?: string, url = endpoint) => { key = k; endpoint = url; } };
}
test('首次未配置Key显示登录引导，不查询或误判后端能力', async () => {
  const old = process.env.PI_OFFLINE; delete process.env.PI_OFFLINE;
  const h = await harness(); h.configure(false); h.identity(undefined);
  try {
    await h.events.get('session_start')!({}, h.ctx); await flush();
    assert.equal(h.calls.length, 0);
    assert.match(h.status.at(-1)!, /未配置 API Key.*\/login string-ai/);
    assert.doesNotMatch(h.status.filter(Boolean).join(''), /后端未支持|接口未找到|USD 0|账本余额 0/);
    await h.commands.get('string-ai-balance').handler('', h.ctx);
    assert.match(h.notices.at(-1)!, /未配置 API Key.*\/login string-ai/);
    assert.equal(h.calls.length, 0);
  } finally { await h.events.get('session_shutdown')!({}, h.ctx); if (old === undefined) delete process.env.PI_OFFLINE; else process.env.PI_OFFLINE = old; }
});

test('已配置但原生认证未解析出Key仍给登录提示，不查询后端', async () => {
  const old = process.env.PI_OFFLINE; delete process.env.PI_OFFLINE;
  const h = await harness(); h.identity(undefined);
  try {
    await h.events.get('session_start')!({}, h.ctx); await flush();
    assert.match(h.status.at(-1)!, /未配置 API Key.*\/login string-ai/);
    assert.equal(h.calls.length, 0);
  } finally { await h.events.get('session_shutdown')!({}, h.ctx); if (old === undefined) delete process.env.PI_OFFLINE; else process.env.PI_OFFLINE = old; }
});

test('有Key离线启动明确显示未联网，不推断接口支持情况', async () => {
  const old = process.env.PI_OFFLINE; process.env.PI_OFFLINE = '';
  const h = await harness();
  try {
    await h.events.get('session_start')!({}, h.ctx); await flush();
    assert.match(h.status.at(-1)!, /离线.*未联网/);
    assert.equal(h.calls.length, 0);
    assert.doesNotMatch(h.status.at(-1)!, /后端未支持|接口未找到/);
  } finally { await h.events.get('session_shutdown')!({}, h.ctx); if (old === undefined) delete process.env.PI_OFFLINE; else process.env.PI_OFFLINE = old; }
});

test('首次原生认证解析异常不得冒充服务端401', async () => {
  const old = process.env.PI_OFFLINE; delete process.env.PI_OFFLINE;
  const h = await harness(); h.failAuth(true);
  try {
    await h.events.get('session_start')!({}, h.ctx); await flush();
    await h.commands.get('string-ai-balance').handler('', h.ctx);
    assert.match(h.notices.at(-1)!, /认证解析失败/);
    assert.doesNotMatch(h.notices.at(-1)!, /401|后端未支持|fixture-sensitive/);
    assert.equal(h.calls.length, 0);
  } finally { await h.events.get('session_shutdown')!({}, h.ctx); if (old === undefined) delete process.env.PI_OFFLINE; else process.env.PI_OFFLINE = old; }
});

test('首次认证解析失败后移除配置恢复未配置Key提示', async () => {
  const old = process.env.PI_OFFLINE; delete process.env.PI_OFFLINE;
  const h = await harness(); h.failAuth(true);
  try {
    await h.ui.refresh(h.ctx);
    assert.match(h.provider.account.statusLabel(), /认证解析失败/);
    h.failAuth(false); h.configure(false);
    await h.commands.get('string-ai-balance').handler('', h.ctx);
    assert.match(h.notices.at(-1)!, /未配置 API Key/);
    assert.doesNotMatch(h.notices.at(-1)!, /认证解析失败|401|404/);
    assert.equal(h.calls.length, 0);
  } finally { await h.events.get('session_shutdown')!({}, h.ctx); if (old === undefined) delete process.env.PI_OFFLINE; else process.env.PI_OFFLINE = old; }
});

test('无baseUrl首次认证解析失败后移除配置清除旧解析错误', async () => {
  const old = process.env.PI_OFFLINE; delete process.env.PI_OFFLINE;
  const { registerAccountUI } = await import('../src/account-ui.js');
  const provider = createStringAiProvider(config());
  const commands = new Map<string, any>(); const notices: string[] = [];
  let configured = true; let authCalls = 0; let requests = 0;
  const pi = { on() {}, registerCommand: (name: string, command: any) => commands.set(name, command) } as unknown as ExtensionAPI;
  const ctx = { mode: 'rpc', hasUI: false, modelRegistry: { getRegisteredNativeProvider: () => provider,
    getProviderAuthStatus: () => ({ configured }), getProvider: () => provider,
    getProviderAuth: async () => { authCalls++; throw new Error('fixture-sensitive-error'); },
  }, ui: { notify: (text: string) => notices.push(text) } } as unknown as ExtensionContext;
  const ui = registerAccountUI(pi, provider, { fetch: async () => { requests++; throw new Error('unexpected-account-request'); } });
  try {
    assert.equal(provider.baseUrl, undefined, '不得使用harness的默认端点掩盖undefined到undefined路径');
    await ui.refresh(ctx);
    assert.match(provider.account.statusLabel(), /认证解析失败/);
    for (const slot of Object.values(provider.account.snapshot())) assert.deepEqual(slot, { stale: false, error: 'auth_resolution' });
    configured = false;
    await commands.get('string-ai-balance').handler('', ctx);
    assert.equal(authCalls, 1, '未配置时不再解析认证');
    assert.equal(requests, 0);
    assert.match(notices.at(-1)!, /未配置 API Key.*\/login string-ai/);
    assert.doesNotMatch(notices.at(-1)!, /认证解析失败|401|404|fixture-sensitive/);
    for (const slot of Object.values(provider.account.snapshot())) assert.deepEqual(slot, { stale: false });
  } finally { if (old === undefined) delete process.env.PI_OFFLINE; else process.env.PI_OFFLINE = old; }
});

test('同一Key本地解析恢复但离线时清除旧解析错误', async () => {
  const old = process.env.PI_OFFLINE; process.env.PI_OFFLINE = '';
  const h = await harness();
  try {
    await h.ui.refresh(h.ctx);
    h.failAuth(true); await h.ui.refresh(h.ctx);
    assert.match(h.provider.account.statusLabel(), /认证解析失败/);
    h.failAuth(false); await h.commands.get('string-ai-balance').handler('', h.ctx);
    assert.match(h.notices.at(-1)!, /离线.*待查询/);
    assert.doesNotMatch(h.notices.at(-1)!, /认证解析失败|401|404/);
    assert.equal(h.calls.length, 0);
  } finally { await h.events.get('session_shutdown')!({}, h.ctx); if (old === undefined) delete process.env.PI_OFFLINE; else process.env.PI_OFFLINE = old; }
});

test('R2同Key认证解析恢复只清解析错误，保留在途目录真实403价卡拒绝', async () => {
  const old = process.env.PI_OFFLINE; process.env.PI_OFFLINE = '';
  const f = await fixture(); const h = await harness('rpc', f.baseUrl);
  let held: import('node:http').ServerResponse | undefined;
  try {
    await h.ui.refresh(h.ctx);
    f.state.handler = (req, res) => {
      assert.equal(req.method, 'GET'); assert.equal(req.url, '/v1/models'); held = res;
    };
    delete process.env.PI_OFFLINE;
    const pending = h.provider.refreshModels!(refreshContext('fixture-key').context).then(() => undefined, (error) => error);
    for (let i = 0; i < 200 && !held; i++) await new Promise((resolve) => setTimeout(resolve, 5));
    assert.ok(held, '目录请求必须先在途，随后才触发认证解析异常');
    process.env.PI_OFFLINE = ''; h.failAuth(true);
    await h.ui.refresh(h.ctx);
    for (const slot of Object.values(h.provider.account.snapshot())) assert.equal(slot.error, 'auth_resolution');
    held.writeHead(403, { 'content-type': 'application/json' }); held.end('{}');
    assert.equal((await pending).code, 'permission');
    assert.deepEqual(h.provider.account.snapshot().pricing, { stale: false, error: 'permission' });
    h.failAuth(false); await h.commands.get('string-ai-balance').handler('', h.ctx);
    assert.deepEqual(h.provider.account.snapshot(), {
      balance: { stale: false }, billing: { stale: false }, pricing: { stale: false, error: 'permission' },
    }, '本地解析恢复不得清除较新的真实403');
    assert.match(h.provider.account.priceLabel('fixture-model'), /权限不足（403）/);
    assert.doesNotMatch(h.notices.at(-1)!, /认证解析失败|账户信息待查询，尚未验证接口/);
    assert.deepEqual(f.requests.map((request) => request.url), ['/v1/models']);
    assert.equal(h.calls.length, 0, '离线恢复不查询账户');
    assert.deepEqual(h.provider.getModels(), []); assert.deepEqual(h.refreshes, []);
  } finally {
    held?.destroy(); await f.close();
    if (old === undefined) delete process.env.PI_OFFLINE; else process.env.PI_OFFLINE = old;
  }
});

test('账户状态变化不得调用宿主registry刷新', async () => {
  const old = process.env.PI_OFFLINE; delete process.env.PI_OFFLINE;
  const h = await harness();
  try {
    await h.events.get('session_start')!({}, h.ctx); await flush();
    h.ctx.modelRegistry.refresh = () => { throw new Error('fixture-stale-context'); };
    h.provider.account.clear(); await flush();
    assert.deepEqual(h.refreshes, [], '余额和价卡展示不重建任何 Provider 的快照');
    await h.events.get('session_shutdown')!({}, h.ctx);
  } finally { if (old === undefined) delete process.env.PI_OFFLINE; else process.env.PI_OFFLINE = old; }
});

test('会话shutdown仅解绑UI，不销毁共享实例快照及价格标签', async () => {
  const old = process.env.PI_OFFLINE; delete process.env.PI_OFFLINE;
  const h = await harness();
  try {
    await h.events.get('session_start')!({}, h.ctx); await flush();
    assert.equal(h.provider.account.snapshot().balance.value?.balance, -5);
    await h.events.get('session_shutdown')!({}, h.ctx);
    assert.equal(h.provider.account.snapshot().balance.value?.balance, -5);
    assert.ok(h.provider.account.snapshot().pricing.value);
    assert.equal(h.timers.size, 0);
    assert.equal(h.status.at(-1), undefined);
  } finally { if (old === undefined) delete process.env.PI_OFFLINE; else process.env.PI_OFFLINE = old; }
});

test('shutdown后目录事件、timer、迟到GET不能更新UI；同一TUI重复启动只留一个timer', async () => {
  const old = process.env.PI_OFFLINE; delete process.env.PI_OFFLINE;
  const h = await harness();
  try {
    await h.events.get('session_start')!({}, h.ctx); await flush();
    await h.events.get('session_start')!({}, h.ctx); await flush();
    assert.equal(h.timers.size, 1);
    const callback = h.timers.get(1)!;
    await h.events.get('session_shutdown')!({}, h.ctx); const n = h.calls.length;
    callback(); await flush();
    assert.equal(h.calls.length, n, 'already queued timer callback is cancelled by lifecycle');
  } finally { if (old === undefined) delete process.env.PI_OFFLINE; else process.env.PI_OFFLINE = old; }
});

test('后台UI异常不能产生未处理拒绝或阻断余额命令', async () => {
  const old = process.env.PI_OFFLINE; delete process.env.PI_OFFLINE;
  const h = await harness();
  const errors: unknown[] = []; const handler = (e: unknown) => errors.push(e); process.on('unhandledRejection', handler);
  try {
    h.ctx.ui.setStatus = () => { throw new Error('fixture-closed-ui'); };
    await h.events.get('session_start')!({}, h.ctx); await flush();
    assert.deepEqual(errors, []);
    await assert.doesNotReject(async () => h.events.get('session_shutdown')!({}, h.ctx));
  } finally { process.off('unhandledRejection', handler); if (old === undefined) delete process.env.PI_OFFLINE; else process.env.PI_OFFLINE = old; }
});

test('认证解析失败不显示上个身份余额；未认证/离线手动查询给明确提示', async () => {
  const old = process.env.PI_OFFLINE; delete process.env.PI_OFFLINE;
  const h = await harness('rpc');
  try {
    await h.ui.refresh(h.ctx); assert.equal(h.provider.account.snapshot().balance.value?.balance, -5);
    h.failAuth(true); await h.commands.get('string-ai-balance').handler('', h.ctx);
    assert.equal(h.provider.account.snapshot().balance.value, undefined);
    assert.match(h.notices.at(-1)!, /认证.*失败/); assert.ok(!h.notices.join('').includes('fixture-sensitive'));
    h.failAuth(false); h.configure(false); await h.commands.get('string-ai-balance').handler('', h.ctx);
    assert.match(h.notices.at(-1)!, /login/);
    h.configure(true); process.env.PI_OFFLINE = ''; await h.commands.get('string-ai-balance').handler('', h.ctx);
    assert.match(h.notices.at(-1)!, /离线/);
  } finally { if (old === undefined) delete process.env.PI_OFFLINE; else process.env.PI_OFFLINE = old; }
});

test('挂起原生auth后换Key/ABA/端点和shutdown：旧结果不能重建账户或发网络', async () => {
  const old = process.env.PI_OFFLINE; delete process.env.PI_OFFLINE;
  const h = await harness('rpc');
  try {
    await h.ui.refresh(h.ctx); const calls = h.calls.length;
    let release!: () => void;
    h.gateAuth(new Promise<void>((r) => { release = r; }));
    const pending = h.ui.refresh(h.ctx); await flush();
    h.provider.account.identify('b', 'https://example.invalid/proxy/v1');
    h.provider.account.identify('fixture-key', 'https://example.invalid/proxy/v1');
    release(); await pending;
    assert.equal(h.calls.length, calls, 'ABA makes auth result obsolete even if key text matches');
    assert.equal(h.provider.account.snapshot().balance.value, undefined);
    h.gateAuth(undefined); await h.ui.refresh(h.ctx);
    let endpointRelease!: () => void;
    h.gateAuth(new Promise<void>((r) => { endpointRelease = r; }));
    const endpointPending = h.ui.refresh(h.ctx); await flush();
    h.provider.account.identify('fixture-key', 'https://example.invalid/changed/v1');
    const beforeEndpoint = h.calls.length; endpointRelease(); await endpointPending;
    assert.equal(h.calls.length, beforeEndpoint, 'endpoint transition invalidates pending auth even with same key');
    h.gateAuth(undefined); await h.ui.refresh(h.ctx);
    let shutdownRelease!: () => void;
    h.gateAuth(new Promise<void>((r) => { shutdownRelease = r; }));
    const late = h.ui.refresh(h.ctx); await flush();
    await h.events.get('session_shutdown')!({}, h.ctx);
    const n = h.calls.length; shutdownRelease(); await late; assert.equal(h.calls.length, n);
  } finally { if (old === undefined) delete process.env.PI_OFFLINE; else process.env.PI_OFFLINE = old; }
});

test('没有授权目录的空价卡不能发出已更新选模价格提示', async () => {
  const old = process.env.PI_OFFLINE; delete process.env.PI_OFFLINE;
  const h = await harness();
  try {
    await h.events.get('session_start')!({}, h.ctx); await flush();
    assert.deepEqual(h.notices, []);
    assert.ok(!h.status.at(-1)?.includes('重新打开'));
  } finally { await h.events.get('session_shutdown')!({}, h.ctx); if (old === undefined) delete process.env.PI_OFFLINE; else process.env.PI_OFFLINE = old; }
});

test('价卡提示忽略纯时间变化但覆盖报价条件变化，shutdown后不再通知', async () => {
  const old = process.env.PI_OFFLINE; delete process.env.PI_OFFLINE;
  const f = await fixture(); const h = await harness('tui', f.baseUrl);
  try {
    await h.provider.refreshModels!(refreshContext('fixture-key').context);
    await h.events.get('session_start')!({}, h.ctx); await flush();
    assert.equal(h.notices.length, 1); assert.match(h.notices[0], /价卡.*重新打开.*\/model/);
    h.quote('2026-10-26T04:04:05Z', ['standard_tier']);
    h.timers.get(1)!(); await flush();
    assert.equal(h.notices.length, 1, '仅更新时间变化不能重复通知');
    h.quote('2026-10-26T04:04:05Z', ['short_context']);
    h.timers.get(1)!(); await flush();
    assert.equal(h.notices.length, 2, '报价条件改变也必须提示重开');
    assert.match(h.status.at(-1)!, /重新打开.*\/model/);
    const count = h.notices.length;
    await h.events.get('session_shutdown')!({}, h.ctx);
    h.provider.account.clear(); await flush();
    assert.equal(h.notices.length, count, 'shutdown自身与后续账户变化均不通知');
    assert.equal(h.status.at(-1), undefined); assert.deepEqual(h.refreshes, []);
  } finally { await h.events.get('session_shutdown')!({}, h.ctx); await f.close(); if (old === undefined) delete process.env.PI_OFFLINE; else process.env.PI_OFFLINE = old; }
});

test('价卡失效也提示重开；notify抛错仍保留状态栏且不刷新registry', async () => {
  const old = process.env.PI_OFFLINE; delete process.env.PI_OFFLINE;
  const f = await fixture(); const h = await harness('tui', f.baseUrl);
  try {
    await h.provider.refreshModels!(refreshContext('fixture-key').context);
    await h.events.get('session_start')!({}, h.ctx); await flush();
    assert.equal(h.notices.length, 1);
    h.provider.account.clear();
    assert.equal(h.notices.length, 2);
    assert.ok(h.provider.getModels().every((model) => !model.name.includes('String 积分')));
    assert.match(h.status.at(-1)!, /重新打开.*\/model/);
    h.ctx.ui.notify = () => { throw new Error('fixture-closed-ui'); };
    h.timers.get(1)!(); await flush();
    assert.ok(h.provider.account.snapshot().pricing.value);
    assert.match(h.status.at(-1)!, /重新打开.*\/model/);
    assert.deepEqual(h.refreshes, []);
  } finally { await h.events.get('session_shutdown')!({}, h.ctx); await f.close(); if (old === undefined) delete process.env.PI_OFFLINE; else process.env.PI_OFFLINE = old; }
});

const flush = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0)); };
test('TUI启动/任务结束/60秒刷新与手动余额；加载不联网，shutdown取消订阅和timer', async () => {
  const old = process.env.PI_OFFLINE; delete process.env.PI_OFFLINE;
  const h = await harness();
  try {
    assert.deepEqual(h.calls, []); assert.equal(h.timers.size, 0);
    await h.events.get('session_start')!({}, h.ctx); await flush();
    assert.equal(h.calls.length, 2); assert.equal(h.timers.size, 1);
    assert.match(h.status.at(-1)!, /账本余额 -5 积分.*0.5.*2026-10-26/);
    assert.doesNotMatch(h.status.at(-1)!, /USD|\$|美元|未换算/);
    await h.events.get('agent_end')!({}, h.ctx); await flush(); assert.equal(h.calls.length, 4);
    h.timers.get(1)!(); await flush(); assert.equal(h.calls.length, 6);
    await h.commands.get('string-ai-balance').handler('', h.ctx); assert.equal(h.calls.length, 8);
    assert.match(h.notices.at(-1)!, /账本余额 -5 积分/);
    assert.doesNotMatch(h.notices.at(-1)!, /USD|\$|美元|未换算/);
    assert.deepEqual(h.refreshes, [], '包括后台、timer、任务结束和手动查询均不得刷新registry');
    await h.events.get('session_shutdown')!({}, h.ctx); assert.equal(h.timers.size, 0);
    const n = h.status.length; h.provider.account.clear(); assert.equal(h.status.length, n);
  } finally { if (old === undefined) delete process.env.PI_OFFLINE; else process.env.PI_OFFLINE = old; }
});

test('RPC不自动网络/轮询；空/0离线及未认证不联网；有效端点来自宿主', async () => {
  const old = process.env.PI_OFFLINE; delete process.env.PI_OFFLINE;
  const h = await harness('rpc');
  try {
    await h.events.get('session_start')!({}, h.ctx); await h.events.get('agent_end')!({}, h.ctx); await flush();
    assert.equal(h.calls.length, 0); assert.equal(h.timers.size, 0);
    for (const flag of ['', '0', '1']) { process.env.PI_OFFLINE = flag; await h.ui.refresh(h.ctx); }
    assert.equal(h.calls.length, 0);
    delete process.env.PI_OFFLINE; h.configure(false); await h.ui.refresh(h.ctx); assert.equal(h.calls.length, 0);
    h.configure(true); h.identity('fixture-key', 'https://example.invalid/effective/v1');
    await h.ui.refresh(h.ctx); assert.equal(h.calls.length, 2);
    assert.ok(h.calls.every((url) => url.startsWith('https://example.invalid/effective/v1/')));
    await h.events.get('session_shutdown')!({}, h.ctx);
  } finally { if (old === undefined) delete process.env.PI_OFFLINE; else process.env.PI_OFFLINE = old; }
});
