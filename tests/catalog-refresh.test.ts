import assert from 'node:assert/strict';
import test from 'node:test';
import { registerCatalogRefresh } from '../src/catalog-refresh.js';

function setup(t: import('node:test').TestContext) {
  const old = process.env.PI_OFFLINE; delete process.env.PI_OFFLINE;
  t.after(() => { if (old === undefined) delete process.env.PI_OFFLINE; else process.env.PI_OFFLINE = old; });
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1_000_000 });
  const status: any = { checkedAt: undefined };
  const calls: any[] = [], notices: string[] = [];
  const state = { configured: true, busy: false, messages: false, error: false, rejected: false };
  let release: (() => void) | undefined;
  let hold = false;
  const provider = { id: 'string-ai', getStatus: () => status, setAccountEndpoint() {}, onCatalogReady() {}, account: {} };
  const registry = { getRegisteredNativeProvider: () => provider, getProviderAuthStatus: () => ({ configured: state.configured }),
    getProviderAuth: async () => state.configured ? { auth: { apiKey: 'fixture' } } : undefined,
    refresh: async (options: any) => {
      calls.push(options);
      if (hold) await new Promise<void>(resolve => { release = resolve; });
      if (state.rejected) throw new Error('secret remote detail');
      status.checkedAt = Date.now();
      return { errors: state.error ? new Map([['string-ai', new Error('secret')]]) : new Map() };
    } };
  const instances: { handlers: Map<string, Function>; context: any }[] = [];
  function instance() {
    const handlers = new Map<string, Function>();
    registerCatalogRefresh({ on: (event: string, handler: Function) => handlers.set(event, handler) } as any);
    const context = { modelRegistry: registry, isIdle: () => !state.busy, hasPendingMessages: () => state.messages,
      ui: { notify: (message: string) => notices.push(message) } };
    const result = { handlers, context }; instances.push(result); return result;
  }
  t.after(() => { for (const { handlers } of instances) handlers.get('session_shutdown')?.({}, {}); release?.(); });
  return { status, calls, notices, state, instance, hold: () => { hold = true; }, release: () => release?.() };
}
const settle = async () => { for (let n = 0; n < 6; n++) await Promise.resolve(); };

test('catalog sync confirms at startup and refreshes after five minutes while idle', async t => {
  const f = setup(t), a = f.instance();
  await a.handlers.get('session_start')!({}, a.context);
  assert.equal(f.calls.length, 1); assert.equal(f.calls[0].force, true);
  assert.equal(f.calls[0].allowNetwork, undefined, 'respect host network policy');
  assert.equal(f.calls[0].providers, undefined, 'preserve full registry filtering');
  t.mock.timers.tick(299999); await settle(); assert.equal(f.calls.length, 1);
  t.mock.timers.tick(1); await settle(); assert.equal(f.calls.length, 2);
  a.handlers.get('session_shutdown')!();
  assert.equal(f.calls[1].signal.aborted, true);
  t.mock.timers.tick(300000); await settle(); assert.equal(f.calls.length, 2);
});

test('one runtime merges startup requests and closing one session preserves the other', async t => {
  const f = setup(t); f.hold(); const a = f.instance(), b = f.instance();
  b.context.modelRegistry = { ...b.context.modelRegistry }; // Real sessions have distinct facades over one provider.
  const pa = a.handlers.get('session_start')!({}, a.context);
  const pb = b.handlers.get('session_start')!({}, b.context);
  assert.equal(f.calls.length, 1);
  a.handlers.get('session_shutdown')!(); assert.equal(f.calls[0].signal.aborted, false);
  f.release(); await Promise.all([pa, pb]);
  b.handlers.get('session_shutdown')!(); assert.equal(f.calls[0].signal.aborted, true);
});

test('offline, missing credentials, busy state and authentication revocation suppress automatic requests', async t => {
  const f = setup(t), a = f.instance(); process.env.PI_OFFLINE = '';
  await a.handlers.get('session_start')!({}, a.context); assert.equal(f.calls.length, 0);
  delete process.env.PI_OFFLINE; f.state.configured = false;
  t.mock.timers.tick(300000); await settle(); assert.equal(f.calls.length, 0);
  f.state.configured = true; f.state.busy = true;
  t.mock.timers.tick(300000); await settle(); assert.equal(f.calls.length, 0);
  f.state.busy = false; f.state.messages = true;
  t.mock.timers.tick(300000); await settle(); assert.equal(f.calls.length, 0);
  f.state.messages = false;
  for (const code of ['auth', 'permission']) { f.status.lastError = { code };
    t.mock.timers.tick(300000); await settle(); assert.equal(f.calls.length, 0); }
});

test('refresh failures remain visible without leaking remote errors or throwing into session startup', async t => {
  const f = setup(t), a = f.instance(); f.state.error = true;
  await a.handlers.get('session_start')!({}, a.context); assert.equal(f.notices.length, 1);
  f.state.rejected = true; t.mock.timers.tick(300000); await settle();
  assert.equal(f.notices.length, 2); assert.doesNotMatch(f.notices.join(''), /secret/);
});
