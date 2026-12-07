import assert from 'node:assert/strict';
import test from 'node:test';
import { getBuiltinModels } from '@earendil-works/pi-ai/providers/all';
import { createStringAiProvider } from '../src/provider.js';
import { parseConfig } from '../src/config.js';
import { fixture, refreshContext, config, profile } from './helpers/provider-fixture.js';
import { protocolEvents } from './helpers/multi-protocol-server.js';

// 模型名来自锁定 SDK；只有目录流量访问回环模拟器。
test('默认目录接受 Claude、Grok 与 OpenAI 的精确原生参考模板', async () => {
  const f = await fixture();
  try {
    const sources = ['openai', 'anthropic', 'xai'] as const;
    const references = sources.map((source) => getBuiltinModels(source).find((m) =>
      (m.type === undefined || m.type === 'chat') &&
      (source !== 'openai' || m.api === 'openai-responses'))!);
    assert.ok(references.every(Boolean));
    const provider = createStringAiProvider(parseConfig({ version: 1, allowInsecureLocalhost: true }));
    f.state.data = references.map(({ id }) => ({ id }));
    await provider.refreshModels!(refreshContext('fixture-multi', { baseUrl: f.baseUrl }).context);
    assert.deepEqual(provider.getModels().map((m) => m.id), references.map((m) => m.id));
    assert.equal(provider.getStatus().unknownCount, 0);
    assert.equal(provider.getStatus().referenceModelCount, 3);
    assert.equal(provider.getModels()[1].api, 'anthropic-messages');
    assert.ok(provider.getModels().every((m) => m.provider === 'string-ai'));
  } finally { await f.close(); }
});

test('String DeepSeek 目录使用 Responses 精确档案', async () => {
  const f = await fixture();
  try {
    const ids = ['deepseek-v4-pro', 'deepseek-v4-flash', 'deepseek-v4.1-flash'];
    const provider = createStringAiProvider(parseConfig({ version: 1, baseUrl: f.baseUrl, useBuiltinModels: true, allowInsecureLocalhost: true }));
    f.models.setProvider(provider); f.state.data = ids.map((id) => ({ id }));
    await f.setKey('fixture-deepseek'); await f.models.refresh();
    const models = await f.models.getAvailable();
    assert.deepEqual(models.map((model) => model.id), ids);
    assert.ok(models.every((model) => model.api === 'openai-responses' && model.provider === 'string-ai' && model.reasoning));
    assert.deepEqual(models[0]?.cost, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
    f.state.handler = (_req, res) => { res.writeHead(400, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: '仅截获请求' } })); };
    await f.models.completeSimple(models[0], { messages: [] }, { reasoning: 'high' });
    const request = f.requests.at(-1)!;
    assert.equal(new URL(request.url!, f.baseUrl).pathname, '/v1/responses');
    const body = JSON.parse(request.body);
    assert.equal(body.model, ids[0]);
    assert.equal(body.store, false);
    assert.equal(body.thinking, undefined);
    assert.equal(body.max_tokens, undefined);
  } finally { await f.close(); }
});


test('Claude 原生 Messages 流发送到单一 /v1/messages 并生成文本终态', async () => {
  const f = await fixture();
  try {
    const reference = getBuiltinModels('anthropic').find((m) => m.api === 'anthropic-messages')!;
    assert.ok(reference);
    const provider = createStringAiProvider(parseConfig({ version: 1, baseUrl: f.baseUrl, useBuiltinModels: true, allowInsecureLocalhost: true }));
    f.models.setProvider(provider);
    f.state.data = [{ id: reference.id }];
    await f.setKey('fixture-messages'); await f.models.refresh();
    const model = (await f.models.getAvailable())[0];
    assert.ok(model, 'Claude 必须进入宿主可用列表');
    f.state.handler = (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const events = [
        { type: 'message_start', message: { id: 'fixture_msg', type: 'message', role: 'assistant', model: reference.id, content: [], stop_reason: null, usage: { input_tokens: 10, output_tokens: 0 } } },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '本地模拟文本 👋' } },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } },
        { type: 'message_stop' },
      ];
      res.end(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''));
    };
    const result = await f.models.completeSimple(model, { messages: [{ role: 'user', content: '仅回环夹具验证', timestamp: 1 }] });
    assert.equal(result.stopReason, 'stop', result.errorMessage);
    assert.deepEqual(result.content, [{ type: 'text', text: '本地模拟文本 👋' }]);
    assert.deepEqual(f.requests.map((r) => new URL(r.url!, f.baseUrl).pathname), ['/v1/models', '/v1/messages']);
    const payload = JSON.parse(f.requests[1].body);
    assert.equal(payload.model, reference.id); assert.equal(payload.stream, true);
    assert.equal(Object.hasOwn(payload, 'store'), false, 'Messages 不混入 Responses 字段');
  } finally { await f.close(); }
});


