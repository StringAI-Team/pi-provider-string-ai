import test from 'node:test';
import assert from 'node:assert/strict';
import { catalogServer } from './helpers/catalog-server.js';

test('合法空目录返回空数组', async () => {
  const { parseCatalog } = await import('../src/catalog.js');
  assert.deepEqual(parseCatalog({ object: 'list', data: [] }), []);
});

test('目录错误类保留机器分类和可选HTTP状态但不携带服务正文', async () => {
  const { CatalogError } = await import('../src/catalog.js');
  const error = new CatalogError('auth', 401);
  assert.ok(error instanceof Error);
  assert.equal(error.name, 'CatalogError');
  assert.equal(error.code, 'auth');
  assert.equal(error.status, 401);
  assert.equal(new CatalogError('network').status, undefined);
  assert.equal('cause' in error, false);
});

test('目录顶层与data必须为正确结构，失败不能返回空列表', async () => {
  const { parseCatalog, CatalogError } = await import('../src/catalog.js');
  for (const raw of [null, [], 'secret', {}, { data: null }, { data: {} }, { data: 'secret' }]) {
    assert.throws(
      () => parseCatalog(raw),
      (error: unknown) => error instanceof CatalogError && error.code === 'invalid_catalog',
    );
  }
});

test('目录保留原始ID与有效能力字段且同ID只保留首次条目', async () => {
  const { parseCatalog } = await import('../src/catalog.js');
  assert.deepEqual(
    parseCatalog({
      data: [
        { id: 'Case/模型:1', display_name: '首个名称', context_window: 123, price: 999 },
        { id: 'Case/模型:1', display_name: '重复名称' },
        { id: 'other', name: '忽略非约定字段' },
      ],
    }),
    [{ id: 'Case/模型:1', name: '首个名称', contextWindow: 123 }, { id: 'other' }],
  );
});

test('目录条目与ID不合法时拒绝整份目录且不修复ID', async () => {
  const { parseCatalog, CatalogError } = await import('../src/catalog.js');
  for (const item of [
    null,
    [],
    'secret',
    {},
    ...[null, 3, '', ' ', ' x', 'x ', 'x\n', 'x\u0000', 'x\u007f', 'x\u0085', 'x'.repeat(257)].map(
      (id) => ({ id }),
    ),
  ]) {
    assert.throws(
      () => parseCatalog({ data: [{ id: 'valid' }, item] }),
      (error: unknown) =>
        error instanceof CatalogError &&
        error.code === 'invalid_catalog' &&
        !error.message.includes('secret'),
    );
  }
  assert.deepEqual(parseCatalog({ data: [{ id: 'x'.repeat(256) }] }), [{ id: 'x'.repeat(256) }]);
});

test('无效可选显示名称被省略而不回显为名称', async () => {
  const { parseCatalog } = await import('../src/catalog.js');
  for (const display_name of [
    null,
    42,
    {},
    [],
    '',
    ' ',
    ' secret',
    'secret\n',
    'secret\u0000',
    'secret\u007f',
  ]) {
    assert.deepEqual(parseCatalog({ data: [{ id: 'valid', display_name }] }), [{ id: 'valid' }]);
  }
});

test('目录最多1000条且在去重前检查数量', async () => {
  const { parseCatalog, CatalogError } = await import('../src/catalog.js');
  assert.equal(
    parseCatalog({ data: Array.from({ length: 1000 }, (_, i) => ({ id: `test-${i}` })) }).length,
    1000,
  );
  assert.throws(
    () => parseCatalog({ data: Array.from({ length: 1001 }, () => ({ id: 'same' })) }),
    (error: unknown) => error instanceof CatalogError && error.code === 'too_large',
  );
});

test('真实回环HTTP仅GET规范化models路径并发送Bearer且不带client_version', async () => {
  const { discoverModels } = await import('../src/catalog.js');
  await using server = await catalogServer((_request, response) => {
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ data: [{ id: 'fixture-model', display_name: '测试模型' }] }));
  });
  assert.deepEqual(
    await discoverModels({
      baseUrl: `${server.baseUrl}/prefix/`,
      apiKey: 'fictional-test-key',
      signal: new AbortController().signal,
      timeoutMs: 1000,
    }),
    [{ id: 'fixture-model', name: '测试模型' }],
  );
  assert.equal(server.requests.length, 1);
  assert.equal(server.requests[0].method, 'GET');
  assert.equal(server.requests[0].url, '/prefix/v1/models');
  assert.equal(server.requests[0].authorization, 'Bearer fictional-test-key');
  assert.equal(
    Object.keys(server.requests[0].headers).some(
      (key) => key.includes('client_version') || key.includes('client-version'),
    ),
    false,
  );
});

