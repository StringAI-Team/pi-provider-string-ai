import assert from 'node:assert/strict';
import test from 'node:test';
import { getSupportedThinkingLevels } from '@earendil-works/pi-ai';
import { parseConfig } from '../src/config.js';
import { getBundledModelProfiles } from '../src/model-profiles.js';
import { resolveModelCatalog } from '../src/model-registry.js';
import { createStringAiProvider } from '../src/provider.js';
import { fixture } from './helpers/provider-fixture.js';
import { protocolEvents } from './helpers/multi-protocol-server.js';

const ids = ['gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6.1-terra', 'glm-5.2', 'glm-5.3', 'glm-5.3-flash', 'kimi-k3', 'kimi-k3.1-pro',
  'gemini-3.6-flash', 'gemini-3.7-flash', 'gemini-3.8-flash', 'gemini-4-argon', 'gemini-4-carbon', 'gemini-4-hydrogen'];
// Strict mode still requires exact capability profiles; automatic mode has separate coverage.
const defaults = parseConfig({ version: 1, autoDiscoverModels: false });
const endpoint = 'https://example.invalid/prefix/v1';
const image = { type: 'image', mimeType: 'image/png',
  data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=' } as const;

test('verified exact family profiles work independently of host catalog age', () => {
  const result = resolveModelCatalog(ids.map(id => ({ id })), defaults, endpoint, () => []);
  assert.deepEqual(result.models.map(m => m.id), ids);
  assert.ok(result.diagnostics.entries.every(e => e.source === 'plugin-reference'));
  for (const model of result.models) {
    assert.equal(model.baseUrl, endpoint);
    assert.equal(model.provider, 'string-ai');
    for (const field of ['headers', 'fallbacks', 'promptCache', 'upstream', 'evidence'])
      assert.equal(Object.hasOwn(model, field), false);
  }
  const entries = getBundledModelProfiles().filter(e => ids.includes(e.profile.id));
  assert.equal(entries.length, ids.length);
  for (const e of entries) {
    if (e.upstream?.package) {
      assert.equal(e.upstream.version, '1.5.2');
      assert.match(e.upstream.integrity, /^sha512-/);
    } else {
      assert.ok(e.upstream && 'url' in e.upstream);
      assert.equal(e.upstream.url, `https://pi.dev/api/models/providers/${e.referenceProvider}?types=chat,image,classifier`);
      assert.match(e.upstream.integrity, /^sha256-[a-f0-9]{64}$/);
    }
  }
});

test('family metadata does not expand authorization, aliases, or reference opt-outs', () => {
  assert.deepEqual(resolveModelCatalog([], defaults, endpoint).models, []);
  const aliases = ids.flatMap(id => [{ id: id.toUpperCase() }, { id: `${id}-unknown` }]);
  assert.deepEqual(resolveModelCatalog(aliases, defaults, endpoint, () => []).models, []);
  const disabled = resolveModelCatalog(ids.map(id => ({ id })),
    parseConfig({ version: 1, useBuiltinModels: false }), endpoint, () => []);
  assert.ok(disabled.diagnostics.entries.every(e => e.reason === 'reference_disabled'));
  const openaiOnly = resolveModelCatalog(ids.map(id => ({ id })),
    parseConfig({ version: 1, useBuiltinOpenAIModels: true }), endpoint, () => []);
  assert.deepEqual(openaiOnly.models.map(m => m.id), ['gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6.1-terra']);
});

test('known evidence gaps are explicit and cannot be filled by similar model names', () => {
  const pending = ['grok-4.7-fast', 'grok-4.7-build-fast',
    'glm-5.3-flashx'];
  const result = resolveModelCatalog([...pending, 'jev-latest'].map(id => ({ id })), defaults, endpoint, () => []);
  assert.deepEqual(result.models, []);
  assert.deepEqual(result.diagnostics.entries.map(e => e.reason),
    [...pending.map(() => 'unverified_capabilities'), 'unsupported_type']);
});

test('completion compatibility accepts only reviewed fields and values', () => {
  const profile = getBundledModelProfiles().find(e => e.profile.id === 'glm-5.3')!.profile;
  assert.deepEqual(parseConfig({ version: 1, models: [profile] }).models, [profile]);
  for (const compat of [{ supportsStore: true }, { thinkingFormat: 'openrouter' }, { zaiToolStream: false },
    { supportsStrictMode: 'true' }, { supportsReasoningEffort: null }, { maxTokensField: 'tokens' },
    { sendSessionAffinityHeaders: true }, { openRouterRouting: { allow_fallbacks: true } }]) {
    assert.throws(() => parseConfig({ version: 1, models: [{ ...profile, compat }] }), /配置无效/);
  }
});

test('explicit profiles override every family without widening catalog permissions', () => {
  for (const id of ids) {
    const bundled = getBundledModelProfiles().find(e => e.profile.id === id)!.profile;
    const override = { ...bundled, name: 'Explicit fixture', maxTokens: 1024 };
    const config = parseConfig({ version: 1, models: [override], useBuiltinModels: false });
    const resolved = resolveModelCatalog([{ id }], config, endpoint, () => []);
    assert.equal(resolved.models[0].name, override.name);
    assert.equal(resolved.models[0].maxTokens, 1024);
    assert.equal(resolved.diagnostics.entries[0].source, 'config');
    assert.deepEqual(resolveModelCatalog([], config, endpoint, () => []).models, []);
  }
});

for (const id of ids) test(`every advertised thinking level serializes for ${id}`, async () => {
  const f = await fixture();
  try {
    const provider = createStringAiProvider(parseConfig({ version: 1, baseUrl: f.baseUrl,
      allowInsecureLocalhost: true, useBuiltinModels: true }));
    f.models.setProvider(provider); f.state.data = [{ id }];
    await f.setKey('fixture-levels'); await f.models.refresh();
    const model = (await f.models.getAvailable())[0];
    const api = model.api as 'openai-responses' | 'openai-completions';
    for (const level of getSupportedThinkingLevels(model)) {
      let calls = 0;
      const result = await f.models.completeSimple(model, { messages: [] }, {
        reasoning: level === 'off' ? undefined : level, maxTokens: 1024,
        fetch: async (_input, init) => {
          calls++;
          const body = JSON.parse(String(init?.body));
          const expected = model.thinkingLevelMap?.[level] ?? level;
          if (api === 'openai-responses') assert.equal(body.reasoning.effort, expected);
          else if (id.startsWith('glm-') && level === 'off') {
            assert.equal(body.thinking.type, 'disabled');
            assert.equal(body.reasoning_effort, undefined);
          } else assert.equal(body.reasoning_effort, expected);
          return new Response(protocolEvents(api, id, false).map(event => `data: ${JSON.stringify(event)}\n\n`).join('') +
            (api === 'openai-completions' ? 'data: [DONE]\n\n' : ''), { headers: { 'content-type': 'text/event-stream' } });
        },
      });
      assert.equal(result.stopReason, 'stop', `${id}/${level}: ${result.errorMessage}`);
      assert.equal(calls, 1);
    }
  } finally { await f.close(); }
});

for (const id of ids) test(`verified ${id} reasoning and tool continuation through Pi 1.4 adapter`, async () => {
  const f = await fixture();
  try {
    const provider = createStringAiProvider(parseConfig({ version: 1, baseUrl: f.baseUrl,
      allowInsecureLocalhost: true, useBuiltinModels: true }));
    f.models.setProvider(provider); f.state.data = [{ id }];
    await f.setKey('fixture-family'); await f.models.refresh();
    const model = (await f.models.getAvailable())[0];
    assert.ok(model, `missing profile: ${id}`);
    const api = model.api as 'openai-responses' | 'openai-completions';
    let round = 0;
    const bodies: any[] = [];
    const transport: typeof fetch = async (input, init) => {
      assert.equal(new URL(String(input)).pathname, api === 'openai-responses' ? '/v1/responses' : '/v1/chat/completions');
      assert.equal(init?.redirect, 'error');
      assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer fixture-family');
      const body = JSON.parse(String(init?.body)); bodies.push(body);
      assert.equal(body.model, id); assert.equal(body.stream, true);
      if (model.input.includes('image')) assert.ok(JSON.stringify(body).includes(`data:image/png;base64,${image.data}`));
      if (api === 'openai-responses') {
        assert.equal(body.store, false); assert.equal(body.reasoning.effort, 'high');
      } else {
        assert.equal(body.store, undefined); assert.equal(body.max_tokens, 1024);
        assert.equal(body.max_completion_tokens, undefined); assert.equal(body.reasoning_effort, 'high');
        assert.equal(body.messages[0].role, 'system');
        if (id.startsWith('glm-')) {
          assert.deepEqual(body.thinking, { type: 'enabled', clear_thinking: false });
          assert.equal(body.tool_stream, true);
        } else {
          assert.equal(body.thinking, undefined); assert.equal(body.tool_stream, undefined);
          assert.equal(Object.hasOwn(body.tools[0].function, 'strict'), false);
        }
      }
      const events = protocolEvents(api, id, round++ === 0);
      if (api === 'openai-completions' && round === 1) events[0].choices[0].delta.reasoning_content = 'fixture-reasoning';
      return new Response(events.map(e => `data: ${JSON.stringify(e)}\n\n`).join('') +
        (api === 'openai-completions' ? 'data: [DONE]\n\n' : ''), { headers: { 'content-type': 'text/event-stream' } });
    };
    const content = model.input.includes('image') ? [{ type: 'text', text: 'read' }, image] : 'read';
    const context: any = { systemPrompt: 'fixture system', messages: [{ role: 'user', content, timestamp: 1 }],
      tools: [{ name: 'read', description: 'fixture', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } }] };
    const options = { reasoning: 'high' as const, maxTokens: 1024, fetch: transport };
    const first = await f.models.completeSimple(model, context, options);
    assert.equal(first.stopReason, 'toolUse', first.errorMessage);
    context.messages.push(first, { role: 'toolResult', toolCallId: 'call_read', toolName: 'read',
      content: [{ type: 'text', text: 'fixture-file-content' }], isError: false, timestamp: 2 });
    const second = await f.models.completeSimple(model, context, options);
    assert.equal(second.stopReason, 'stop', second.errorMessage); assert.equal(round, 2);
    assert.ok(JSON.stringify(bodies[1]).includes('fixture-file-content'));
    if (id.startsWith('kimi-') || id.startsWith('glm-'))
      assert.equal(bodies[1].messages.find((m: any) => m.role === 'assistant').reasoning_content, 'fixture-reasoning');
    await f.setKey('fixture-family-next'); await f.models.refresh({ allowNetwork: false });
    const rejected = await f.models.completeSimple(model, context, options);
    assert.equal(rejected.stopReason, 'error'); assert.equal(round, 2);
  } finally { await f.close(); }
});
