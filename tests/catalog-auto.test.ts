import assert from 'node:assert/strict';
import test from 'node:test';
import { parseCatalog, CatalogError } from '../src/catalog.js';
import { parseConfig } from '../src/config.js';
import { resolveModelCatalog } from '../src/model-registry.js';
import { formatModelDiagnostics } from '../src/model-diagnostics.js';
import { createStringAiProvider } from '../src/provider.js';
import { fixture, refreshContext } from './helpers/provider-fixture.js';
import { protocolEvents } from './helpers/multi-protocol-server.js';

const defaults = parseConfig({ version: 1 });
const endpoint = 'https://example.invalid/v1';
const resolve = (data: unknown[]) => resolveModelCatalog(parseCatalog({ data }), defaults, endpoint, () => []);

test('default official endpoint admits new Key catalog IDs without Pi profiles', () => {
  assert.equal(defaults.autoDiscoverModels, true);
  const ids = ['brand-new-chat', 'grok-4.7-fast', 'grok-4.7-build-fast', 'glm-5.3-flashx', 'codex-auto-review'];
  const result = resolve(ids.map(id => ({ id })));
  assert.deepEqual(result.models.map(m => m.id), ids);
  assert.ok(result.diagnostics.entries.every(entry => entry.source === 'key-catalog'));
  for (const model of result.models) {
    assert.equal(model.api, 'openai-completions');
    assert.equal(model.provider, 'string-ai');
    assert.equal(model.baseUrl, endpoint);
    assert.equal(model.contextWindow, 32_768);
    assert.equal(model.maxTokens, 4096);
    assert.equal(model.reasoning, false);
    assert.deepEqual(model.input, ['text']);
    assert.equal(model.cost.input, 0);
  }
  assert.match(formatModelDiagnostics(result.diagnostics, false), /Key目录自动接入.*保守客户端默认.*不代表免费/);
  assert.deepEqual(resolve([]).models, []);
});

test('explicit configuration and opt-outs are not silently broadened', () => {
  for (const raw of [{ models: [] }, { autoDiscoverModels: false }, { useBuiltinModels: false },
    { useBuiltinOpenAIModels: true }, { baseUrl: endpoint }]) {
    const config = parseConfig({ version: 1, ...raw });
    assert.equal(config.autoDiscoverModels, false);
    assert.deepEqual(resolveModelCatalog([{ id: 'new' }], config, endpoint, () => []).models, []);
  }
  for (const value of [null, 0, 'true', {}, []]) assert.throws(() => parseConfig({ version: 1, autoDiscoverModels: value }));
  assert.equal(parseConfig({ version: 1, baseUrl: endpoint, autoDiscoverModels: true }).autoDiscoverModels, true);
});

test('catalog capabilities are validated but remote destinations and credentials never survive', () => {
  const input = { id: 'declared', api: 'openai-responses', type: 'chat', context_window: 64000,
    max_output_tokens: 8192, input_modalities: ['text', 'image'], reasoning: true,
    thinkingLevelMap: { off: null, low: 'low', high: 'high' },
    baseUrl: 'https://attacker.invalid', headers: { authorization: 'secret' }, cost: { input: 999 },
    compat: { supportsStore: true }, display_name: 'Declared model' };
  const model = resolve([input]).models[0];
  assert.equal(model.baseUrl, endpoint); assert.equal(model.api, input.api);
  assert.equal(model.contextWindow, 64000); assert.equal(model.maxTokens, 8192);
  assert.equal(model.name, 'Declared model'); assert.deepEqual(model.input, ['text', 'image']);
  assert.equal(model.cost.input, 0); assert.equal(model.headers, undefined);
  assert.equal(model.compat, undefined); assert.equal(model.thinkingLevelMap?.off, null);
  assert.doesNotMatch(JSON.stringify(parseCatalog({ data: [input] })), /attacker|secret|supportsStore|999/);
  for (const extra of [{ context_window: -1 }, { max_output_tokens: '1000' }, { reasoning: 'yes' },
    { input_modalities: ['text', 5] }, { thinkingLevelMap: { high: 'secret value' } },
    { api: 'https://evil.invalid' }, { type: 'bad type' }, { contextWindow: 5, maxTokens: 10 }]) {
    assert.throws(() => parseCatalog({ data: [{ id: 'bad', ...extra }] }), CatalogError);
  }
});

