import assert from 'node:assert/strict';
import test from 'node:test';
import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import extension from '../src/index.js';
import type { StringAiProvider } from '../src/provider.js';

test('普通扩展factory不得覆盖共享runtime；session_start同步注册一次并复用', async () => {
  let current: StringAiProvider | undefined; let registrations = 0;
  const registry = { getRegisteredNativeProvider: () => current, getProviderAuthStatus: () => ({ configured: false }), getProviderAuth: async () => undefined };
  const build = () => {
    const handlers: Function[] = [];
    const pi = { on: (event: string, fn: Function) => { if (event === 'session_start') handlers.push(fn); },
      registerProvider: (p: StringAiProvider) => { current = p; registrations++; }, registerCommand() {} } as unknown as ExtensionAPI;
    extension(pi);
    return { start: async () => { for (const fn of handlers) await fn({}, { modelRegistry: registry, mode: 'rpc', hasUI: false, isIdle: () => true, hasPendingMessages: () => false } as unknown as ExtensionContext); } };
  };
  const a = build(); assert.equal(registrations, 0, 'factory无runtime不能注册');
  await a.start(); assert.equal(registrations, 1); const original = current;
  const b = build(); assert.equal(current, original); assert.equal(registrations, 1);
  await b.start(); assert.equal(current, original); assert.equal(registrations, 1);
});

test('固定身份factory无runtime握手不得覆盖已经存在的Provider', async () => {
  let registrations = 0;
  const pi = { events: { emit: (_name: string, request: { config?: unknown }) => { request.config = { version: 1, models: [], timeoutMs: 1000, allowInsecureLocalhost: false }; } },
    on() {}, registerCommand() {}, registerProvider() { registrations++; } } as unknown as ExtensionAPI;
  extension(pi);
  assert.equal(registrations, 0, '配置本身不是独立runtime的证明');
});

test('兼容性覆盖完整档案、标准化端点、开关、timeout、localhost与固定身份/login模式', async () => {
  const { createStringAiProvider } = await import('../src/provider.js');
  const { config } = await import('./helpers/provider-fixture.js');
  const base = config('http://127.0.0.1:12345');
  const source = createStringAiProvider.toString();
  const active = createStringAiProvider(base);
  assert.equal(active.canReuse({ ...base, baseUrl: base.baseUrl + '/v1/' }, false, source), true);
  for (const changed of [
    { ...base, baseUrl: 'http://127.0.0.1:12346/v1' },
    { ...base, timeoutMs: base.timeoutMs + 1 },
    { ...base, useBuiltinModels: true }, { ...base, useBuiltinOpenAIModels: true },
    { ...base, models: [{ ...base.models[0], maxTokens: 1 }] },
    { ...base, models: [{ ...base.models[0], compat: { supportsLongCacheRetention: false as const } }] },
  ]) assert.equal(active.canReuse(changed, false, source), false);
  assert.equal(active.canReuse(base, true, source, 'window-a'), false);
  assert.equal(active.canReuse(base, false, 'different implementation'), false);
  const https = { ...base, baseUrl: 'https://example.invalid/v1' };
  assert.equal(createStringAiProvider(https).canReuse({ ...https, allowInsecureLocalhost: false }, false, source), false);
  const pinned = createStringAiProvider(base, true, 'window-a');
  assert.equal(pinned.canReuse(base, true, source, 'window-a'), true);
  assert.equal(pinned.canReuse(base, true, source, 'window-b'), false);
  assert.equal(pinned.canReuse(base, false, source), false);
  assert.equal(createStringAiProvider(base, true).canReuse(base, true, source), false);
});

test('不兼容实例明确冲突，保留已有实例及用户选择，不注册、不刷新', async () => {
  const { createStringAiProvider } = await import('../src/provider.js');
  const { config } = await import('./helpers/provider-fixture.js');
  const active = createStringAiProvider(config('https://example.invalid/v1'));
  const handlers: Function[] = []; const notices: string[] = [];
  extension({ on: (name: string, fn: Function) => { if (name === 'session_start') handlers.push(fn); },
    registerCommand() {}, registerProvider() { assert.fail('不得覆盖'); }, setModel() { assert.fail('不得切模'); },
  } as unknown as ExtensionAPI);
  assert.throws(() => handlers[0]({}, { modelRegistry: { getRegisteredNativeProvider: () => active },
    ui: { notify: (s: string) => notices.push(s) } }), /冲突/);
  assert.match(notices[0], /未覆盖/);
});
