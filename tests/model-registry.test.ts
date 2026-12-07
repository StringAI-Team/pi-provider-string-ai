import assert from 'node:assert/strict';
import test from 'node:test';
import type { Api, Model } from '@earendil-works/pi-ai';
import { getBuiltinModels } from '@earendil-works/pi-ai/providers/all';
import { parseConfig } from '../src/config.js';
import { getBundledModelProfiles, MODEL_REGISTRY_VERSION } from '../src/model-profiles.js';
import { modelRegistryFingerprint, resolveModelCatalog } from '../src/model-registry.js';
import { formatModelDiagnostics } from '../src/model-diagnostics.js';
import { createStringAiProvider } from '../src/provider.js';
import { fixture, profile, refreshContext } from './helpers/provider-fixture.js';
import { protocolEvents } from './helpers/multi-protocol-server.js';

const id = 'claude-fable-5-2';
const defaults = parseConfig({ version: 1, autoDiscoverModels: false });
const endpoint = 'https://example.invalid/prefix/v1';

test('bundled profiles are validated, independently versioned and defensively copied', () => {
  const entries = getBundledModelProfiles();
  assert.equal(new Set(entries.map((entry) => entry.profile.id)).size, entries.length);
  assert.deepEqual(parseConfig({ version: 1, models: entries.map((entry) => entry.profile) }).models,
    entries.map((entry) => entry.profile));
  const fable = entries.find((entry) => entry.profile.id === id)!;
  assert.equal(fable.upstream?.version, '1.5.2');
  assert.match(fable.upstream!.integrity, /^sha512-/);
  fable.profile.cost.input = -1;
  assert.equal(getBundledModelProfiles().find((entry) => entry.profile.id === id)!.profile.cost.input, 8);
});

test('host catalog missing the new ID still resolves the pinned plugin reference', () => {
  const result = resolveModelCatalog([{ id }], defaults, endpoint, () => []);
  const model = result.models[0];
  assert.equal(model.id, id);
  assert.equal(model.api, 'anthropic-messages');
  assert.equal(model.baseUrl, 'https://example.invalid/prefix');
  assert.equal(model.provider, 'string-ai');
  assert.equal(model.name, 'Claude Fable 5.2');
  assert.deepEqual(model.thinkingLevelMap, { off: null, xhigh: 'xhigh', max: 'max' });
  assert.deepEqual(model.compat, { forceAdaptiveThinking: true });
  assert.equal(model.inputLimits?.images?.maxPerRequest, 600);
  for (const field of ['headers', 'promptCache', 'fallbacks', 'evidence', 'upstream'])
    assert.equal(Object.hasOwn(model, field), false);
  assert.deepEqual(result.diagnostics, { registryVersion: MODEL_REGISTRY_VERSION,
    entries: [{ id, source: 'plugin-reference' }] });
});

test('priority is explicit, bundled, then host even when a newer host knows the ID', () => {
  const newer = { ...getBuiltinModels('anthropic')[0], id, name: 'new host', contextWindow: 12 };
  const lookup = () => [newer];
  assert.equal(resolveModelCatalog([{ id }], defaults, endpoint, lookup).models[0].contextWindow, 1_000_000);
  const overridden = resolveModelCatalog([{ id }], { ...defaults, models: [{ ...profile, id }] }, endpoint, lookup);
  assert.equal(overridden.models[0].contextWindow, profile.contextWindow);
  assert.deepEqual(overridden.diagnostics.entries, [{ id, source: 'config' }]);
  assert.equal(resolveModelCatalog([], defaults, endpoint, lookup).models.length, 0);
  assert.equal(resolveModelCatalog([{ id: `${id}-alias` }, { id: id.toUpperCase() }], defaults, endpoint, lookup).models.length, 0);
});

