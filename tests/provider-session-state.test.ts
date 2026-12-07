import assert from 'node:assert/strict';
import test from 'node:test';
import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import extension from '../src/index.js';
import { createStringAiProvider } from '../src/provider.js';
import { config, fixture, refreshContext } from './helpers/provider-fixture.js';
import { registerAccountUI } from '../src/account-ui.js';

test('旧会话命令读取当前原生实例，移除后不回退旧目录', async () => {
  const f = await fixture();
  try {
    const commands = new Map<string, { handler: Function }>();
    const notices: string[] = [];
    const pi = { events: { emit: (_: string, request: { config: unknown }) => { request.config = config(f.baseUrl); } },
      on() {}, registerProvider() {}, registerCommand: (name: string, command: { handler: Function }) => commands.set(name, command) } as unknown as ExtensionAPI;
    extension(pi);
    const active = createStringAiProvider(config(f.baseUrl));
    await active.refreshModels!(refreshContext().context);
    let current: typeof active | undefined = active;
    const ctx = { mode: 'rpc', hasUI: false, modelRegistry: {
      getRegisteredNativeProvider: () => current, getProvider: () => current,
      getProviderAuthStatus: () => ({ configured: true }), getAvailable: () => active.getModels(),
    }, ui: { notify: (text: string) => notices.push(text) } } as unknown as ExtensionContext;
    await commands.get('string-ai-status')!.handler('', ctx);
    assert.match(notices.at(-1)!, /目录模型 1/);
    await commands.get('string-ai-model')!.handler('', { ...ctx, mode: 'tui', hasUI: true });
    assert.match(notices.at(-1)!, /可用模型 1/);
    current = undefined;
    await commands.get('string-ai-status')!.handler('', ctx);
    assert.match(notices.at(-1)!, /未注册|不可用/);
    assert.doesNotMatch(notices.at(-1)!, /目录模型 1/);
  } finally { await f.close(); }
});

test('旧会话余额命令更新当前实例，关闭不清共享账户', async () => {
  const f = await fixture();
  const events = new Map<string, Function>(); const commands = new Map<string, { handler: Function }>(); const notices: string[] = [];
  try {
    const old = createStringAiProvider(config(f.baseUrl));
    const active = createStringAiProvider(config(f.baseUrl));
    await active.refreshModels!(refreshContext().context);
    const pi = { on: (name: string, callback: Function) => events.set(name, callback), registerCommand: (name: string, command: { handler: Function }) => commands.set(name, command) } as unknown as ExtensionAPI;
    const ctx = { mode: 'rpc', hasUI: false, modelRegistry: {
      getRegisteredNativeProvider: () => active, getProvider: () => active, getProviderAuthStatus: () => ({ configured: true }),
      getProviderAuth: () => active.auth.apiKey!.resolve({ credential: { type: 'api_key', key: 'fixture-key-a' }, signal: new AbortController().signal, ctx: { env: async () => undefined, fileExists: async () => false } }),
    }, ui: { notify: (text: string) => notices.push(text) } } as unknown as ExtensionContext;
    registerAccountUI(pi, old, { fetch: async (url) => String(url).endsWith('/balance')
      ? Response.json({ object: 'sub2api.key_balance', schema_version: 1, currency: 'USD', balance: 17, observed_at: '2026-11-02T00:00:00Z' })
      : new Response('{}', { status: 404 }) });
    await commands.get('string-ai-balance')!.handler('', ctx);
    assert.match(notices.at(-1)!, /17 积分/);
    assert.equal(active.account.snapshot().balance.value?.balance, 17);
    assert.equal(old.account.snapshot().balance.value, undefined);
    events.get('session_shutdown')!();
    assert.equal(active.account.snapshot().balance.value?.balance, 17);
  } finally { await f.close(); }
});


test('余额认证等待中实例替换，不向旧实例发布且不冒充新实例成功', async () => {
  const f = await fixture();
  try {
    const old = createStringAiProvider(config(f.baseUrl)); const next = createStringAiProvider(config(f.baseUrl));
    let current = old; let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let reached!: () => void; const ready = new Promise<void>((resolve) => { reached = resolve; });
    const commands = new Map<string, { handler: Function }>(); const notices: string[] = []; let fetches = 0;
    const pi = { on() {}, registerCommand: (name: string, command: { handler: Function }) => commands.set(name, command) } as unknown as ExtensionAPI;
    const ctx = { mode: 'rpc', hasUI: false, modelRegistry: {
      getRegisteredNativeProvider: () => current, getProvider: () => current, getProviderAuthStatus: () => ({ configured: true }),
      getProviderAuth: async () => {
        const result = await old.auth.apiKey!.resolve({ credential: { type: 'api_key', key: 'fixture-key-a' }, signal: new AbortController().signal, ctx: { env: async () => undefined, fileExists: async () => false } });
        reached(); await gate; return result;
      },
    }, ui: { notify: (text: string) => notices.push(text) } } as unknown as ExtensionContext;
    registerAccountUI(pi, old, { fetch: async () => { fetches++; return new Response('{}', { status: 404 }); } });
    const pending = commands.get('string-ai-balance')!.handler('', ctx);
    await ready; current = next; release(); await pending;
    assert.equal(fetches, 0); assert.equal(old.account.snapshot().balance.value, undefined);
    assert.equal(next.account.snapshot().balance.value, undefined);
    assert.match(notices.at(-1)!, /未配置|待查询/);
  } finally { await f.close(); }
});
