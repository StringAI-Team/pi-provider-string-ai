import assert from 'node:assert/strict';
import test from 'node:test';
import { createStringAiProvider } from '../src/provider.js';
import { config, fixture, profile, refreshContext } from './helpers/provider-fixture.js';
test('原生存储凭据优先于环境且状态反映已配置', async () => {
  const f = await fixture();
  try {
    f.env.key = 'fixture-env';
    await f.setKey('fixture-stored');
    const auth = await f.models.getAuth('string-ai');
    assert.equal(auth?.auth.apiKey, 'fixture-stored');
    assert.equal(auth?.source, 'stored credential');
    assert.equal(f.provider.getStatus().configured, true);
    assert.equal(JSON.stringify(f.provider.getStatus()).includes('fixture-stored'), false);
  } finally {
    await f.close();
  }
});

test('原生环境回退与取消登录不写入凭据', async () => {
  const f = await fixture();
  try {
    f.env.key = 'fixture-env';
    assert.equal((await f.models.getAuth('string-ai'))?.auth.apiKey, 'fixture-env');
    const controller = new AbortController();
    await assert.rejects(
      f.models.login('string-ai', 'api_key', {
        signal: controller.signal,
        prompt: async () => {
          controller.abort();
          return 'fixture-cancelled';
        },
        notify: () => {},
      }),
      { name: 'AbortError' },
    );
    assert.equal(await f.credentials.read('string-ai'), undefined);
    f.env.key = undefined;
    assert.equal(await f.models.getAuth('string-ai'), undefined);
    assert.equal(f.provider.getStatus().configured, false);
  } finally {
    await f.close();
  }
});

test('原生Models使用环境凭据发现精确交集且不推断未知模型能力', async () => {
  const f = await fixture();
  try {
    f.env.key = 'fixture-env';
    f.state.data = [
      { id: profile.id, display_name: '不可信名称' },
      { id: 'Fixture-model' },
      { id: 'unknown-image' },
    ];
    const result = await f.models.refresh();
    assert.equal(result.errors.size, 0);
    assert.equal(f.requests.length, 1);
    assert.equal(f.requests[0].authorization, 'Bearer fixture-env');
    assert.equal(f.requests[0].url, '/v1/models');
    const model = f.models.getModels()[0];
    assert.equal(model?.id, profile.id);
    assert.equal(model.name, profile.name);
    assert.equal(model.api, 'openai-responses');
    assert.equal(model.baseUrl, f.baseUrl);
    assert.equal(model.contextWindow, profile.contextWindow);
    assert.equal(model.maxTokens, profile.maxTokens);
    assert.equal(model.reasoning, profile.reasoning);
    assert.deepEqual(model.input, profile.input);
    assert.deepEqual(model.cost, profile.cost);
    assert.equal((await f.models.getAllAvailable()).length, 1);
    assert.equal(f.provider.getStatus().modelCount, 1);
    assert.equal(f.provider.getStatus().unknownCount, 2);
    assert.equal(typeof f.provider.getStatus().checkedAt, 'number');
    assert.equal(await f.modelsStore.read('string-ai'), undefined);
  } finally {
    await f.close();
  }
});

test('换Key前已缓存模型不能经任何可用性入口泄漏', async () => {
  const f = await fixture();
  try {
    await f.setKey('fixture-key-a');
    await f.models.refresh();
    const oldModels = f.provider.getModels();
    await f.setKey('fixture-key-b');
    assert.deepEqual(await f.models.getAvailable(), []);
    assert.deepEqual(await f.models.getAllAvailable(), []);
    assert.deepEqual(
      f.provider.filterModels?.(oldModels, { type: 'api_key', key: 'fixture-key-b' }),
      [],
    );
    assert.deepEqual(
      f.provider.filterAllModels?.(oldModels, { type: 'api_key', key: 'fixture-key-b' }),
      [],
    );
    assert.equal(f.provider.getStatus().modelCount, 0);
    f.env.key = 'fixture-key-c';
    await f.credentials.delete('string-ai');
    assert.deepEqual(await f.models.getAllAvailable(), []);
  } finally {
    await f.close();
  }
});

