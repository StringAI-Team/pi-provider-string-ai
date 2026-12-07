import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createModels, createProvider, envApiKeyAuth, InMemoryCredentialStore, InMemoryModelsStore, type Model, type Api, type StreamOptions } from '@earendil-works/pi-ai';
import { openAIResponsesApi } from '@earendil-works/pi-ai/compat';
import { ModelConfig } from '../node_modules/@earendil-works/pi-coding-agent/dist/core/model-config.js';
import { composeModelProvider } from '../node_modules/@earendil-works/pi-coding-agent/dist/core/provider-composer.js';
import { profile } from './helpers/provider-fixture.js';

const empty = { getProvider: () => undefined } as unknown as ModelConfig;
function setup(id: string, hook?: unknown) {
  const model: Model<'openai-responses'> = { ...profile, id: 'native', provider: id, api: 'openai-responses', baseUrl: 'http://127.0.0.1:12345/v1' };
  const native = openAIResponsesApi();
  const trace: string[] = [];
  const base = createProvider({ id, name: id, baseUrl: model.baseUrl, models: [model], auth: { apiKey: envApiKeyAuth('fixture', ['FIXTURE_KEY']) }, api: {
    stream: (...args) => { trace.push('base-full'); return native.stream(...args); },
    streamSimple: (...args) => { trace.push('base-simple'); return native.streamSimple(...args); },
  } });
  if (hook !== undefined) Object.assign(base, { validateRequest: hook });
  const models = createModels({ credentials: new InMemoryCredentialStore(), modelsStore: new InMemoryModelsStore(), authContext: { env: async () => 'fixture-key', fileExists: async () => false } });
  let fetches = 0;
  const fetch: typeof globalThis.fetch = async (_url, init) => {
    fetches++; trace.push('fetch');
    assert.equal(JSON.parse(String(init?.body)).stream, true);
    return new Response(`data: ${JSON.stringify({ type: 'response.completed', response: { id: 'fixture', status: 'completed', output: [], usage: { input_tokens: 1, output_tokens: 0, total_tokens: 1 } } })}\n\n`, { headers: { 'content-type': 'text/event-stream' } });
  };
  const extension = { api: 'openai-responses' as const, streamSimple: (...args: Parameters<typeof native.streamSimple>) => { trace.push('extension'); return native.streamSimple(...args); } };
  const call = (simple: boolean, selected: Model<Api> = model) => simple ? models.completeSimple(selected, { messages: [] }, { fetch, maxRetries: 0 }) : models.complete(selected, { messages: [] }, { fetch, maxRetries: 0 });
  return { model, base, models, trace, extension, call, sent: () => fetches };
}

for (const simple of [false, true]) {
  for (const kind of ['throw', 'reject', 'malformed-null', 'malformed-number', 'getter-throws'] as const) {
    test(`SEC-01：${simple ? 'simple' : 'full'}${kind}准入失败无任何分发`, async () => {
      const f = setup(`guarded-${kind}`);
      let validations = 0;
      const hook = kind === 'malformed-null' ? null : kind === 'malformed-number' ? 17 : function (this: unknown, model: Model<Api>, options: StreamOptions) {
        validations++; assert.equal(this, f.base); assert.equal(model.id, f.model.id); assert.equal(options.apiKey, 'fixture-key');
        if (kind === 'throw') throw new Error('fixture-denied');
        return Promise.resolve().then(() => { throw new Error('fixture-denied'); });
      };
      Object.assign(f.base, { validateRequest: hook });
      const provider = composeModelProvider(f.base.id, f.base, empty, f.extension);
      if (kind === 'getter-throws') Object.defineProperty(f.base, 'validateRequest', { get() { throw new Error('fixture-denied'); } });
      f.models.setProvider(provider);
      const result = await f.call(simple);
      assert.equal(result.stopReason, 'error');
      assert.match(result.errorMessage ?? '', kind.startsWith('malformed') ? /Invalid provider validateRequest/ : /fixture-denied/);
      assert.deepEqual(f.trace, []);
      assert.equal(f.sent(), 0);
      assert.equal(validations, ['throw', 'reject'].includes(kind) ? 1 : 0);
    });
  }
  test(`SEC-01：${simple ? 'simple' : 'full'}等待异步准入后保留base原生适配器`, async () => {
    const f = setup('async-allow');
    Object.assign(f.base, { validateRequest: async () => { f.trace.push('validate-start'); await new Promise((done) => setImmediate(done)); f.trace.push('validate-end'); } });
    f.models.setProvider(composeModelProvider(f.base.id, f.base, empty, f.extension));
    const result = await f.call(simple);
    assert.equal(result.stopReason, 'stop');
    assert.deepEqual(f.trace, ['validate-start', 'validate-end', simple ? 'base-simple' : 'base-full', 'fetch']);
    assert.equal(f.sent(), 1);
  });
  test(`兼容：${simple ? 'simple' : 'full'}无hook静态Provider新增API保留global fallback`, async () => {
    const f = setup('static-custom');
    // 真实models.json新增另一已注册API，不伪造目录或替换全局适配器。
    const custom = { ...f.model, id: 'custom-chat', api: 'openai-completions' as const };
    assert.ok(process.env.TMPDIR);
    const directory = mkdtempSync(join(process.env.TMPDIR, 'static-model-compat-'));
    const path = join(directory, 'models.json');
    writeFileSync(path, JSON.stringify({ providers: { [f.base.id]: { models: [custom] } } }));
    const modelConfig = await ModelConfig.load(path);
    rmSync(directory, { recursive: true, force: true });
    assert.equal(modelConfig.getError(), undefined);
    const provider = composeModelProvider(f.base.id, f.base, modelConfig, undefined);
    assert.equal((provider as any).validateRequest, undefined);
    f.models.setProvider(provider);
    let fetches = 0;
    const fetch: typeof globalThis.fetch = async () => { fetches++; return new Response('data: {"id":"fixture","choices":[{"index":0,"delta":{"content":"native-ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } }); };
    const result = simple ? await f.models.completeSimple(custom, { messages: [] }, { fetch }) : await f.models.complete(custom, { messages: [] }, { fetch });
    assert.equal(result.stopReason, 'stop');
    assert.deepEqual(result.content, [{ type: 'text', text: 'native-ok' }]);
    assert.equal(fetches, 1);
    assert.deepEqual(f.trace, [], '不可无条件base dispatch');
  });
  test(`兼容：${simple ? 'simple' : 'full'}无hook的extension捷径保持不变，多Provider互不影响`, async () => {
    const f = setup('legacy');
    f.models.setProvider(composeModelProvider(f.base.id, f.base, empty, f.extension));
    const blocked = setup('blocked', () => { throw new Error('not authorized'); });
    f.models.setProvider(composeModelProvider(blocked.base.id, blocked.base, empty, blocked.extension));
    const result = await f.call(simple);
    assert.equal(result.stopReason, 'stop');
    assert.deepEqual(f.trace, ['extension', 'fetch']);
    const neverNetwork = { fetch: async () => { assert.fail('拒绝的Provider不应调用fetch'); }, maxRetries: 0 };
    const reject = simple ? await f.models.completeSimple(blocked.model, { messages: [] }, neverNetwork) : await f.models.complete(blocked.model, { messages: [] }, neverNetwork);
    assert.equal(reject.stopReason, 'error');
    assert.match(reject.errorMessage ?? '', /not authorized/);
    assert.deepEqual(blocked.trace, []);
    assert.equal((await f.call(simple)).stopReason, 'stop');
    assert.equal(f.sent(), 2);
  });
}