test('显式 Chat Completions 档案按声明协议发送而非强制 Responses', async () => {
  const f = await fixture();
  try {
    const profile = { id: 'fixture-chat-alias', name: '模拟别名', api: 'openai-completions', contextWindow: 8192, maxTokens: 512, reasoning: false, input: ['text'], cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 }, evidence: '本地协议夹具，不表示线上能力' };
    const provider = createStringAiProvider(parseConfig({ version: 1, baseUrl: f.baseUrl, models: [profile], allowInsecureLocalhost: true }));
    f.models.setProvider(provider); f.state.data = [{ id: profile.id }];
    await f.setKey('fixture-chat'); await f.models.refresh();
    const model = (await f.models.getAvailable())[0]; assert.equal(model.api, profile.api);
    f.state.handler = (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const chunks = [
        { id: 'fixture_chat', object: 'chat.completion.chunk', created: 1, model: profile.id, choices: [{ index: 0, delta: { role: 'assistant', content: '回环聊天' }, finish_reason: null }] },
        { id: 'fixture_chat', object: 'chat.completion.chunk', created: 1, model: profile.id, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 } },
      ];
      res.end(chunks.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n');
    };
    const result = await f.models.completeSimple(model, { messages: [{ role: 'user', content: '回环协议验证', timestamp: 1 }] });
    assert.equal(result.stopReason, 'stop', result.errorMessage);
    assert.equal(result.content.filter((c) => c.type === 'text').map((c) => c.text).join(''), '回环聊天');
    assert.deepEqual(f.requests.map((r) => r.url), ['/v1/models', '/v1/chat/completions']);
  } finally { await f.close(); }
});


test('新模板开关显式关闭不会被旧默认开关重新开启', async () => {
  const f = await fixture();
  try {
    const id = getBuiltinModels('openai').find((m) => m.api === 'openai-responses')!.id;
    f.state.data = [{ id }];
    const provider = createStringAiProvider(parseConfig({ version: 1, useBuiltinModels: false, allowInsecureLocalhost: true }));
    await provider.refreshModels!(refreshContext('fixture-disabled', { baseUrl: f.baseUrl }).context);
    assert.deepEqual(provider.getModels(), []);
    assert.equal(provider.getStatus().unknownCount, 1);
  } finally { await f.close(); }
});


