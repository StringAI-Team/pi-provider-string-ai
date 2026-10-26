import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { ModelConfig } from '../node_modules/@earendil-works/pi-coding-agent/dist/core/model-config.js';
import { composeModelProvider } from '../node_modules/@earendil-works/pi-coding-agent/dist/core/provider-composer.js';
import { fixture, profile } from './helpers/provider-fixture.js';

// 只读取本测试写入的 models.json，复用真实组合器，不替换全局适配器。
async function composedFixture() {
  assert.ok(process.env.TMPDIR, '测试必须显式设置 Hermes scratch TMPDIR');
  const directory = await mkdtemp(join(process.env.TMPDIR, 'string-ai-composer-'));
  const f = await fixture();
  try {
    const path = join(directory, 'models.json');
    await writeFile(
      path,
      JSON.stringify({
        providers: {
          'string-ai': {
            modelOverrides: { [profile.id]: { name: '仅名称叠加' } },
          },
        },
      }),
    );
    const modelConfig = await ModelConfig.load(path);
    assert.equal(modelConfig.getError(), undefined);
    const composed = composeModelProvider('string-ai', f.provider, modelConfig, undefined);
    f.models.setProvider(composed);
    return {
      ...f,
      composed,
      close: async () => {
        await f.close();
        await rm(directory, { recursive: true, force: true });
      },
    };
  } catch (error) {
    await f.close();
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}

test('LOGIC-01：拒绝samplingParams覆盖已确认模型', async () => {
  const f = await composedFixture();
  try {
    await f.setKey('fixture-key-a');
    await f.models.refresh();
    const model = (await f.models.getAvailable())[0];
    const capture = captureRequests();
    const result = await f.models.complete(
      model,
      { messages: [] },
      {
        ...capture,
        samplingParams: { model: 'fixture-secret-outside-catalog' },
      },
    );
    assert.equal(capture.sent.length, 0, '最终模型不一致必须在fetch前拒绝');
    assert.equal(result.stopReason, 'error');
    assert.match(result.errorMessage ?? '', /最终请求/);
    assert.doesNotMatch(result.errorMessage ?? '', /fixture-secret/);
  } finally {
    await f.close();
  }
});

test('LOGIC-01：拒绝samplingParams关闭stream', async () => {
  const f = await composedFixture();
  try {
    await f.setKey('fixture-key-a');
    await f.models.refresh();
    const model = (await f.models.getAvailable())[0];
    const capture = captureRequests();
    const result = await f.models.completeSimple(
      model,
      { messages: [] },
      {
        ...capture,
        samplingParams: { stream: false },
      },
    );
    assert.equal(capture.sent.length, 0, 'stream必须严格为true');
    assert.equal(result.stopReason, 'error');
    assert.match(result.errorMessage ?? '', /最终请求/);
  } finally {
    await f.close();
  }
});

test('LOGIC-01：toJSON不能在对象检查后偷换最终模型', async () => {
  const f = await composedFixture();
  try {
    await f.setKey('fixture-key-a');
    await f.models.refresh();
    const model = (await f.models.getAvailable())[0];
    const capture = captureRequests();
    let callbacks = 0;
    let serializations = 0;
    const result = await f.models.complete(
      model,
      { messages: [] },
      {
        ...capture,
        onPayload: (payload) => {
          callbacks++;
          return {
            ...(payload as object),
            toJSON: () => {
              serializations++;
              return {
                ...(payload as object),
                model: 'fixture-secret-serialized',
              };
            },
          };
        },
      },
    );
    assert.equal(capture.sent.length, 0, '检查对象属性不足以证明实际发送body');
    assert.equal(result.stopReason, 'error');
    assert.equal(callbacks, 1);
    assert.equal(serializations, 1, '不得为检查再触发一次toJSON');
    assert.doesNotMatch(result.errorMessage ?? '', /fixture-secret/);
  } finally {
    await f.close();
  }
});

// 以下用例覆盖同一终检策略的输入面；首跑通过记为补充覆盖，不伪称新RED。
for (const simple of [false, true]) {
  test(`LOGIC-01：${simple ? 'simple' : 'full'}保留合法回调、sampling及单次序列化`, async () => {
    const f = await composedFixture();
    try {
      await f.setKey('fixture-key-a');
      await f.models.refresh();
      const model = (await f.models.getAvailable())[0];
      for (const mode of ['mutation', 'replacement', 'serialization'] as const) {
        const capture = captureRequests();
        let callbacks = 0;
        let serializations = 0;
        const options = {
          ...capture,
          samplingParams: { top_p: 0.7, fixture_option: '原样保留' },
          onPayload: async (payload: unknown, requestModel: typeof model) => {
            callbacks++;
            assert.equal(requestModel.name, '仅名称叠加');
            const body = payload as Record<string, unknown>;
            assert.equal(body.model, model.id);
            assert.equal(body.stream, true);
            assert.equal(body.fixture_model_sampling, 17);
            await Promise.resolve();
            if (mode === 'mutation') {
              body.metadata = { note: '原地修改' };
              return undefined;
            }
            const replacement = { ...body, metadata: { note: mode } };
            return mode === 'replacement'
              ? replacement
              : {
                  ...replacement,
                  toJSON: () => {
                    serializations++;
                    return replacement;
                  },
                };
          },
        };
        const selected = {
          ...model,
          samplingParams: { fixture_model_sampling: 17 },
        };
        const result = simple
          ? await f.models.completeSimple(selected, { messages: [] }, options)
          : await f.models.complete(selected, { messages: [] }, options);
        assert.equal(result.stopReason, 'stop');
        assert.equal(callbacks, 1);
        assert.equal(serializations, mode === 'serialization' ? 1 : 0);
        assert.equal(capture.sent.length, 1);
        assert.equal(capture.sent[0].top_p, 0.7);
        assert.equal(capture.sent[0].fixture_option, '原样保留');
        assert.equal(capture.sent[0].fixture_model_sampling, 17);
        assert.deepEqual(capture.sent[0].metadata, {
          note: mode === 'mutation' ? '原地修改' : mode,
        });
        assert.equal(capture.sent[0].model, model.id);
        assert.equal(capture.sent[0].stream, true);
      }
      assert.equal(f.requests.length, 1, '仅目录使用本机回环');
    } finally {
      await f.close();
    }
  });

  test(`LOGIC-01：${simple ? 'simple' : 'full'}拒绝模型层及请求层的非法sampling`, async () => {
    const f = await composedFixture();
    try {
      await f.setKey('fixture-key-a');
      await f.models.refresh();
      const model = (await f.models.getAvailable())[0];
      for (const samplingParams of [
        { model: 'fixture-secret-outside' },
        { stream: false },
        { stream: 'true' },
        { stream: 1 },
        { stream: undefined },
      ]) {
        for (const source of ['model', 'thinking', 'options'] as const) {
          const capture = captureRequests();
          const selected =
            source === 'model'
              ? { ...model, samplingParams }
              : source === 'thinking'
                ? {
                    ...model,
                    samplingParamsByThinkingLevel: { off: samplingParams },
                  }
                : model;
          const options = {
            ...capture,
            ...(source === 'options' ? { samplingParams } : {}),
          };
          const result = simple
            ? await f.models.completeSimple(selected, { messages: [] }, options)
            : await f.models.complete(selected, { messages: [] }, options);
          assert.equal(capture.sent.length, 0, `${source}不能覆盖最终model/stream`);
          assert.equal(result.stopReason, 'error');
          assert.match(result.errorMessage ?? '', /最终请求/);
          assert.doesNotMatch(result.errorMessage ?? '', /fixture-secret/);
        }
      }
    } finally {
      await f.close();
    }
  });

  test(`LOGIC-01：${simple ? 'simple' : 'full'}原地修改、异步替换和序列化均须终检`, async () => {
    const f = await composedFixture();
    try {
      await f.setKey('fixture-key-a');
      await f.models.refresh();
      const model = (await f.models.getAvailable())[0];
      for (const invalid of [{ model: 'fixture-secret-payload' }, { stream: false }]) {
        for (const mode of ['mutation', 'replacement', 'serialization', 'getter'] as const) {
          const capture = captureRequests();
          let callbacks = 0;
          const options = {
            ...capture,
            onPayload: async (payload: unknown) => {
              callbacks++;
              const body = payload as Record<string, unknown>;
              await Promise.resolve();
              if (mode === 'mutation') {
                Object.assign(body, invalid);
                return undefined;
              }
              if (mode === 'replacement') return { ...body, ...invalid };
              if (mode === 'serialization')
                return { ...body, toJSON: () => ({ ...body, ...invalid }) };
              const key = Object.keys(invalid)[0];
              let reads = 0;
              return Object.defineProperty({ ...body }, key, {
                enumerable: true,
                get: () => (++reads === 1 ? body[key] : (invalid as Record<string, unknown>)[key]),
              });
            },
          };
          const result = simple
            ? await f.models.completeSimple(model, { messages: [] }, options)
            : await f.models.complete(model, { messages: [] }, options);
          assert.equal(capture.sent.length, 0, `${mode}不得在终检后改变线上model/stream`);
          assert.equal(callbacks, 1);
          assert.equal(result.stopReason, 'error');
          assert.doesNotMatch(result.errorMessage ?? '', /fixture-secret/);
        }
      }
    } finally {
      await f.close();
    }
  });
}

test('LOGIC-01：允许原回调修正sampling并保留原生回调异常', async () => {
  const f = await composedFixture();
  try {
    await f.setKey('fixture-key-a');
    await f.models.refresh();
    const model = (await f.models.getAvailable())[0];
    const capture = captureRequests();
    let calls = 0;
    const repaired = await f.models.complete(
      model,
      { messages: [] },
      {
        ...capture,
        samplingParams: { model: 'outside', stream: false },
        onPayload: (payload) => {
          calls++;
          Object.assign(payload as object, { model: model.id, stream: true });
        },
      },
    );
    assert.equal(repaired.stopReason, 'stop', '必须在原回调完成后检查，不能提前拒绝');
    assert.equal(calls, 1);
    assert.equal(capture.sent.length, 1);
    const failed = await f.models.complete(
      model,
      { messages: [] },
      {
        ...capture,
        onPayload: async () => {
          calls++;
          throw new Error('fixture-callback-failed');
        },
      },
    );
    assert.equal(failed.stopReason, 'error');
    assert.match(failed.errorMessage ?? '', /fixture-callback-failed/);
    assert.equal(calls, 2);
    assert.equal(capture.sent.length, 1, '异常回调不得继续发送');
  } finally {
    await f.close();
  }
});

test('LOGIC-01：不接受无法证明为同一JSON请求的body', async () => {
  const f = await composedFixture();
  try {
    await f.setKey('fixture-key-a');
    await f.models.refresh();
    const model = (await f.models.getAvailable())[0];
    for (const value of [
      null,
      false,
      'fixture-secret-raw',
      {},
      { model: model.id },
      { stream: true },
      { model: model.id, stream: true, toJSON: () => null },
      Object.assign(new Uint8Array([1, 2]), { model: model.id, stream: true }),
    ]) {
      const capture = captureRequests();
      const result = await f.models.complete(
        model,
        { messages: [] },
        { ...capture, onPayload: () => value },
      );
      assert.equal(result.stopReason, 'error');
      assert.equal(capture.sent.length, 0);
      assert.doesNotMatch(result.errorMessage ?? '', /fixture-secret/);
    }
  } finally {
    await f.close();
  }
});

test('LOGIC-01：已确认model.id不能随原回调静默变化', async () => {
  const f = await composedFixture();
  try {
    await f.setKey('fixture-key-a');
    await f.models.refresh();
    const model = (await f.models.getAvailable())[0];
    const capture = captureRequests();
    const result = await f.models.complete(
      model,
      { messages: [] },
      {
        ...capture,
        onPayload: (payload, requestModel) => {
          requestModel.id = 'fixture-secret-changed';
          return { ...(payload as object), model: requestModel.id };
        },
      },
    );
    assert.equal(result.stopReason, 'error');
    assert.equal(capture.sent.length, 0);
    assert.doesNotMatch(result.errorMessage ?? '', /fixture-secret/);
  } finally {
    await f.close();
  }
});

function captureRequests() {
  const sent: Record<string, unknown>[] = [];
  const fetch: typeof globalThis.fetch = async (_input, init) => {
    sent.push(JSON.parse(String(init?.body)));
    return new Response(
      `data: ${JSON.stringify({
        type: 'response.completed',
        response: {
          id: 'resp_boundary',
          status: 'completed',
          output: [],
          usage: { input_tokens: 1, output_tokens: 0, total_tokens: 1 },
        },
      })}\n\n`,
      { headers: { 'content-type': 'text/event-stream' } },
    );
  };
  return { sent, fetch };
}

for (const simple of [false, true]) {
  test(`SEC-01：名称叠加后换Key离线，${simple ? 'simple' : 'full'}旧对象不得发送`, async () => {
    const f = await composedFixture();
    try {
      await f.setKey('fixture-key-a');
      await f.models.refresh();
      const model = (await f.models.getAvailable())[0];
      assert.equal(model.name, '仅名称叠加');
      const capture = captureRequests();
      const positive = await f.models.completeSimple(model, { messages: [] }, capture);
      assert.equal(positive.stopReason, 'stop');
      assert.equal(capture.sent.length, 1);
      capture.sent.length = 0;
      await f.setKey('fixture-key-b');
      await f.models.refresh({ allowNetwork: false });
      assert.deepEqual(await f.models.getAvailable(), []);
      assert.deepEqual(await f.models.getAllAvailable(), []);
      assert.equal(f.requests.length, 1, 'Key B 未查询目录');
      const result = simple
        ? await f.models.completeSimple(model, { messages: [] }, capture)
        : await f.models.complete(model, { messages: [] }, capture);
      assert.equal(capture.sent.length, 0, '未确认目录的Key不得到达fetch');
      assert.equal(result.stopReason, 'error');
    } finally {
      await f.close();
    }
  });
}

for (const simple of [false, true]) {
  test(`SEC-01：${simple ? 'simple' : 'full'}名称叠加也必须拒绝不同API而非交给全局适配器`, async () => {
    const f = await composedFixture();
    try {
      await f.setKey('fixture-key-a');
      await f.models.refresh();
      const model = (await f.models.getAvailable())[0];
      const different = { ...model, api: 'openai-completions' as const };
      assert.deepEqual(
        f.composed.filterModels!([different], {
          type: 'api_key',
          key: 'fixture-key-a',
        }),
        [],
      );
      let calls = 0;
      const options = {
        fetch: async () => {
          calls++;
          return new Response('{}', { status: 503 });
        },
        maxRetries: 0,
      };
      const result = simple
        ? await f.models.completeSimple(different, { messages: [] }, options)
        : await f.models.complete(different, { messages: [] }, options);
      assert.equal(calls, 0, '基础目录非空也不能授权另一API');
      assert.equal(result.stopReason, 'error');
      assert.equal(f.requests.length, 1);
    } finally {
      await f.close();
    }
  });
}

test('SEC-01对照：同API未知ID、错误端点和未知API仍应拒绝', async () => {
  const f = await composedFixture();
  try {
    await f.setKey('fixture-key-a');
    await f.models.refresh();
    const model = (await f.models.getAvailable())[0];
    for (const invalid of [
      { ...model, id: 'fixture-unknown-id' },
      { ...model, baseUrl: `${f.baseUrl}/other` },
      { ...model, api: 'fixture-unknown-api' },
    ]) {
      assert.deepEqual(
        f.composed.filterModels!([invalid], {
          type: 'api_key',
          key: 'fixture-key-a',
        }),
        [],
      );
      for (const simple of [false, true]) {
        const capture = captureRequests();
        const result = simple
          ? await f.models.completeSimple(invalid, { messages: [] }, capture)
          : await f.models.complete(invalid, { messages: [] }, capture);
        assert.equal(result.stopReason, 'error');
        assert.equal(capture.sent.length, 0);
      }
    }
  } finally {
    await f.close();
  }
});