test('reference opt-outs remain effective without changing existing DeepSeek support', () => {
  for (const raw of [{ models: [] }, { useBuiltinModels: false }, { useBuiltinOpenAIModels: true }, { baseUrl: endpoint }]) {
    const result = resolveModelCatalog([{ id }, { id: 'deepseek-v4-pro' }], parseConfig({ version: 1, ...raw }), endpoint);
    assert.deepEqual(result.models.map((model) => model.id), ['deepseek-v4-pro']);
    assert.deepEqual(result.diagnostics.entries, [{ id, reason: 'reference_disabled' },
      { id: 'deepseek-v4-pro', source: 'string-profile' }]);
  }
});

test('unknown, ambiguous, unsupported API and nonchat candidates have distinct diagnostics', () => {
  const reference = getBuiltinModels('anthropic')[0];
  const candidates = [
    { ...reference, id: 'duplicate' },
    { ...reference, id: 'bad-api', api: 'unsupported-fixture' },
    { ...reference, id: 'image-only', type: 'image' },
  ] as Model<Api>[];
  const result = resolveModelCatalog(['missing', 'duplicate', 'bad-api', 'image-only'].map((id) => ({ id })),
    defaults, endpoint, () => candidates);
  assert.deepEqual(result.models, []);
  assert.deepEqual(result.diagnostics.entries.map((entry) => entry.reason),
    ['missing_profile', 'ambiguous_reference', 'unsupported_api', 'unsupported_type']);
});

test('disabled host references are distinguished from missing profiles without enabling them', () => {
  const known = getBuiltinModels('anthropic').find((model) => model.id === 'claude-fable-5-1')!;
  assert.ok(known);
  for (const raw of [{ useBuiltinOpenAIModels: true }, { useBuiltinModels: false }, { models: [] }, { baseUrl: endpoint }]) {
    const catalog = [known.id, 'unknown-review-fixture', known.id.toUpperCase(), `${known.id}-alias`].map((id) => ({ id }));
    const result = resolveModelCatalog(catalog, parseConfig({ version: 1, ...raw }), endpoint);
    assert.deepEqual(result.models, []);
    assert.equal(result.xaiReferenceIds.size, 0);
    assert.deepEqual(result.diagnostics.entries.map((entry) => entry.reason),
      ['reference_disabled', 'missing_profile', 'missing_profile', 'missing_profile']);
  }
  assert.equal(resolveModelCatalog([{ id: known.id }], defaults, endpoint).models.length, 1);
});

test('disabled references never create ambiguity or suppress explicit capability profiles', () => {
  const reference = getBuiltinModels('openai')[0];
  const sharedId = 'shared-reference-fixture';
  const lookup = (source: 'openai' | 'anthropic' | 'xai') => [{ ...reference, id: sharedId, provider: source }];
  const legacy = parseConfig({ version: 1, useBuiltinOpenAIModels: true });
  const result = resolveModelCatalog([{ id: sharedId }], legacy, endpoint, lookup);
  assert.deepEqual(result.diagnostics.entries, [{ id: sharedId, source: 'pi-reference' }]);
  assert.equal(result.models.length, 1);
  assert.equal(result.xaiReferenceIds.size, 0);
  const explicit = resolveModelCatalog([{ id: sharedId }], { ...legacy, useBuiltinOpenAIModels: false,
    models: [{ ...profile, id: sharedId }] }, endpoint, lookup);
  assert.deepEqual(explicit.diagnostics.entries, [{ id: sharedId, source: 'config' }]);
});

