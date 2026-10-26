import assert from 'node:assert/strict';
import test from 'node:test';
import { getBuiltinModels } from '@earendil-works/pi-ai/providers/all';
import { createStringAiProvider } from '../src/provider.js';
import { parseConfig } from '../src/config.js';
import { config, fixture, profile, refreshContext } from './helpers/provider-fixture.js';

const reference = getBuiltinModels('openai').find((model) => model.id === 'gpt-6-astra');
assert.ok(reference, '锁定的 Pi SDK 必须包含指定参考模型');

// 只读原生离线目录；所有联网测试仅访问回环夹具。
test('精确命中的 Responses 参考模板仅复制白名单能力且不污染原生目录', async () => {
  const f = await fixture();
  const original = structuredClone(reference);
  try {
    const provider = createStringAiProvider({
      ...config(f.baseUrl),
      models: [],
      useBuiltinOpenAIModels: true,
    });
    f.state.data = [{ id: reference.id, display_name: '服务名称不是能力证据' }];
    assert.deepEqual(provider.getModels(), []);
    await provider.refreshModels!(refreshContext().context);
    const models = provider.getModels();
    assert.equal(models.length, 1);
    const actual = models[0];
    assert.equal(actual.id, reference.id);
    assert.equal(actual.name, `${reference.name}（Pi参考）`);
    assert.equal(actual.provider, 'string-ai');
    assert.equal(actual.api, 'openai-responses');
    assert.equal(actual.baseUrl, f.baseUrl);
    for (const field of [
      'contextWindow',
      'maxTokens',
      'reasoning',
      'input',
      'cost',
      'thinkingLevelMap',
      'inputLimits',
    ] as const)
      assert.deepEqual(actual[field], reference[field], field);
    assert.ok(actual.cost.input > 0 || actual.cost.output > 0, '不能把参考价格抹零伪装免费');
    const whitelist = new Set([
      'id',
      'name',
      'provider',
      'api',
      'baseUrl',
      'contextWindow',
      'maxTokens',
      'reasoning',
      'input',
      'cost',
      'thinkingLevelMap',
      'inputLimits',
    ]);
    assert.ok(Object.keys(actual).every((key) => whitelist.has(key)));
    actual.cost.input = -1;
    actual.input.length = 0;
    if (actual.thinkingLevelMap) actual.thinkingLevelMap.xhigh = null;
    assert.deepEqual(reference, original);
    assert.deepEqual(provider.getModels()[0].cost, original.cost);
    assert.deepEqual(provider.getModels()[0].thinkingLevelMap, original.thinkingLevelMap);
    assert.equal(f.requests.length, 1);
  } finally {
    await f.close();
  }
});

test('参考模型计数区分显式覆盖且隐藏时归零', async () => {
  const f = await fixture();
  try {
    const another = getBuiltinModels('openai').find(
      (model) => model.api === 'openai-responses' && model.id !== reference.id,
    )!;
    const override = { ...structuredClone(profile), id: reference.id };
    const provider = createStringAiProvider({
      ...config(f.baseUrl),
      models: [override],
      useBuiltinOpenAIModels: true,
    });
    assert.equal(provider.getStatus().referenceModelCount, 0);
    f.state.data = [{ id: reference.id }, { id: another.id }, { id: 'not-in-catalog' }];
    await provider.refreshModels!(refreshContext().context);
    assert.equal(provider.getStatus().referenceModelCount, 1);
    assert.equal(provider.getStatus().modelCount, 2);
    assert.equal(provider.getStatus().unknownCount, 1);
    assert.equal(provider.getModels()[0].name, override.name);
    assert.deepEqual(provider.getModels()[0].cost, override.cost);
    assert.equal(provider.getModels()[0].contextWindow, override.contextWindow);
    await provider.refreshModels!(
      refreshContext('fixture-key-b', { allowNetwork: false }).context,
    );
    assert.equal(provider.getStatus().referenceModelCount, 0);
    assert.deepEqual(provider.getModels(), []);
  } finally {
    await f.close();
  }
});