test('发现请求禁止重定向并允许注入fetch检查请求契约', async () => {
  const { discoverModels } = await import('../src/catalog.js');
  let count = 0;
  const injected: typeof fetch = async (url, init) => {
    count++;
    assert.equal(url, 'https://example.invalid/v1/models');
    assert.equal(init?.method, 'GET');
    assert.equal(init?.redirect, 'error');
    assert.deepEqual(init?.headers, { Authorization: 'Bearer fictional-test-key' });
    return Response.json({ data: [] });
  };
  assert.deepEqual(
    await discoverModels({
      baseUrl: 'https://example.invalid/v1/',
      apiKey: 'fictional-test-key',
      signal: new AbortController().signal,
      timeoutMs: 1000,
      fetch: injected,
    }),
    [],
  );
  assert.equal(count, 1);
});

test('HTTP失败按状态分类且不重试或读取返回正文', async () => {
  const { discoverModels, CatalogError } = await import('../src/catalog.js');
  const cases = [
    [401, 'auth'],
    [403, 'permission'],
    [429, 'rate_limit'],
    [500, 'server'],
    [503, 'server'],
    [400, 'http'],
    [404, 'http'],
  ] as const;
  for (const [status, code] of cases) {
    await using server = await catalogServer((_request, response) => {
      response.writeHead(status, { 'x-secret-header': 'fictional-secret' });
      response.end('fictional-secret 服务原始报错');
    });
    await assert.rejects(
      discoverModels({
        baseUrl: server.baseUrl,
        apiKey: 'fictional-secret',
        signal: new AbortController().signal,
        timeoutMs: 1000,
      }),
      (error: unknown) => {
        assert.ok(error instanceof CatalogError);
        assert.equal(error.code, code);
        assert.equal(error.status, status);
        assert.equal(error.message.includes('fictional-secret'), false);
        assert.equal(error.message.includes('原始报错'), false);
        assert.equal('cause' in error, false);
        return true;
      },
    );
    assert.equal(server.requests.length, 1);
  }
});

test('网络失败和真实HTTP重定向均脱敏为network且不重试', async () => {
  const { discoverModels, CatalogError } = await import('../src/catalog.js');
  const safeNetwork = (error: unknown) =>
    error instanceof CatalogError &&
    error.code === 'network' &&
    !error.message.includes('fictional-secret') &&
    !('cause' in error);
  let count = 0;
  const injected: typeof fetch = async () => {
    count++;
    throw new Error('fictional-secret 原始网络错误');
  };
  await assert.rejects(
    discoverModels({
      baseUrl: 'https://example.invalid',
      apiKey: 'fictional-secret',
      signal: new AbortController().signal,
      timeoutMs: 1000,
      fetch: injected,
    }),
    safeNetwork,
  );
  assert.equal(count, 1);
  await using server = await catalogServer((_request, response) => {
    response.writeHead(302, { Location: '/fictional-secret' });
    response.end();
  });
  await assert.rejects(
    discoverModels({
      baseUrl: server.baseUrl,
      apiKey: 'fictional-secret',
      signal: new AbortController().signal,
      timeoutMs: 1000,
    }),
    safeNetwork,
  );
  assert.equal(server.requests.length, 1);
});

test('成功HTTP的非法JSON必须归类为invalid_catalog而非空结果', async () => {
  const { discoverModels, CatalogError } = await import('../src/catalog.js');
  await using server = await catalogServer((_request, response) =>
    response.end('fictional-secret 非JSON正文'),
  );
  await assert.rejects(
    discoverModels({
      baseUrl: server.baseUrl,
      apiKey: 'fictional-secret',
      signal: new AbortController().signal,
      timeoutMs: 1000,
    }),
    (error: unknown) =>
      error instanceof CatalogError &&
      error.code === 'invalid_catalog' &&
      !error.message.includes('fictional-secret'),
  );
});