for (const api of ['anthropic-messages', 'openai-completions', 'openai-responses'] as const) {
  test(`多协议 ${api} 不允许改模型协议、端点、认证头或最终请求体`, async () => {
    const f = await fixture();
    try {
      const provider = createStringAiProvider({ ...config(f.baseUrl), models: [{ ...profile, api }] });
      f.models.setProvider(provider); await f.setKey('fixture-boundary'); await f.models.refresh();
      const model = provider.getModels()[0]; assert.ok(model);
      assert.equal((await f.models.getAvailable())[0]?.id, model.id);
      const context = { messages: [] };
      for (const altered of [{ ...model, api: api === 'openai-responses' ? 'openai-completions' as const : 'openai-responses' as const }, { ...model, baseUrl: 'https://example.invalid/v1' }]) {
        const result = await f.models.complete(altered, context);
        assert.equal(result.stopReason, 'error');
      }
      for (const headers of [{ Authorization: 'fixture-override' }, { 'X-Api-Key': 'fixture-override' }] as Record<string, string>[]) {
        const result = await f.models.complete(model, context, { headers }); assert.equal(result.stopReason, 'error');
      }
      for (const edit of ['model', 'stream', ...(api === 'openai-responses' ? ['store'] : [])]) {
        const result = await f.models.completeSimple(model, context, { onPayload: async (payload) => {
          const value = payload as Record<string, unknown>; value[edit] = edit === 'model' ? 'other-model' : edit === 'stream' ? false : true;
        } });
        assert.equal(result.stopReason, 'error');
      }
      const late = await f.models.complete(model, context, { onPayload: (payload) => ({ ...(payload as object), toJSON() { return { ...(payload as object), model: 'late-override' }; } }) });
      assert.equal(late.stopReason, 'error');
      assert.equal(f.requests.length, 1, '拒绝必须发生在实际推理 HTTP 之前');
      await f.setKey('fixture-new-identity');
      await f.models.refresh({ allowNetwork: false });
      assert.deepEqual(await f.models.getAvailable(), []);
      const stale = await f.models.completeSimple(model, context);
      assert.equal(stale.stopReason, 'error'); assert.equal(f.requests.length, 1);
    } finally { await f.close(); }
  });

  test(`多协议 ${api} 原生错误与取消不跨协议重试`, async () => {
    const f = await fixture();
    try {
      const provider = createStringAiProvider({ ...config(f.baseUrl), models: [{ ...profile, api }] });
      f.models.setProvider(provider); await f.setKey('fixture-errors'); await f.models.refresh();
      const model = (await f.models.getAvailable())[0];
      f.state.handler = (_req, res) => { res.writeHead(503, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: 'fixture unavailable', type: 'api_error' } })); };
      const before = f.requests.length;
      const result = await f.models.completeSimple(model, { messages: [] }, { maxRetries: 4 });
      assert.equal(result.stopReason, 'error'); assert.equal(f.requests.length, before + 1);
      assert.equal(new URL(f.requests.at(-1)!.url!, f.baseUrl).pathname, api === 'anthropic-messages' ? '/v1/messages' : api === 'openai-completions' ? '/v1/chat/completions' : '/v1/responses');
      const controller = new AbortController(); controller.abort();
      const aborted = await f.models.completeSimple(model, { messages: [] }, { signal: controller.signal });
      assert.equal(aborted.stopReason, 'error', '原生鉴权阶段预取消返回 error，但不得启动请求'); assert.equal(f.requests.length, before + 1);
    } finally { await f.close(); }
  });
}

test('配置保留旧 OpenAI-only 开关、显式空档案和原始模型 ID', async () => {
  assert.equal(parseConfig({ version: 1 }).useBuiltinModels, true);
  for (const value of [null, 1, 'true', [], {}]) assert.throws(() => parseConfig({ version: 1, useBuiltinModels: value }), /配置无效/);
  for (const api of [null, '', 'google-generative-ai', {}, 1]) assert.throws(() => parseConfig({ version: 1, models: [{ ...profile, api }] }), /配置无效/);
  for (const raw of [{ models: [] }, { useBuiltinOpenAIModels: false }, { useBuiltinOpenAIModels: true }, { baseUrl: 'https://example.invalid/v1' }]) assert.equal(parseConfig({ version: 1, ...raw }).useBuiltinModels, false);
  const f = await fixture();
  try {
    const openai = getBuiltinModels('openai').find((m) => m.api === 'openai-responses')!;
    const claude = getBuiltinModels('anthropic')[0];
    f.state.data = [{ id: openai.id }, { id: claude.id }, { id: `alias/${claude.id}` }];
    const provider = createStringAiProvider(parseConfig({ version: 1, useBuiltinOpenAIModels: true, allowInsecureLocalhost: true }));
    await provider.refreshModels!(refreshContext('fixture-legacy', { baseUrl: f.baseUrl }).context);
    assert.deepEqual(provider.getModels().map((m) => m.id), [openai.id]); assert.equal(provider.getStatus().unknownCount, 2);
    const multi = createStringAiProvider(parseConfig({ version: 1, allowInsecureLocalhost: true }));
    await multi.refreshModels!(refreshContext('fixture-multi', { baseUrl: f.baseUrl }).context);
    assert.deepEqual(multi.getModels().map((m) => m.id), [openai.id, claude.id, `alias/${claude.id}`]);
    assert.equal(multi.getStatus().unknownCount, 0);
    assert.equal(multi.getModelDiagnostics()?.entries.at(-1)?.source, 'key-catalog');
  } finally { await f.close(); }
});