test('diagnostic rendering bounds output, prioritizes unknown IDs and escapes terminal controls', () => {
  const entries = Array.from({ length: 25 }, (_, n) => ({ id: `known-${n}`, source: 'config' as const }));
  const hostile = 'unknown\u001b[2J\n\u202e\u2028\u{e0001}';
  const diagnostics = { registryVersion: MODEL_REGISTRY_VERSION,
    entries: [...entries, { id: hostile, reason: 'missing_profile' as const }] };
  const text = formatModelDiagnostics(diagnostics, true);
  assert.match(text, /目录模型 26.*已匹配 25.*未匹配 1/);
  assert.match(text, /目录陈旧/);
  assert.match(text, /还有 6 项/);
  assert.ok(text.indexOf('unknown') < text.indexOf('known-0'));
  assert.equal(text.includes('\u001b'), false);
  assert.equal(text.includes('\u202e'), false);
  assert.equal(text.includes('\u2028'), false);
  assert.match(text, /\\u001b/);
  assert.match(text, /\\udb40\\udc01/);
  const exact = formatModelDiagnostics(diagnostics, false, 'known-24');
  assert.match(exact, /known-24/);
  assert.doesNotMatch(exact, /known-0/);
  assert.doesNotMatch(formatModelDiagnostics(diagnostics, false, 'secret-input'), /secret-input/);
  assert.match(formatModelDiagnostics(undefined, false), /没有已确认/);
});