test('同账号网络错误保留stale且不伪装空成功', async () => {
  const f = await fixture();
  try {
    await f.setKey('fixture-key-a');
    await f.models.refresh();
    const checkedAt = f.provider.getStatus().checkedAt;
    f.state.status = 503;
    const result = await f.models.refresh();
    assert.equal((result.errors.get('string-ai') as { code?: string })?.code, 'server');
    assert.equal((await f.models.getAvailable()).length, 1);
    assert.equal(f.provider.getStatus().stale, true);
    assert.deepEqual(f.provider.getStatus().lastError, { code: 'server', status: 503 });
    assert.equal(f.provider.getStatus().checkedAt, checkedAt);
    f.state.status = 200;
    f.state.data = [];
    await f.models.refresh();
    assert.deepEqual(await f.models.getAvailable(), []);
    assert.equal(f.provider.getStatus().stale, false);
    assert.equal(f.provider.getStatus().lastError, undefined);
    assert.equal(f.provider.getStatus().unknownCount, 0);
  } finally {
    await f.close();
  }
});

test('401与403必须清除可用性并保留分类错误', async () => {
  const f = await fixture();
  try {
    await f.setKey('fixture-key-a');
    for (const [httpStatus, code] of [
      [401, 'auth'],
      [403, 'permission'],
    ] as const) {
      f.state.status = 200;
      await f.models.refresh();
      f.state.status = httpStatus;
      const result = await f.models.refresh();
      assert.equal((result.errors.get('string-ai') as { code?: string })?.code, code);
      assert.deepEqual(await f.models.getAvailable(), []);
      assert.deepEqual(await f.models.getAllAvailable(), []);
      assert.equal(f.provider.getStatus().modelCount, 0);
      assert.equal(f.provider.getStatus().stale, false);
      assert.deepEqual(f.provider.getStatus().lastError, { code, status: httpStatus });
    }
  } finally {
    await f.close();
  }
});

test('离线只用同账号内存且端点变化立即隐藏旧目录', async () => {
  const f = await fixture();
  try {
    await f.setKey('fixture-key-a');
    await f.models.refresh();
    await f.models.refresh({ allowNetwork: false });
    assert.equal(f.requests.length, 1);
    assert.equal((await f.models.getAvailable()).length, 1);
    const { context, publications } = refreshContext('fixture-key-a', {
      allowNetwork: false,
      baseUrl: 'https://other.invalid/v1',
    });
    await f.provider.refreshModels!(context);
    assert.equal(f.requests.length, 1);
    assert.deepEqual(f.provider.getModels(), []);
    assert.ok(publications.every((p) => p.persist === undefined));
    const restarted = createStringAiProvider(config(f.baseUrl));
    await restarted.refreshModels!({
      ...context,
      baseUrl: f.baseUrl,
      stored: { models: f.provider.getModels() },
    });
    assert.deepEqual(restarted.getModels(), []);
    const unconfigured = createStringAiProvider(config());
    await unconfigured.refreshModels!(refreshContext().context);
    assert.deepEqual(unconfigured.getModels(), []);
  } finally {
    await f.close();
  }
});

test('原生publish拒绝提交不能改变目录', async () => {
  const f = await fixture();
  try {
    await f.setKey('fixture-key-a');
    await f.models.refresh();
    const before = f.provider.getStatus();
    const { context } = refreshContext('fixture-key-a', { publish: async () => false });
    await f.provider.refreshModels!(context);
    assert.deepEqual(f.provider.getStatus(), before);
    assert.equal(f.requests.length, 1);
  } finally {
    await f.close();
  }
});

test('同身份并发共享目录GET但仅最新宿主发布可提交', async () => {
  const f = await fixture();
  try {
    await f.setKey('fixture-key-a'); await f.models.getAuth('string-ai');
    let received!: () => void; const ready = new Promise<void>((resolve) => { received = resolve; });
    let response!: import('node:http').ServerResponse;
    f.state.handler = (_req, res) => { response = res; received(); };
    const first = f.provider.refreshModels!(refreshContext().context); await ready;
    let publications = 0;
    const second = f.provider.refreshModels!(refreshContext('fixture-key-a', { publish: async (publication) => {
      publications++; if (publications > 1) return false; publication.update?.(); return true;
    } }).context);
    await new Promise((resolve) => setTimeout(resolve, 20));
    response.end(JSON.stringify({ data: [{ id: profile.id }] }));
    await Promise.all([first, second]);
    assert.equal(f.requests.length, 1); assert.equal(publications, 2);
    assert.deepEqual(f.provider.getModels(), []); assert.equal(f.provider.getStatus().modelCount, 0);
  } finally { await f.close(); }
});