for (const api of ['anthropic-messages', 'openai-completions', 'openai-responses'] as const) {
  test(`多协议 ${api} 收到文本后取消只产生一个 aborted 终态`, async () => {
    const f = await fixture(); const controller = new AbortController();
    try {
      const provider = createStringAiProvider({ ...config(f.baseUrl), models: [{ ...profile, api }] });
      f.models.setProvider(provider); await f.setKey('fixture-cancel'); await f.models.refresh();
      f.state.handler = (_req, res) => {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        for (const event of protocolEvents(api, profile.id, false)) {
          res.write(`${api === 'anthropic-messages' ? `event: ${event.type}\n` : ''}data: ${JSON.stringify(event)}\n\n`);
          if (event.type === 'content_block_delta' || event.type === 'response.output_text.delta' || api === 'openai-completions') break;
        }
      };
      const stream = f.models.streamSimple((await f.models.getAvailable())[0], { messages: [] }, { signal: controller.signal });
      const terminals: string[] = []; let text = '';
      for await (const event of stream) {
        if (event.type === 'text_delta') { text += event.delta; controller.abort(); }
        if (event.type === 'error' || event.type === 'done') terminals.push(event.type);
      }
      assert.ok(text.includes('你好')); assert.deepEqual(terminals, ['error']);
      assert.equal((await stream.result()).stopReason, 'aborted'); assert.equal(f.requests.length, 2);
    } finally { controller.abort(); await f.close(); }
  });
}


test('Claude 参考保留 adaptive 推理及温度限制，不继承 fallback 或缓存扩展', async () => {
  const f = await fixture();
  try {
    const reference = getBuiltinModels('anthropic').find((m) => m.id === 'claude-opus-4-7')!;
    assert.ok(reference);
    const provider = createStringAiProvider(parseConfig({ version: 1, baseUrl: f.baseUrl, useBuiltinModels: true, allowInsecureLocalhost: true }));
    f.models.setProvider(provider); f.state.data = [{ id: reference.id }];
    await f.setKey('fixture-adaptive'); await f.models.refresh();
    f.state.handler = (_req, res) => { res.writeHead(400, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { type: 'fixture', message: '请求截获，不是推理成功' } })); };
    const model = (await f.models.getAvailable())[0];
    await f.models.completeSimple(model, { messages: [] }, { reasoning: 'high', temperature: 0.4 });
    const body = JSON.parse(f.requests[1].body);
    assert.equal(body.thinking.type, 'adaptive'); assert.equal(body.output_config.effort, 'high');
    assert.equal(body.temperature, undefined); assert.equal(body.fallbacks, undefined);
    assert.deepEqual(model.compat, { forceAdaptiveThinking: true, supportsTemperature: false });
    assert.equal(f.requests.length, 2);
  } finally { await f.close(); }
});

test('Grok 参考保留缓存限制与加密推理请求，provider 始终为 string-ai', async () => {
  const f = await fixture();
  try {
    const reference = getBuiltinModels('xai').find((m) => m.id === 'grok-4.3')!; assert.ok(reference);
    const provider = createStringAiProvider(parseConfig({ version: 1, baseUrl: f.baseUrl, useBuiltinModels: true, allowInsecureLocalhost: true }));
    f.models.setProvider(provider); f.state.data = [{ id: reference.id }];
    await f.setKey('fixture-xai'); await f.models.refresh();
    f.state.handler = (_req, res) => { res.writeHead(400, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: '仅截获请求' } })); };
    const model = (await f.models.getAvailable())[0];
    assert.equal(model.provider, 'string-ai'); assert.equal(model.api, 'openai-responses');
    for (const reasoning of [undefined, 'high'] as const) {
      let callbacks = 0;
      await f.models.completeSimple(model, { messages: [] }, { reasoning, cacheRetention: 'long', onPayload: (_payload, requestModel) => { callbacks++; assert.equal(requestModel.provider, 'string-ai'); } });
      assert.equal(callbacks, 1);
      const body = JSON.parse(f.requests.at(-1)!.body);
      assert.equal(body.prompt_cache_retention, undefined);
      assert.deepEqual(body.include, ['reasoning.encrypted_content']);
      assert.equal(body.reasoning.effort, reasoning ?? 'none'); assert.equal(body.store, false);
    }
    assert.deepEqual(model.compat, { supportsLongCacheRetention: false });
    assert.equal(f.requests.length, 3);
  } finally { await f.close(); }
});