test('参考目录身份切换后再切回不得复活旧模型', async () => {
  const f = await fixture();
  try {
    const provider = createStringAiProvider({
      ...config(f.baseUrl),
      models: [],
      useBuiltinOpenAIModels: true,
    });
    f.state.data = [{ id: reference.id }];
    await provider.refreshModels!(refreshContext().context);
    const old = provider.getModels();
    for (const key of ['fixture-key-b', 'fixture-key-a']) {
      await provider.auth.apiKey!.resolve({
        credential: { type: 'api_key', key },
        ctx: { env: async () => undefined, fileExists: async () => false },
        signal: new AbortController().signal,
      });
      assert.deepEqual(provider.getModels(), []);
      assert.deepEqual(provider.filterModels!(old, { type: 'api_key', key }), []);
      assert.equal(provider.getStatus().referenceModelCount, 0);
    }
    assert.equal(f.requests.length, 1);
  } finally {
    await f.close();
  }
});

test('端点切换即使未提供凭据也销毁参考目录', async () => {
  const f = await fixture();
  try {
    const provider = createStringAiProvider({
      ...config(f.baseUrl),
      models: [],
      useBuiltinOpenAIModels: true,
    });
    f.state.data = [{ id: reference.id }];
    await provider.refreshModels!(refreshContext().context);
    for (const baseUrl of ['https://other.invalid/v1', f.baseUrl]) {
      await provider.refreshModels!(
        refreshContext('fixture-key-a', {
          baseUrl,
          credential: undefined,
          allowNetwork: false,
        }).context,
      );
      assert.deepEqual(provider.getModels(), []);
      assert.equal(provider.getStatus().referenceModelCount, 0);
    }
    assert.equal(f.requests.length, 1);
  } finally {
    await f.close();
  }
});

test('原生登录前给出分组、参考费用与非遮罩输入提醒', async () => {
  const f = await fixture();
  try {
    const notifications: { type: string; message?: string }[] = [];
    let prompts = 0;
    await f.models.login('string-ai', 'api_key', {
      notify: (event) => {
        notifications.push(event);
      },
      prompt: async (prompt) => {
        prompts++;
        assert.equal(notifications.length, 1, '说明必须先于密钥输入');
        assert.equal(notifications[0].type, 'info');
        const text = notifications[0].message ?? '';
        for (const expected of [
          /官网/,
          /普通.*API Key/,
          /分组/,
          /Responses/,
          /第三方客户端/,
          /Pi参考/,
          /非.*String.*账单/,
          /录屏/,
          /共享终端/,
          /1\.4/,
          /非遮罩/,
          /no default model/,
          /string-ai-model/,
          /Ctrl\+S/,
          /插件不切模、不写设置/,
        ])
          assert.match(text, expected);
        assert.equal(prompt.type, 'secret');
        return 'fixture-login';
      },
    });
    assert.equal(prompts, 1);
    assert.equal((await f.credentials.read('string-ai'))?.type, 'api_key');
    assert.equal(f.provider.auth.oauth, undefined);
    assert.equal(f.requests.length, 0);
    assert.equal(await f.modelsStore.read('string-ai'), undefined);
  } finally {
    await f.close();
  }
});

// 同一个 store=false 不变量的输入面；先观察 RED，再增加统一终检。
for (const mode of [
  'sampling',
  'mutation',
  'deletion',
  'serialization-true',
  'serialization-delete',
] as const) {
  test(`最终 store=false 拒绝 ${mode}`, async () => {
    const f = await fixture();
    try {
      await f.setKey('fixture-key-a');
      await f.models.refresh();
      let sent = 0;
      let callbacks = 0;
      let serializations = 0;
      const options = {
        ...(mode === 'sampling' ? { samplingParams: { store: true } } : {}),
        onPayload: async (payload: unknown) => {
          callbacks++;
          await Promise.resolve();
          const body = payload as Record<string, unknown>;
          body.metadata = { note: 'sensitive-payload-marker' };
          if (mode === 'mutation') body.store = true;
          if (mode === 'deletion') delete body.store;
          if (mode.startsWith('serialization'))
            return {
              ...body,
              toJSON: () => {
                serializations++;
                const serialized = { ...body };
                if (mode === 'serialization-true') serialized.store = true;
                else delete serialized.store;
                return serialized;
              },
            };
          return body;
        },
        fetch: async () => {
          sent++;
          return new Response('{}', { status: 503 });
        },
      };
      const result = await f.models.completeSimple(
        f.models.getModels()[0],
        { messages: [] },
        options,
      );
      assert.equal(sent, 0, '不可把可持久化请求交给 fetch');
      assert.equal(result.stopReason, 'error');
      // SDK 将 fetch 抛出的终检错误包装为连接错误，仍须保持脱敏且零发送。
      assert.match(
        result.errorMessage ?? '',
        mode.startsWith('serialization') ? /Connection error/ : /store=false/,
      );
      assert.doesNotMatch(result.errorMessage ?? '', /sensitive-payload-marker/);
      assert.equal(callbacks, 1);
      assert.equal(serializations, mode.startsWith('serialization') ? 1 : 0);
      assert.equal(f.requests.length, 1);
    } finally {
      await f.close();
    }
  });
}