test('explicit metadata overrides bundled reasoning and input limits at the actual request boundary', async () => {
  const f = await fixture();
  try {
    const custom = { ...getBundledModelProfiles().find((entry) => entry.profile.id === id)!.profile,
      thinkingLevelMap: { off: null, max: 'high' }, inputLimits: { maxRequestBytes: 8192 },
      contextWindow: 32000, maxTokens: 1024 };
    const provider = createStringAiProvider(parseConfig({ version: 1, baseUrl: f.baseUrl,
      allowInsecureLocalhost: true, useBuiltinModels: true, models: [custom] }));
    f.models.setProvider(provider); f.state.data = [{ id }];
    await f.setKey('fixture-explicit'); await f.models.refresh();
    const model = (await f.models.getAvailable())[0];
    assert.deepEqual(model.inputLimits, { maxRequestBytes: 8192 });
    assert.deepEqual(provider.getModelDiagnostics()?.entries, [{ id, source: 'config' }]);
    let sent = 0;
    const result = await f.models.completeSimple(model, { messages: [] }, {
      reasoning: 'max', fetch: async (input, init) => {
        sent++;
        assert.equal(new URL(String(input)).pathname, '/v1/messages');
        const body = JSON.parse(String(init?.body));
        assert.equal(body.output_config.effort, 'high');
        assert.equal(body.max_tokens, 1024);
        assert.equal(body.fallbacks, undefined);
        return new Response(protocolEvents('anthropic-messages', id, false).map((event) =>
          `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''),
        { headers: { 'content-type': 'text/event-stream' } });
      },
    });
    assert.equal(result.stopReason, 'stop', result.errorMessage);
    assert.equal(sent, 1);
  } finally { await f.close(); }
});

test('provider statistics distinguish catalog size and all four capability sources', async () => {
  const f = await fixture();
  try {
    const native = getBuiltinModels('openai')[0];
    const provider = createStringAiProvider({ ...defaults, baseUrl: f.baseUrl, allowInsecureLocalhost: true, models: [profile] });
    f.state.data = [profile.id, id, 'deepseek-v4-pro', native.id, 'unprofiled-fixture'].map((id) => ({ id }));
    await provider.refreshModels!(refreshContext().context);
    const status = provider.getStatus();
    assert.equal(status.catalogCount, 5); assert.equal(status.modelCount, 4); assert.equal(status.unknownCount, 1);
    assert.equal(status.explicitModelCount, 1); assert.equal(status.stringProfileModelCount, 1);
    assert.equal(status.pluginReferenceModelCount, 1); assert.equal(status.referenceModelCount, 1);
    const diagnostics = provider.getModelDiagnostics()!;
    diagnostics.entries.length = 0;
    assert.equal(provider.getModelDiagnostics()!.entries.length, 5);
    assert.equal(provider.canReuse({ ...defaults, baseUrl: f.baseUrl, allowInsecureLocalhost: true, models: [profile] },
      false, createStringAiProvider.toString(), undefined, modelRegistryFingerprint() + 'changed'), false);
  } finally { await f.close(); }
});

for (const action of ['key', 'endpoint', '401', '403', 'account401', 'deactivate'] as const) {
  test(`diagnostics cannot survive identity invalidation: ${action}`, async () => {
    const f = await fixture();
    try {
      f.state.data = [{ id: profile.id }, { id: 'unknown-fixture' }];
      await f.setKey('fixture-diagnostics'); await f.models.refresh();
      assert.equal(f.provider.getModelDiagnostics()?.entries.length, 2);
      if (action === 'key') {
        await f.setKey('fixture-new'); await f.models.refresh({ allowNetwork: false });
      } else if (action === 'endpoint') f.provider.setAccountEndpoint('https://example.invalid/v1');
      else if (action === 'deactivate') f.provider.deactivate();
      else if (action === 'account401') {
        await f.provider.account.refresh([profile.id], async () => new Response('{}', { status: 401 }));
      } else { f.state.status = Number(action); await f.models.refresh(); }
      assert.equal(f.provider.getModelDiagnostics(), undefined);
      assert.equal(f.provider.getStatus().catalogCount, undefined);
      assert.equal(f.provider.getStatus().unknownCount, 0);
    } finally { await f.close(); }
  });
}

test('transient refresh failure keeps stale diagnostics, rejected publication cannot replace them', async () => {
  const f = await fixture();
  try {
    f.state.data = [{ id: profile.id }, { id: 'old-unknown' }];
    await f.provider.refreshModels!(refreshContext().context);
    const original = f.provider.getModelDiagnostics();
    f.state.status = 503;
    await assert.rejects(f.provider.refreshModels!(refreshContext().context));
    assert.equal(f.provider.getStatus().stale, true);
    assert.deepEqual(f.provider.getModelDiagnostics(), original);
    f.state.status = 200; f.state.data = [{ id: 'replacement-unknown' }];
    let publications = 0;
    await f.provider.refreshModels!(refreshContext('fixture-key-a', {
      publish: async (publication) => { if (++publications > 1) return false; publication.update?.(); return true; },
    }).context);
    assert.deepEqual(f.provider.getModelDiagnostics(), original);
    f.state.data = [];
    await f.provider.refreshModels!(refreshContext().context);
    assert.deepEqual(f.provider.getModelDiagnostics()?.entries, []);
    assert.equal(f.provider.getStatus().catalogCount, 0);
  } finally { await f.close(); }
});

for (const reasoning of ['xhigh', 'max'] as const) {
  test(`pinned Fable reference streams through installed adapter with ${reasoning} and no fallbacks`, async () => {
    const f = await fixture();
    try {
      const provider = createStringAiProvider(parseConfig({ version: 1, baseUrl: f.baseUrl, useBuiltinModels: true, allowInsecureLocalhost: true }));
      f.models.setProvider(provider); f.state.data = [{ id }];
      await f.setKey('fixture-new-reference'); await f.models.refresh();
      const model = (await f.models.getAvailable())[0];
      assert.equal(model.id, id);
      f.state.handler = (_req, res) => {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(protocolEvents('anthropic-messages', id, false).map((event) =>
          `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''));
      };
      const result = await f.models.completeSimple(model, { messages: [] }, { reasoning });
      assert.equal(result.stopReason, 'stop', result.errorMessage);
      assert.deepEqual(f.requests.map((request) => new URL(request.url!, f.baseUrl).pathname), ['/v1/models', '/v1/messages']);
      const body = JSON.parse(f.requests[1].body);
      assert.equal(body.model, id); assert.equal(body.thinking.type, 'adaptive');
      assert.equal(body.output_config.effort, reasoning);
      assert.equal(body.fallbacks, undefined); assert.equal(body.store, undefined);
      f.state.handler = undefined; f.state.data = []; await f.models.refresh();
      const before = f.requests.length;
      const revoked = await f.models.completeSimple(model, { messages: [] });
      assert.equal(revoked.stopReason, 'error'); assert.equal(f.requests.length, before);
    } finally { await f.close(); }
  });
}
