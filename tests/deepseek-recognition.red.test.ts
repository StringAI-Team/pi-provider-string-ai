import assert from 'node:assert/strict';
import test from 'node:test';
import { getBuiltinModels } from '@earendil-works/pi-ai/providers/all';
import { createStringAiProvider } from '../src/provider.js';
import { parseConfig } from '../src/config.js';
import { fixture, refreshContext } from './helpers/provider-fixture.js';

test('String DeepSeek 精确 ID 使用 Responses 而不是 Pi Chat Completions 模板', async () => {
  const reference = getBuiltinModels('deepseek').find((model) => model.id === 'deepseek-v4-pro');
  assert.equal(reference?.api, 'openai-completions');
  const f = await fixture();
  try {
    const provider = createStringAiProvider(parseConfig({ version: 1, allowInsecureLocalhost: true }));
    f.state.data = [{ id: reference!.id }];
    await provider.refreshModels!(refreshContext('fixture-deepseek', { baseUrl: f.baseUrl }).context);
    assert.deepEqual(provider.getModels().map((model) => model.id), [reference!.id]);
    assert.equal(provider.getModels()[0]?.api, 'openai-responses');
  } finally {
    await f.close();
  }
});