test('旧Key晚到成功不能在切回账号时复活未提交目录', async () => {
  const f = await fixture();
  try {
    await f.setKey('fixture-key-a');
    await f.models.getAuth('string-ai');
    let response!: import('node:http').ServerResponse;
    let started!: () => void;
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    f.state.handler = (_req, res) => {
      response = res;
      started();
    };
    const first = assert.rejects(f.provider.refreshModels!(refreshContext().context), { code: 'cancelled' });
    await ready;
    await f.setKey('fixture-key-b');
    await f.models.getAvailable();
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ data: [{ id: profile.id }] }));
    await first;
    await f.setKey('fixture-key-a');
    assert.deepEqual(await f.models.getAvailable(), []);
  } finally {
    await f.close();
  }
});

test('迟到的环境认证结果不能覆盖后发的存储凭据状态', async () => {
  const f = await fixture();
  try {
    let finish!: (key: string) => void;
    const pendingKey = new Promise<string>((resolve) => {
      finish = resolve;
    });
    const auth = f.provider.auth.apiKey!;
    const old = auth.resolve({
      ctx: { env: async () => pendingKey, fileExists: async () => false },
      signal: new AbortController().signal,
    });
    await f.setKey('fixture-key-b');
    await f.models.refresh();
    finish('fixture-key-a');
    await old;
    assert.equal(f.provider.getStatus().modelCount, 1);
    assert.equal(
      f.provider.filterModels!(f.provider.getModels(), { type: 'api_key', key: 'fixture-key-b' })
        .length,
      1,
    );
  } finally {
    await f.close();
  }
});

test('直接刷新使用上下文有效凭据且首轮失败状态可见', async () => {
  const f = await fixture();
  try {
    f.state.status = 429;
    await assert.rejects(f.provider.refreshModels!(refreshContext().context), {
      code: 'rate_limit',
      status: 429,
    });
    assert.equal(f.provider.getStatus().configured, true);
    assert.deepEqual(f.provider.getStatus().lastError, { code: 'rate_limit', status: 429 });
    assert.equal(f.provider.getStatus().stale, false);
    assert.equal(f.provider.getStatus().checkedAt, undefined);
    f.state.status = 200;
    await f.provider.refreshModels!(refreshContext().context);
    assert.equal(f.provider.getModels().length, 1);
    assert.equal(f.provider.getStatus().lastError, undefined);
  } finally {
    await f.close();
  }
});

test('状态快照不能被调用者篡改', async () => {
  const f = await fixture();
  try {
    f.state.status = 429;
    await assert.rejects(f.provider.refreshModels!(refreshContext().context));
    const snapshot = f.provider.getStatus();
    snapshot.lastError!.code = '伪造';
    assert.equal(f.provider.getStatus().lastError?.code, 'rate_limit');
  } finally {
    await f.close();
  }
});

test('显式拒绝非HTTP传输而不是静默切换', async () => {
  const f = await fixture();
  try {
    await f.setKey('fixture-key-a');
    await f.models.refresh();
    const model = f.models.getModels()[0];
    for (const transport of ['websocket', 'websocket-cached'] as const) {
      const result = await f.models.complete(model, { messages: [] }, { transport });
      assert.equal(result.stopReason, 'error');
      assert.match(result.errorMessage ?? '', /仅支持 HTTP\/SSE/);
    }
    assert.equal(f.requests.length, 1);
  } finally {
    await f.close();
  }
});

test('Responses推理禁止调用方开启自动重试', async () => {
  const f = await fixture();
  try {
    await f.setKey('fixture-key-a');
    await f.models.refresh();
    f.state.handler = (_req, res) => {
      res.writeHead(503, { 'content-type': 'application/json', 'retry-after-ms': '1' });
      res.end(JSON.stringify({ error: { message: 'fixture failure' } }));
    };
    const result = await f.models.complete(
      f.models.getModels()[0],
      { messages: [] },
      { maxRetries: 2 },
    );
    assert.equal(result.stopReason, 'error');
    assert.equal(f.requests.filter((request) => request.method === 'POST').length, 1);
    assert.equal(f.requests.at(-1)?.url, '/v1/responses');
  } finally {
    await f.close();
  }
});

