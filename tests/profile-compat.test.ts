import assert from 'node:assert/strict';
import test from 'node:test';
import { parseConfig } from '../src/config.js';
import { createStringAiProvider } from '../src/provider.js';
import { fixture, profile } from './helpers/provider-fixture.js';
import { protocolEvents } from './helpers/multi-protocol-server.js';

test('P2: compat rejects unknown fields, opposite values, and mismatched protocols', () => {
  const invalid = (api: unknown, compat: unknown) =>
    assert.throws(() => parseConfig({ version: 1, models: [{ ...profile, api, compat }] }), /配置无效/);
  for (const api of ['anthropic-messages', 'openai-responses', 'openai-completions']) {
    for (const compat of [null, undefined, false, [], 'false', Object.create({ supportsTemperature: false }),
      { unknown: true }, { headers: { Authorization: 'fixture-only' } }, { fallback: {} },
      { thinkingLevelMap: {} }, { [Symbol('unsupported')]: false }]) invalid(api, compat);
  }
  for (const [api, key, expected] of [
    ['anthropic-messages', 'forceAdaptiveThinking', true],
    ['anthropic-messages', 'supportsTemperature', false],
    ['openai-responses', 'supportsLongCacheRetention', false],
  ] as const) {
    for (const value of [!expected, null, undefined, 0, 1, String(expected), [], {}])
      invalid(api, { [key]: value });
    for (const other of ['anthropic-messages', 'openai-responses', 'openai-completions'])
      if (other !== api) invalid(other, { [key]: expected });
    assert.deepEqual(parseConfig({ version: 1, models: [{ ...profile, api, compat: { [key]: expected } }] }).models[0].compat, { [key]: expected });
  }
  assert.deepEqual(parseConfig({ version: 1, models: [{ ...profile, api: 'openai-completions', compat: {} }] }).models[0].compat, {});
  assert.throws(() => parseConfig({ version: 1, models: [{ ...profile, reasoning: true, thinkingLevelMap: { invalid: 'high' } }] }), /配置无效/);
});

test('P2: omitted declarations retain defaults and never infer from model prefixes', () => {
  for (const id of ['claude-fixture', 'grok-fixture', 'fixture-alias']) {
    const parsed = parseConfig({ version: 1, models: [{ ...profile, id }] }).models[0];
    assert.equal(Object.hasOwn(parsed, 'api'), false);
    assert.equal(Object.hasOwn(parsed, 'compat'), false);
  }
  const restriction = { supportsLongCacheRetention: false };
  assert.deepEqual(parseConfig({ version: 1, models: [{ ...profile, compat: restriction }] }).models[0].compat, restriction);
  for (const compat of [{ forceAdaptiveThinking: true }, { supportsTemperature: false }])
    assert.throws(() => parseConfig({ version: 1, models: [{ ...profile, compat }] }), /配置无效/);
});


for (const api of ['anthropic-messages', 'openai-responses'] as const) {
  test(`P2: explicit ${api} alias preserves only declared compat restrictions`, async () => {
    const compat = api === 'anthropic-messages'
      ? { forceAdaptiveThinking: true, supportsTemperature: false }
      : { supportsLongCacheRetention: false };
    const f = await fixture();
    try {
      const id = 'fixture-explicit-alias';
      const parsed = parseConfig({ version: 1, baseUrl: f.baseUrl, allowInsecureLocalhost: true,
        models: [{ ...profile, id, api, reasoning: true, compat }] });
      assert.deepEqual(parsed.models[0].compat, compat);
      const provider = createStringAiProvider(parsed);
      f.models.setProvider(provider); f.state.data = [{ id }];
      await f.setKey('fixture-declared-compat'); await f.models.refresh();
      const model = (await f.models.getAvailable())[0];
      assert.equal(model.id, id);
      assert.deepEqual(model.compat, compat);
      let callbacks = 0;
      const bodies: Record<string, unknown>[] = [];
      const result = await f.models.completeSimple(model, { messages: [] }, {
        reasoning: 'high', temperature: 0.7, cacheRetention: 'long',
        onPayload: () => { callbacks++; },
        fetch: async (_input, init) => {
          bodies.push(JSON.parse(String(init?.body)));
          const body = protocolEvents(api, id, false).map((event) =>
            `${api === 'anthropic-messages' ? `event: ${event.type}\n` : ''}data: ${JSON.stringify(event)}\n\n`).join('');
          return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
        },
      });
      assert.equal(result.stopReason, 'stop', result.errorMessage);
      assert.equal(callbacks, 1); assert.equal(bodies.length, 1);
      if (api === 'anthropic-messages') {
        assert.equal((bodies[0].thinking as { type: string }).type, 'adaptive');
        assert.equal(Object.hasOwn(bodies[0], 'temperature'), false);
        assert.equal(Object.hasOwn(bodies[0], 'store'), false);
      } else {
        assert.equal(Object.hasOwn(bodies[0], 'prompt_cache_retention'), false);
        assert.equal(bodies[0].store, false);
      }
      assert.equal(f.requests.length, 1);
    } finally { await f.close(); }
  });
}