test('declared nonchat models and unsupported protocols stay outside chat selection', () => {
  const data = [
    { id: 'image-new', type: 'image' }, { id: 'video-new', type: 'video' }, { id: 'classify-new', type: 'classifier' },
    { id: 'unknown-api', type: 'chat', api: 'not-supported' },
    ...['gpt-image-2.6-flare', 'nano-banana-pro', 'gemini-3.1-flash-image', 'jev-latest', 'sora-3', 'text-embedding-new'].map(id => ({ id, type: 'model' })),
  ];
  const result = resolve(data); assert.equal(result.models.length, 0);
  assert.equal(result.diagnostics.entries.find(e => e.id === 'unknown-api')?.reason, 'unsupported_api');
  assert.ok(result.diagnostics.entries.filter(e => e.id !== 'unknown-api').every(e => e.reason === 'unsupported_type'));
  assert.equal(resolve([{ id: 'nano-banana-custom-chat', type: 'chat' }]).models.length, 1);
});

test('catalog display labels are bounded and cannot inject terminal formatting', () => {
  const id = `new${String.fromCharCode(0x202e)}-model`;
  const result = resolve([{ id, display_name: 'x'.repeat(2000) + String.fromCharCode(0x202e) }]);
  assert.equal(result.models[0].id, id);
  assert.equal(result.models[0].name.length, 256);
  assert.equal(result.models[0].name.includes(String.fromCharCode(0x202e)), false);
});

for (const api of ['openai-completions', 'openai-responses', 'anthropic-messages'] as const) {
  test(`new catalog model streams and continues tools over declared ${api}`, async () => {
    const f = await fixture();
    try {
      const provider = createStringAiProvider(parseConfig({ version: 1, baseUrl: f.baseUrl,
        allowInsecureLocalhost: true, autoDiscoverModels: true }));
      f.models.setProvider(provider);
      f.state.handler = (_req, res) => { res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'new-fixture', type: 'chat', api }] })); };
      await f.setKey('fixture-key'); await f.models.refresh();
      const model = (await f.models.getAvailable())[0]; assert.equal(model.id, 'new-fixture');
      assert.equal(provider.getStatus().catalogModelCount, 1);
      const context: any = { messages: [{ role: 'user', content: 'read', timestamp: 1 }],
        tools: [{ name: 'read', description: 'fixture', parameters: { type: 'object', properties: {} } }] };
      let round = 0;
      const fetcher: typeof fetch = async (url, init) => {
        assert.equal(new URL(String(url)).pathname, api === 'openai-completions' ? '/v1/chat/completions' : api === 'openai-responses' ? '/v1/responses' : '/v1/messages');
        assert.equal(new Headers(init?.headers).get('authorization') ?? new Headers(init?.headers).get('x-api-key'), api === 'anthropic-messages' ? 'fixture-key' : 'Bearer fixture-key');
        const body = JSON.parse(String(init?.body)); assert.equal(body.model, 'new-fixture'); assert.equal(body.stream, true);
        assert.equal(init?.redirect, 'error');
        const events = protocolEvents(api, model.id, round++ === 0);
        return new Response(events.map(e => `${api === 'anthropic-messages' ? `event: ${(e as any).type}\n` : ''}data: ${JSON.stringify(e)}\n\n`).join('')
          + (api === 'openai-completions' ? 'data: [DONE]\n\n' : ''), { headers: { 'content-type': 'text/event-stream' } });
      };
      const first = await f.models.completeSimple(model, context, { fetch: fetcher });
      assert.equal(first.stopReason, 'toolUse', first.errorMessage);
      const tool = first.content.find(c => c.type === 'toolCall')!; assert.equal(tool.type, 'toolCall');
      context.messages.push(first, { role: 'toolResult', toolCallId: tool.id, toolName: tool.name, content: [{ type: 'text', text: 'ok' }], isError: false, timestamp: 2 });
      const second = await f.models.completeSimple(model, context, { fetch: fetcher });
      assert.equal(second.stopReason, 'stop', second.errorMessage); assert.equal(round, 2);
    } finally { await f.close(); }
  });
}

test('automatic catalogs replace removed models and cannot cross Key or revocation boundaries', async () => {
  const f = await fixture();
  try {
    const provider = createStringAiProvider(parseConfig({ version: 1, baseUrl: f.baseUrl, allowInsecureLocalhost: true, autoDiscoverModels: true }));
    f.models.setProvider(provider); f.state.data = [{ id: 'key-a-model' }];
    await f.setKey('a'); await f.models.refresh(); const old = provider.getModels()[0];
    f.state.data = [{ id: 'key-a-new-model' }]; await f.models.refresh();
    assert.deepEqual(provider.getModels().map(m => m.id), ['key-a-new-model']);
    assert.throws(() => provider.validateRequest(old, { apiKey: 'a' }));
    f.state.data = [{ id: 'key-b-model' }]; await f.setKey('b'); await f.models.refresh();
    assert.deepEqual(provider.getModels().map(m => m.id), ['key-b-model']);
    f.state.status = 401; await provider.refreshModels!(refreshContext('b').context).catch(() => {});
    assert.deepEqual(provider.getModels(), []); assert.equal(provider.getModelDiagnostics(), undefined);
  } finally { await f.close(); }
});