test('已取消的发现不发送请求且不泄露取消原因', async () => {
  const { discoverModels, CatalogError } = await import('../src/catalog.js');
  const controller = new AbortController();
  controller.abort(new Error('fictional-secret 取消原因'));
  let count = 0;
  const injected: typeof fetch = async () => {
    count++;
    return Response.json({ data: [] });
  };
  await assert.rejects(
    discoverModels({
      baseUrl: 'https://example.invalid',
      apiKey: 'fictional-secret',
      signal: controller.signal,
      timeoutMs: 1000,
      fetch: injected,
    }),
    (error: unknown) =>
      error instanceof CatalogError &&
      error.code === 'cancelled' &&
      !error.message.includes('fictional-secret'),
  );
  assert.equal(count, 0);
});

test('请求进行中取消会中止真实HTTP并返回cancelled', async () => {
  const { discoverModels, CatalogError } = await import('../src/catalog.js');
  const controller = new AbortController();
  await using server = await catalogServer((_request, response) => {
    controller.abort(new Error('fictional-secret'));
    const fallback = setTimeout(() => response.end('{"data":[]}'), 80);
    response.once('close', () => clearTimeout(fallback));
  });
  await assert.rejects(
    discoverModels({
      baseUrl: server.baseUrl,
      apiKey: 'fictional-test-key',
      signal: controller.signal,
      timeoutMs: 1000,
    }),
    (error: unknown) =>
      error instanceof CatalogError &&
      error.code === 'cancelled' &&
      !error.message.includes('fictional-secret'),
  );
  assert.equal(server.requests.length, 1);
});

test('等待响应头和等待响应体均受超时限制', async () => {
  const { discoverModels, CatalogError } = await import('../src/catalog.js');
  for (const flushHeaders of [false, true]) {
    await using server = await catalogServer((_request, response) => {
      if (flushHeaders) {
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.flushHeaders();
        response.write('{"data":');
      }
      const fallback = setTimeout(() => response.end(flushHeaders ? '[]}' : '{"data":[]}'), 150);
      response.once('close', () => clearTimeout(fallback));
    });
    await assert.rejects(
      discoverModels({
        baseUrl: server.baseUrl,
        apiKey: 'fictional-test-key',
        signal: new AbortController().signal,
        timeoutMs: 25,
      }),
      (error: unknown) => error instanceof CatalogError && error.code === 'timeout',
    );
    assert.equal(server.requests.length, 1);
  }
});

test('Content-Length超出1MiB直接返回too_large', async () => {
  const { discoverModels, CatalogError } = await import('../src/catalog.js');
  await using server = await catalogServer((_request, response) => {
    response.writeHead(200, { 'Content-Length': String(1024 * 1024 + 1) });
    response.end(' '.repeat(1024 * 1024 + 1));
  });
  await assert.rejects(
    discoverModels({
      baseUrl: server.baseUrl,
      apiKey: 'fictional-test-key',
      signal: new AbortController().signal,
      timeoutMs: 1000,
    }),
    (error: unknown) => error instanceof CatalogError && error.code === 'too_large',
  );
});

test('真实chunked响应按实际字节限流且恰好1MiB可通过', async () => {
  const { discoverModels, CatalogError } = await import('../src/catalog.js');
  const prefix = '{"data":[]}';
  const exact = prefix + ' '.repeat(1024 * 1024 - Buffer.byteLength(prefix));
  await using exactServer = await catalogServer((_request, response) => {
    response.write(exact.slice(0, 100));
    response.end(exact.slice(100));
  });
  assert.deepEqual(
    await discoverModels({
      baseUrl: exactServer.baseUrl,
      apiKey: 'fictional-test-key',
      signal: new AbortController().signal,
      timeoutMs: 2000,
    }),
    [],
  );
  await using largeServer = await catalogServer((_request, response) => {
    response.write('{"data":[],"extra":"');
    response.write('汉'.repeat(350000));
    response.end('"}');
  });
  await assert.rejects(
    discoverModels({
      baseUrl: largeServer.baseUrl,
      apiKey: 'fictional-test-key',
      signal: new AbortController().signal,
      timeoutMs: 2000,
    }),
    (error: unknown) => error instanceof CatalogError && error.code === 'too_large',
  );
});