test('服务目录是唯一候选且只按原始 ID 匹配 Responses 参考', async () => {
  const f = await fixture();
  try {
    const native = getBuiltinModels('openai');
    const provider = createStringAiProvider({
      ...config(f.baseUrl),
      models: [],
      useBuiltinOpenAIModels: true,
    });
    const data = [
      ...native.map(({ id }) => ({ id })),
      {
        id: reference.id.toUpperCase(),
        owned_by: 'openai',
        display_name: reference.name,
      },
      { id: `${reference.id}-unknown`, owned_by: 'openai' },
      { id: 'unrecognized', display_name: reference.name },
    ];
    f.state.data = data;
    await provider.refreshModels!(refreshContext().context);
    const expected = native.filter(
      (item) =>
        item.api === 'openai-responses' && (item.type === undefined || item.type === 'chat'),
    );
    assert.deepEqual(
      provider.getModels().map(({ id }) => id),
      expected.map(({ id }) => id),
    );
    for (const actual of provider.getModels()) {
      const original = expected.find(({ id }) => id === actual.id)!;
      assert.deepEqual(actual.cost, original.cost, '费用和 tiers 均原样保留');
      assert.equal(actual.api, 'openai-responses');
      assert.equal(actual.compat, undefined);
      assert.equal(actual.headers, undefined);
      assert.equal(actual.samplingParams, undefined);
    }
    assert.equal(provider.getStatus().unknownCount, data.length - expected.length);
    f.state.data = [{ id: reference.id }];
    await provider.refreshModels!(refreshContext().context);
    assert.deepEqual(
      provider.getModels().map(({ id }) => id),
      [reference.id],
    );
    f.state.data = [];
    await provider.refreshModels!(refreshContext().context);
    assert.deepEqual(provider.getModels(), []);
    assert.equal(provider.getStatus().referenceModelCount, 0);
  } finally {
    await f.close();
  }
});

test('显式空列表、自定义端点默认和旧配置对象均不启用模板', async () => {
  const f = await fixture();
  try {
    f.state.data = [{ id: reference.id }];
    for (const cfg of [
      parseConfig({ version: 1, models: [] }),
      parseConfig({
        version: 1,
        baseUrl: f.baseUrl,
        allowInsecureLocalhost: true,
      }),
      { ...config(f.baseUrl), models: [] },
    ]) {
      const provider = createStringAiProvider({
        ...cfg,
        allowInsecureLocalhost: true,
      });
      await provider.refreshModels!(
        refreshContext('fixture-key-a', { baseUrl: f.baseUrl }).context,
      );
      assert.deepEqual(provider.getModels(), []);
      assert.equal(provider.getStatus().unknownCount, 1);
    }
    assert.equal(f.requests.length, 3);
  } finally {
    await f.close();
  }
});

test('官方默认参考模板在构造、认证和离线刷新时不自动联网', async (t) => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    throw new Error('禁止外网');
  });
  const provider = createStringAiProvider(parseConfig({ version: 1 }));
  await provider.auth.apiKey!.resolve({
    credential: { type: 'api_key', key: 'fixture-key-a' },
    ctx: { env: async () => undefined, fileExists: async () => false },
    signal: new AbortController().signal,
  });
  const { context, publications } = refreshContext('fixture-key-a', {
    allowNetwork: false,
    stored: { models: [reference] },
  });
  await provider.refreshModels!(context);
  assert.deepEqual(provider.getModels(), []);
  assert.equal(provider.getStatus().referenceModelCount, 0);
  assert.equal(provider.getStatus().configured, true);
  assert.ok(publications.every((publication) => publication.persist === undefined));
  assert.equal(calls, 0);
});