test('带Key的Responses请求拒绝同源重定向且不跨协议重发', async () => {
  const f = await fixture();
  try {
    await f.setKey('fixture-key-a');
    await f.models.refresh();
    f.state.handler = (req, res) => {
      if (req.url === '/v1/responses') {
        res.writeHead(307, { location: '/capture' });
        res.end();
      } else {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{}');
      }
    };
    const result = await f.models.completeSimple(f.models.getModels()[0], { messages: [] });
    assert.equal(result.stopReason, 'error');
    assert.deepEqual(
      f.requests.map((request) => request.url),
      ['/v1/models', '/v1/responses'],
    );
  } finally {
    await f.close();
  }
});

test('手持旧模型与新Key不得绕过可用性过滤发起推理', async () => {
  const f = await fixture();
  try {
    await f.setKey('fixture-key-a');
    await f.models.refresh();
    const model = f.models.getModels()[0];
    await f.setKey('fixture-key-b');
    const result = await f.models.complete(model, { messages: [] });
    assert.equal(result.stopReason, 'error');
    assert.match(result.errorMessage ?? '', /尚未确认/);
    assert.equal(f.requests.length, 1);
  } finally {
    await f.close();
  }
});

test('原生Responses适配器解析SSE文本且没有自写协议回退', async () => {
  const f = await fixture();
  try {
    await f.setKey('fixture-key-a');
    await f.models.refresh();
    f.state.handler = (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const item = {
        id: 'msg_fixture',
        type: 'message',
        role: 'assistant',
        status: 'completed',
        content: [{ type: 'output_text', text: '你好', annotations: [] }],
      };
      const events = [
        {
          type: 'response.created',
          response: { id: 'resp_fixture', status: 'in_progress', output: [] },
        },
        {
          type: 'response.output_item.added',
          output_index: 0,
          item: { ...item, content: [], status: 'in_progress' },
        },
        {
          type: 'response.content_part.added',
          item_id: item.id,
          output_index: 0,
          content_index: 0,
          part: { type: 'output_text', text: '', annotations: [] },
        },
        {
          type: 'response.output_text.delta',
          item_id: item.id,
          output_index: 0,
          content_index: 0,
          delta: '你好',
        },
        { type: 'response.output_item.done', output_index: 0, item },
        {
          type: 'response.completed',
          response: {
            id: 'resp_fixture',
            status: 'completed',
            output: [item],
            usage: {
              input_tokens: 2,
              output_tokens: 1,
              total_tokens: 3,
              input_tokens_details: { cached_tokens: 0 },
            },
          },
        },
      ];
      for (const event of events) res.write(`data: ${JSON.stringify(event)}\n\n`);
      res.end();
    };
    for (const simple of [false, true]) {
      const result = simple
        ? await f.models.completeSimple(
            f.models.getModels()[0],
            { messages: [] },
            { transport: 'sse' },
          )
        : await f.models.complete(f.models.getModels()[0], { messages: [] }, { transport: 'auto' });
      assert.equal(result.stopReason, 'stop');
      assert.ok(result.content.some((item) => item.type === 'text' && item.text === '你好'));
      assert.equal(result.usage.input, 2);
      assert.equal(result.api, 'openai-responses');
    }
    assert.deepEqual(
      f.requests.map((request) => request.url),
      ['/v1/models', '/v1/responses', '/v1/responses'],
    );
  } finally {
    await f.close();
  }
});

test('认证头不能覆盖已确认Key绕过目录身份', async () => {
  const f = await fixture();
  try {
    await f.setKey('fixture-key-a');
    await f.models.refresh();
    const model = f.models.getModels()[0];
    const result = await f.models.complete(
      model,
      { messages: [] },
      { headers: { Authorization: 'Bearer fixture-key-b' } },
    );
    assert.equal(result.stopReason, 'error');
    assert.match(result.errorMessage ?? '', /认证头/);
    assert.equal(f.requests.length, 1);
  } finally {
    await f.close();
  }
});

test('取消中的刷新保留原目录且晚到响应不改变状态', async () => {
  const f = await fixture();
  try {
    await f.setKey('fixture-key-a');
    await f.models.refresh();
    const before = f.provider.getStatus();
    const controller = new AbortController();
    let release!: () => void;
    const received = new Promise<void>((resolve) => {
      release = resolve;
    });
    let response!: import('node:http').ServerResponse;
    f.state.handler = (_req, res) => {
      response = res;
      release();
    };
    const pending = f.provider.refreshModels!(
      refreshContext('fixture-key-a', { signal: controller.signal }).context,
    );
    await received;
    controller.abort('不应暴露的取消原因');
    await assert.rejects(pending, { code: 'cancelled' });
    response.end(JSON.stringify({ data: [] }));
    assert.deepEqual(f.provider.getStatus(), before);
    assert.equal(f.provider.getModels().length, 1);
  } finally {
    await f.close();
  }
});