test('注入fetch忽略信号时仍按时取消并清理晚到响应体', async () => {
  const { discoverModels, CatalogError } = await import('../src/catalog.js');
  let cancelled = false;
  let release!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => {
    release = resolve;
  });
  const injected: typeof fetch = () => pending;
  const fallback = setTimeout(() => release(new Response('{"data":[]}')), 120);
  try {
    await assert.rejects(
      discoverModels({
        baseUrl: 'https://example.invalid',
        apiKey: 'fictional-test-key',
        signal: new AbortController().signal,
        timeoutMs: 15,
        fetch: injected,
      }),
      (error: unknown) => error instanceof CatalogError && error.code === 'timeout',
    );
    release(
      new Response(
        new ReadableStream<Uint8Array>({
          cancel() {
            cancelled = true;
          },
        }),
      ),
    );
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(cancelled, true);
  } finally {
    clearTimeout(fallback);
  }
});

test('注入响应流忽略信号时读取阶段仍按时取消', async () => {
  const { discoverModels, CatalogError } = await import('../src/catalog.js');
  for (const cancellation of ['timeout', 'cancelled'] as const) {
    const controller = new AbortController();
    let cancelled = false;
    let fallback: ReturnType<typeof setTimeout> | undefined;
    const stream = new ReadableStream<Uint8Array>({
      start(streamController) {
        fallback = setTimeout(() => {
          streamController.enqueue(new TextEncoder().encode('{"data":[]}'));
          streamController.close();
        }, 150);
      },
      cancel() {
        cancelled = true;
        clearTimeout(fallback);
      },
    });
    const cancelTimer =
      cancellation === 'cancelled'
        ? setTimeout(() => controller.abort('fictional-secret'), 15)
        : undefined;
    try {
      await assert.rejects(
        discoverModels({
          baseUrl: 'https://example.invalid',
          apiKey: 'fictional-test-key',
          signal: controller.signal,
          timeoutMs: cancellation === 'timeout' ? 15 : 1000,
          fetch: async () => new Response(stream),
        }),
        (error: unknown) => error instanceof CatalogError && error.code === cancellation,
      );
      assert.equal(cancelled, true);
    } finally {
      clearTimeout(fallback);
      clearTimeout(cancelTimer);
    }
  }
});

test('非法UTF8正文不得静默替换模型ID字节', async () => {
  const { discoverModels, CatalogError } = await import('../src/catalog.js');
  const bytes = Buffer.concat([
    Buffer.from('{"data":[{"id":"'),
    Buffer.from([0xff]),
    Buffer.from('"}]}'),
  ]);
  await using server = await catalogServer((_request, response) => response.end(bytes));
  await assert.rejects(
    discoverModels({
      baseUrl: server.baseUrl,
      apiKey: 'fictional-test-key',
      signal: new AbortController().signal,
      timeoutMs: 1000,
    }),
    (error: unknown) => error instanceof CatalogError && error.code === 'invalid_catalog',
  );
});

test('继承的目录data或条目id不是合法JSON式结构', async () => {
  const { parseCatalog, CatalogError } = await import('../src/catalog.js');
  for (const raw of [Object.create({ data: [] }), { data: [Object.create({ id: 'inherited' })] }]) {
    assert.throws(
      () => parseCatalog(raw),
      (error: unknown) => error instanceof CatalogError && error.code === 'invalid_catalog',
    );
  }
});

test('继承的显示名称不得作为服务显式字段返回', async () => {
  const { parseCatalog } = await import('../src/catalog.js');
  const item = Object.assign(Object.create({ display_name: 'inherited' }), { id: 'valid' });
  assert.deepEqual(parseCatalog({ data: [item] }), [{ id: 'valid' }]);
});

test('读取失败的错误不回显正文并归为network', async () => {
  const { discoverModels, CatalogError } = await import('../src/catalog.js');
  const broken = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.error(new Error('fictional-secret stream failure'));
    },
  });
  await assert.rejects(
    discoverModels({
      baseUrl: 'https://example.invalid',
      apiKey: 'fictional-secret',
      signal: new AbortController().signal,
      timeoutMs: 1000,
      fetch: async () => new Response(broken),
    }),
    (error: unknown) =>
      error instanceof CatalogError &&
      error.code === 'network' &&
      !error.message.includes('fictional-secret'),
  );
});

