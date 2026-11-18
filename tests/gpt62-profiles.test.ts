import assert from 'node:assert/strict';
import test from 'node:test';
import { getSupportedThinkingLevels } from '@earendil-works/pi-ai';
import { parseConfig } from '../src/config.js';
import { getBundledModelProfiles, getModelCoverageGaps } from '../src/model-profiles.js';
import { resolveModelCatalog } from '../src/model-registry.js';

const ids = ['gpt-6.2-astra', 'gpt-6.2-sol'];
const defaults = parseConfig({ version: 1, autoDiscoverModels: false });
const endpoint = 'https://example.invalid/gateway/v1';

for (const id of ids) test(`${id} resolves without static or online host metadata`, () => {
  const result = resolveModelCatalog([{ id }], defaults, endpoint, () => []);
  assert.equal(result.models.length, 1);
  const model = result.models[0];
  assert.deepEqual(result.diagnostics.entries, [{ id, source: 'plugin-reference' }]);
  assert.equal(model.api, 'openai-responses');
  assert.equal(model.provider, 'string-ai');
  assert.equal(model.baseUrl, endpoint);
  assert.equal(model.contextWindow, 272_000);
  assert.equal(model.maxTokens, 128_000);
  assert.deepEqual(model.input, ['text', 'image']);
  assert.deepEqual(getSupportedThinkingLevels(model), ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.equal(model.thinkingLevelMap?.off, null);
  assert.equal(model.thinkingLevelMap?.minimal, null);
  assert.equal(model.inputLimits?.images?.maxPerRequest, 1500);
  for (const field of ['headers', 'fallbacks', 'compat', 'promptCache', 'upstream', 'evidence'])
    assert.equal(Object.hasOwn(model, field), false, field);
  assert.equal(Object.hasOwn(model.cost, 'tiers'), false);
  assert.equal(Object.hasOwn(getModelCoverageGaps(), id), false);
  const entry = getBundledModelProfiles().find(item => item.profile.id === id)!;
  assert.equal(entry.source, 'plugin-reference');
  assert.ok(entry.upstream && 'url' in entry.upstream);
  assert.equal(entry.upstream.url, 'https://pi.dev/api/models/providers/openai?types=chat,image,classifier');
  assert.equal(entry.upstream.integrity, 'sha256-03c4476c3432d759602d558b632622e1a73c84df4e84d38cad4db15154aa5b9d');
});

test('GPT 6.2 profiles preserve authorization, exact IDs and reference opt-outs', () => {
  assert.deepEqual(resolveModelCatalog([], defaults, endpoint, () => []).models, []);
  assert.deepEqual(resolveModelCatalog(ids.map(id => ({ id: `${id}-alias` })), defaults, endpoint, () => []).models, []);
  for (const raw of [{ models: [] }, { useBuiltinModels: false }, { baseUrl: endpoint }]) {
    const result = resolveModelCatalog(ids.map(id => ({ id })), parseConfig({ version: 1, ...raw }), endpoint, () => []);
    assert.deepEqual(result.models, []);
    assert.ok(result.diagnostics.entries.every(item => item.reason === 'reference_disabled'));
  }
});

test('GPT 6.2 pins override host drift while explicit profiles retain priority', () => {
  for (const id of ids) {
    const pinned = getBundledModelProfiles().find(item => item.profile.id === id);
    assert.ok(pinned);
    const hostModel = { ...pinned.profile, api: 'openai-responses' as const, provider: 'openai',
      baseUrl: 'https://api.openai.com/v1', contextWindow: 12 };
    const lookup = () => [hostModel];
    assert.equal(resolveModelCatalog([{ id }], defaults, endpoint, lookup).models[0].contextWindow, 272_000);
    const custom = { ...pinned.profile, contextWindow: 32_000, maxTokens: 4096 };
    const result = resolveModelCatalog([{ id }], { ...defaults, models: [custom] }, endpoint, lookup);
    assert.equal(result.models[0].contextWindow, 32_000);
    assert.deepEqual(result.diagnostics.entries, [{ id, source: 'config' }]);
  }
});