test('同账号断网与限流无效目录保留stale且错误脱敏', async () => {
  const f = await fixture();
  try {
    await f.setKey('fixture-key-a');
    await f.models.refresh();
    for (const [code, handler] of [
      [
        'network',
        (req: import('node:http').IncomingMessage, _res: import('node:http').ServerResponse) =>
          req.socket.destroy(),
      ],
      [
        'rate_limit',
        (_req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => {
          res.writeHead(429);
          res.end('fixture-key-a secret body');
        },
      ],
      [
        'invalid_catalog',
        (_req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => {
          res.writeHead(200);
          res.end('fixture-key-a invalid JSON');
        },
      ],
    ] as const) {
      f.state.handler = handler;
      const result = await f.models.refresh({ force: true });
      assert.equal((result.errors.get('string-ai') as { code?: string })?.code, code);
      assert.equal(f.provider.getStatus().stale, true);
      assert.equal(f.provider.getModels().length, 1);
      assert.equal(JSON.stringify(f.provider.getStatus()).includes('fixture-key-a'), false);
      assert.equal(String(result.errors.get('string-ai')).includes('fixture-key-a'), false);
    }
  } finally {
    await f.close();
  }
});

test('新环境Key离线不能继承旧Key目录', async () => {
  const f = await fixture();
  try {
    f.env.key = 'fixture-env-a';
    await f.models.refresh();
    f.env.key = 'fixture-env-b';
    await f.models.refresh({ allowNetwork: false });
    assert.deepEqual(await f.models.getAvailable(), []);
    assert.deepEqual(await f.models.getAllAvailable(), []);
    assert.equal(f.requests.length, 1);
    f.env.key = undefined;
    assert.deepEqual(await f.models.getAvailable(), []);
    assert.equal(f.provider.getStatus().configured, false);
  } finally {
    await f.close();
  }
});

test('被本地代次淘汰的延迟publish不能继续联网', async () => {
  const f = await fixture();
  try {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const firstContext = refreshContext('fixture-key-a', {
      publish: async (publication) => {
        await gate;
        publication.update?.();
        return true;
      },
    }).context;
    const first = f.provider.refreshModels!(firstContext);
    await f.provider.refreshModels!(
      refreshContext('fixture-key-b', { allowNetwork: false }).context,
    );
    release();
    await first;
    assert.equal(f.requests.length, 0);
    assert.deepEqual(f.provider.getModels(), []);
  } finally {
    await f.close();
  }
});

test('排队中的Responses在发送前换Key不得继续携带旧Key', async () => {
  const f = await fixture();
  try {
    await f.setKey('fixture-key-a');
    await f.models.refresh();
    let resume!: () => void;
    let reached!: () => void;
    const gate = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const ready = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const pending = f.models.complete(
      f.models.getModels()[0],
      { messages: [] },
      {
        onPayload: async () => {
          reached();
          await gate;
        },
      },
    );
    await ready;
    await f.setKey('fixture-key-b');
    await f.models.getAvailable();
    resume();
    const result = await pending;
    assert.equal(result.stopReason, 'error');
    assert.equal(f.requests.length, 1);
  } finally {
    await f.close();
  }
});

test('原生过滤支持宿主复制的模型对象但拒绝未知ID', async () => {
  const f = await fixture();
  try {
    await f.setKey('fixture-key-a');
    await f.models.refresh();
    const copies = structuredClone(f.provider.getModels());
    const credential = { type: 'api_key', key: 'fixture-key-a' } as const;
    assert.equal(f.provider.filterModels!(copies, credential).length, 1);
    assert.equal(f.provider.filterAllModels!(copies, credential).length, 1);
    assert.deepEqual(
      f.provider.filterModels!([{ ...copies[0], id: 'not-confirmed' }], credential),
      [],
    );
  } finally {
    await f.close();
  }
});

test('外部改写返回模型不能污染内部已确认目录', async () => {
  const f = await fixture();
  try {
    await f.setKey('fixture-key-a');
    await f.models.refresh();
    const listed = f.provider.getModels();
    listed[0].id = 'changed-unconfirmed';
    listed[0].cost.input = 999;
    assert.equal(f.provider.getModels()[0].id, profile.id);
    assert.equal(f.provider.getModels()[0].cost.input, profile.cost.input);
    assert.deepEqual(
      f.provider.filterModels!(listed, { type: 'api_key', key: 'fixture-key-a' }),
      [],
    );
  } finally {
    await f.close();
  }
});

test('配置端点仅允许显式授权的回环HTTP', () => {
  assert.throws(
    () =>
      createStringAiProvider({ ...config('http://127.0.0.1:1/v1'), allowInsecureLocalhost: false }),
    /配置无效/,
  );
  assert.throws(
    () =>
      createStringAiProvider({
        ...config('http://example.invalid/v1'),
        allowInsecureLocalhost: true,
      }),
    /配置无效/,
  );
});

test('刷新覆盖端点仍遵守禁用不安全HTTP的配置', async () => {
  const provider = createStringAiProvider({
    ...config('https://fixture.invalid/v1'),
    allowInsecureLocalhost: false,
  });
  const { context } = refreshContext('fixture-key-a', {
    allowNetwork: false,
    baseUrl: 'http://127.0.0.1:1/v1',
  });
  await assert.rejects(provider.refreshModels!(context), /配置无效/);
});

test('原生Models并发换Key仅发布后发账号目录', async () => {
  const f = await fixture();
  try {
    await f.setKey('fixture-key-a');
    let started!: () => void;
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    let response!: import('node:http').ServerResponse;
    f.state.handler = (req, res) => {
      if (req.headers.authorization === 'Bearer fixture-key-a') {
        response = res;
        started();
      } else {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ data: [] }));
      }
    };
    const first = f.models.refresh();
    await ready;
    await f.setKey('fixture-key-b');
    const second = await f.models.refresh();
    assert.equal(second.errors.size, 0);
    response.end(JSON.stringify({ data: [{ id: profile.id }] }));
    await first;
    assert.deepEqual(await f.models.getAvailable(), []);
    assert.equal(f.provider.getStatus().modelCount, 0);
    assert.equal(f.requests.length, 2);
  } finally {
    await f.close();
  }
});