test('响应体在任意位置取消均报告cancelled且不影响后续发现', async () => {
  const { discoverModels, CatalogError } = await import('../src/catalog.js');
  const controller = new AbortController();
  let closed = false;
  const stream = new ReadableStream<Uint8Array>({
    pull(streamController) {
      streamController.enqueue(new TextEncoder().encode('{"data":'));
      controller.abort('fictional-secret');
    },
    cancel() {
      closed = true;
    },
  });
  await assert.rejects(
    discoverModels({
      baseUrl: 'https://example.invalid',
      apiKey: 'fictional-secret',
      signal: controller.signal,
      timeoutMs: 1000,
      fetch: async () => new Response(stream),
    }),
    (error: unknown) => error instanceof CatalogError && error.code === 'cancelled',
  );
  assert.equal(closed, true);
  assert.deepEqual(
    await discoverModels({
      baseUrl: 'https://example.invalid',
      apiKey: 'fictional-test-key',
      signal: new AbortController().signal,
      timeoutMs: 1000,
      fetch: async () => Response.json({ data: [] }),
    }),
    [],
  );
});

test('虚假较小Content-Length也不能绕过实际字节上限', async () => {
  const { discoverModels, CatalogError } = await import('../src/catalog.js');
  let closed = false;
  const response = new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(1024 * 1024 + 1));
      },
      cancel() {
        closed = true;
      },
    }),
    { headers: { 'Content-Length': '1' } },
  );
  await assert.rejects(
    discoverModels({
      baseUrl: 'https://example.invalid',
      apiKey: 'fictional-test-key',
      signal: new AbortController().signal,
      timeoutMs: 1000,
      fetch: async () => response,
    }),
    (error: unknown) => error instanceof CatalogError && error.code === 'too_large',
  );
  assert.equal(closed, true);
});

test('HTTP错误优先于无效正文且停止读取响应流', async () => {
  const { discoverModels, CatalogError } = await import('../src/catalog.js');
  let closed = false;
  const body = new ReadableStream<Uint8Array>({
    cancel() {
      closed = true;
    },
  });
  await assert.rejects(
    discoverModels({
      baseUrl: 'https://example.invalid',
      apiKey: 'fictional-test-key',
      signal: new AbortController().signal,
      timeoutMs: 1000,
      fetch: async () => new Response(body, { status: 401 }),
    }),
    (error: unknown) =>
      error instanceof CatalogError && error.code === 'auth' && error.status === 401,
  );
  assert.equal(closed, true);
});

test('立即取消且响应流已失败时不产生未处理拒绝', async () => {
  const { discoverModels, CatalogError } = await import('../src/catalog.js');
  const controller = new AbortController();
  let reads = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(streamController) {
      if (reads++ === 0) streamController.enqueue(new TextEncoder().encode('{"data":'));
      else {
        controller.abort();
        streamController.error(new Error('fictional-secret'));
      }
    },
  });
  await assert.rejects(
    discoverModels({
      baseUrl: 'https://example.invalid',
      apiKey: 'fictional-test-key',
      signal: controller.signal,
      timeoutMs: 1000,
      fetch: async () => new Response(stream),
    }),
    (error: unknown) => error instanceof CatalogError && error.code === 'cancelled',
  );
  await new Promise((resolve) => setTimeout(resolve, 10));
});

test('读取方法同步触发取消时仍消费返回的拒绝Promise', async () => {
  const { discoverModels, CatalogError } = await import('../src/catalog.js');
  const controller = new AbortController();
  const response = new Response(new ReadableStream<Uint8Array>());
  const body = response.body!;
  const original = body.getReader.bind(body);
  body.getReader = (() => {
    const reader = original();
    reader.read = () => {
      controller.abort();
      return Promise.reject(new Error('fictional-secret'));
    };
    return reader;
  }) as typeof body.getReader;
  await assert.rejects(
    discoverModels({
      baseUrl: 'https://example.invalid',
      apiKey: 'fictional-test-key',
      signal: controller.signal,
      timeoutMs: 1000,
      fetch: async () => response,
    }),
    (error: unknown) => error instanceof CatalogError && error.code === 'cancelled',
  );
  await new Promise((resolve) => setTimeout(resolve, 10));
});

test('外部fetch抛出的CatalogError也不允许携带原始错误消息', async () => {
  const { discoverModels, CatalogError } = await import('../src/catalog.js');
  const error = new CatalogError('network');
  error.message = 'fictional-secret 外部错误';
  await assert.rejects(
    discoverModels({
      baseUrl: 'https://example.invalid',
      apiKey: 'fictional-secret',
      signal: new AbortController().signal,
      timeoutMs: 1000,
      fetch: async () => {
        throw error;
      },
    }),
    (received: unknown) =>
      received instanceof CatalogError &&
      received.code === 'network' &&
      !received.message.includes('fictional-secret'),
  );
});