test('登录提示后取消沿用原生行为且不持久化凭据', async () => {
  const f = await fixture();
  try {
    const controller = new AbortController();
    let notifications = 0;
    await assert.rejects(
      f.models.login('string-ai', 'api_key', {
        signal: controller.signal,
        notify: (event) => {
          assert.equal(event.type, 'info');
          notifications++;
        },
        prompt: async () => {
          controller.abort();
          return 'fixture-cancelled';
        },
      }),
      { name: 'AbortError' },
    );
    assert.equal(notifications, 1);
    assert.equal(await f.credentials.read('string-ai'), undefined);
    assert.equal(await f.modelsStore.read('string-ai'), undefined);
    assert.equal(f.requests.length, 0);
  } finally {
    await f.close();
  }
});

for (const simple of [false, true]) {
  test(`原生 ${simple ? 'simple' : 'full'} 保留 store=false、单次异步回调和 xhigh 的 reasoning.effort`, async () => {
    const f = await fixture();
    try {
      const provider = createStringAiProvider({
        ...config(f.baseUrl),
        models: [],
        useBuiltinOpenAIModels: true,
      });
      f.models.setProvider(provider);
      f.state.data = [{ id: reference.id }];
      await f.setKey('fixture-key-a');
      await f.models.refresh();
      let groupHeader = false;
      f.state.handler = (req, res) => {
        groupHeader = Object.keys(req.headers).some((key) =>
          key.toLowerCase().includes('group'),
        );
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(
          `data: ${JSON.stringify({
            type: 'response.completed',
            response: {
              id: 'resp_reference',
              status: 'completed',
              output: [],
              usage: { input_tokens: 1, output_tokens: 0, total_tokens: 1 },
            },
          })}\n\n`,
        );
      };
      let callbacks = 0;
      let serializations = 0;
      const options = {
        reasoning: 'xhigh' as const,
        reasoningEffort: 'xhigh' as const,
        samplingParams: { top_p: 0.7 },
        onPayload: async (payload: unknown) => {
          callbacks++;
          await new Promise<void>((resolve) => setImmediate(resolve));
          const body = {
            ...(payload as object),
            metadata: { note: '异步回调保留' },
          };
          return {
            ...body,
            toJSON: () => {
              serializations++;
              return body;
            },
          };
        },
      };
      const model = f.models.getModels()[0];
      const result = simple
        ? await f.models.completeSimple(model, { messages: [] }, options)
        : await f.models.complete(model, { messages: [] }, options);
      assert.equal(result.stopReason, 'stop');
      assert.equal(callbacks, 1);
      assert.equal(serializations, 1);
      assert.equal(f.requests.length, 2);
      const request = f.requests[1];
      assert.equal(request.url, '/v1/responses');
      const body = JSON.parse(request.body);
      assert.equal(body.store, false);
      assert.equal(body.stream, true);
      assert.equal(body.model, reference.id);
      assert.equal(body.reasoning.effort, 'xhigh');
      assert.ok(
        body.input.every((item: { type: string }) => item.type !== 'configuration_update'),
      );
      assert.equal(Object.hasOwn(body, 'group'), false);
      assert.equal(groupHeader, false);
      assert.equal(body.top_p, 0.7);
      assert.deepEqual(body.metadata, { note: '异步回调保留' });
    } finally {
      await f.close();
    }
  });
}

test('full 路径的模型采样和异步替换不能改写 store=false', async () => {
  const f = await fixture();
  try {
    await f.setKey('fixture-key-a');
    await f.models.refresh();
    const model = f.models.getModels()[0];
    for (const source of ['model-sampling', 'replacement', 'getter'] as const) {
      let calls = 0;
      let sent = 0;
      const result = await f.models.complete(
        source === 'model-sampling' ? { ...model, samplingParams: { store: true } } : model,
        { messages: [] },
        {
          onPayload: async (payload) => {
            calls++;
            await new Promise<void>((resolve) => setImmediate(resolve));
            if (source === 'replacement') return { ...(payload as object), store: true };
            if (source === 'getter') {
              let reads = 0;
              return {
                ...(payload as object),
                get store() {
                  return reads++ === 0 ? false : true;
                },
              };
            }
          },
          fetch: async () => {
            sent++;
            return new Response('{}', { status: 503 });
          },
        },
      );
      assert.equal(result.stopReason, 'error');
      assert.equal(calls, 1);
      assert.equal(sent, 0);
    }
    assert.equal(f.requests.length, 1);
  } finally {
    await f.close();
  }
});