test('新目录移除单个模型时不保留静态配置基线', async () => {
  const f = await fixture();
  try {
    const cfg = config(f.baseUrl);
    cfg.models.push({ ...structuredClone(profile), id: 'second-fixture' });
    const provider = createStringAiProvider(cfg);
    f.state.data = [{ id: profile.id }, { id: 'second-fixture' }];
    await provider.refreshModels!(refreshContext().context);
    assert.equal(provider.getModels().length, 2);
    f.state.data = [{ id: 'second-fixture' }];
    await provider.refreshModels!(refreshContext().context);
    assert.deepEqual(
      provider.getModels().map((model) => model.id),
      ['second-fixture'],
    );
    const restart = createStringAiProvider(cfg);
    await restart.refreshModels!(
      refreshContext('fixture-key-a', {
        allowNetwork: false,
        stored: { models: provider.getModels(), checkedAt: Date.now() },
      }).context,
    );
    assert.deepEqual(restart.getModels(), []);
  } finally {
    await f.close();
  }
});

test('已撤销目录随后网络失败不能标成可用stale缓存', async () => {
  const f = await fixture();
  try {
    await f.setKey('fixture-key-a');
    await f.models.refresh();
    f.state.status = 401;
    await f.models.refresh();
    f.state.status = 503;
    await f.models.refresh();
    assert.equal(f.provider.getStatus().stale, false);
    assert.deepEqual(await f.models.getAvailable(), []);
  } finally {
    await f.close();
  }
});

test('直接刷新采用新凭据后旧认证解析不得覆盖', async () => {
  const f = await fixture();
  try {
    let finish!: (key: string) => void;
    const pendingKey = new Promise<string>((resolve) => {
      finish = resolve;
    });
    const old = f.provider.auth.apiKey!.resolve({
      ctx: { env: async () => pendingKey, fileExists: async () => false },
      signal: new AbortController().signal,
    });
    await f.provider.refreshModels!(refreshContext('fixture-key-b').context);
    finish('fixture-key-a');
    await old;
    assert.equal(f.provider.getStatus().modelCount, 1);
    assert.equal(
      f.provider.filterModels!(f.provider.getModels(), { type: 'api_key', key: 'fixture-key-b' })
        .length,
      1,
    );
  } finally {
    await f.close();
  }
});

test('构造时固定配置快照，不接收调用者的后续静默修改', async () => {
  const f = await fixture();
  try {
    const cfg = config(f.baseUrl);
    const provider = createStringAiProvider(cfg);
    cfg.models[0].contextWindow = 999999;
    cfg.models[0].cost.input = 999;
    await provider.refreshModels!(refreshContext().context);
    assert.equal(provider.getModels()[0].contextWindow, profile.contextWindow);
    assert.equal(provider.getModels()[0].cost.input, profile.cost.input);
  } finally {
    await f.close();
  }
});

test('推理注入fetch仍强制禁止重定向并维持SSE', async () => {
  const f = await fixture();
  try {
    await f.setKey('fixture-key-a');
    await f.models.refresh();
    let calls = 0;
    const result = await f.models.completeSimple(
      f.models.getModels()[0],
      { messages: [] },
      {
        fetch: async (_input, init) => {
          calls++;
          assert.equal(init?.redirect, 'error');
          return new Response('{}', { status: 503 });
        },
        maxRetries: 10,
      },
    );
    assert.equal(result.stopReason, 'error');
    assert.equal(calls, 1);
    assert.equal(f.requests.length, 1);
  } finally {
    await f.close();
  }
});

test('超时目录刷新按timeout分类且保留同账号缓存', async () => {
  const f = await fixture();
  try {
    const provider = createStringAiProvider({ ...config(f.baseUrl), timeoutMs: 200 });
    await provider.refreshModels!(refreshContext().context);
    f.state.handler = () => {};
    await assert.rejects(provider.refreshModels!(refreshContext().context), { code: 'timeout' });
    assert.equal(provider.getStatus().stale, true);
    assert.equal(provider.getStatus().lastError?.code, 'timeout');
    assert.equal(provider.getModels().length, 1);
  } finally {
    await f.close();
  }
});

test('发布被撤销时状态与模型不得提前改变', async () => {
  const f = await fixture();
  try {
    await f.setKey('fixture-key-a');
    await f.models.refresh();
    const before = f.provider.getStatus();
    let calls = 0;
    f.state.data = [];
    await f.provider.refreshModels!(
      refreshContext('fixture-key-a', {
        publish: async (publication) => {
          calls++;
          if (calls > 1) return false;
          publication.update?.();
          return true;
        },
      }).context,
    );
    assert.equal(calls, 2);
    assert.deepEqual(f.provider.getStatus(), before);
    assert.equal(f.provider.getModels().length, 1);
  } finally {
    await f.close();
  }
});

test('未配置baseUrl时即便有Key也不触发任何fetch', async (t) => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    throw new Error('不应联网');
  });
  const provider = createStringAiProvider(config());
  await provider.refreshModels!(refreshContext().context);
  assert.equal(calls, 0);
  assert.equal(provider.getStatus().configured, false);
});

test('状态configured采用宿主提供的有效端点', async () => {
  const f = await fixture();
  try {
    const provider = createStringAiProvider(config());
    await provider.refreshModels!(refreshContext('fixture-key-a', { baseUrl: f.baseUrl }).context);
    assert.equal(provider.getStatus().configured, true);
    assert.equal(provider.getStatus().unknownCount, 1);
  } finally {
    await f.close();
  }
});

test('初始状态脱敏且未配置', () => {
  const provider = createStringAiProvider({
    version: 1,
    models: [],
    allowInsecureLocalhost: false,
    timeoutMs: 10000,
  });
  assert.deepEqual(provider.getStatus(), {
    configured: false,
    modelCount: 0,
    unknownCount: 0,
    stale: false,
  });
});

test('未配置端点时可注册原生登录，但不注册猜测模型', async () => {
  const provider = createStringAiProvider({
    version: 1,
    models: [],
    allowInsecureLocalhost: false,
    timeoutMs: 10000,
  });
  assert.equal(provider.id, 'string-ai');
  assert.equal(provider.name, 'String AI');
  assert.deepEqual(provider.getModels(), []);
  assert.ok(provider.auth.apiKey?.login);
  assert.equal(provider.auth.oauth, undefined);
  const credential = await provider.auth.apiKey.login({
    signal: new AbortController().signal,
    prompt: async (prompt) => {
      assert.equal(prompt.type, 'secret');
      return 'fixture-key-only';
    },
    notify: () => {},
  });
  assert.deepEqual(credential, { type: 'api_key', key: 'fixture-key-only' });
});
