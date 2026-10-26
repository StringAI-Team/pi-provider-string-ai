import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture } from './helpers/provider-fixture.js';

const frame = (event: unknown) => `data: ${JSON.stringify(event)}\n\n`;

test('原生logout清除存储凭据但不隐式撤销环境凭据', async () => {
  const f = await fixture();
  try {
    await f.setKey('fixture-key-a');
    await f.models.refresh();
    const previousModel = f.models.getModels()[0];
    await f.models.logout('string-ai');
    assert.equal(await f.credentials.read('string-ai'), undefined);
    assert.deepEqual(await f.models.getAvailable(), []);
    const result = await f.models.complete(previousModel, { messages: [] });
    assert.equal(result.stopReason, 'error');
    assert.equal(f.requests.length, 1);
    f.env.key = 'fixture-env-after-logout';
    assert.equal((await f.models.getAuth('string-ai'))?.auth.apiKey, 'fixture-env-after-logout');
    assert.deepEqual(await f.models.getAvailable(), []);
    await f.models.refresh();
    assert.equal(f.models.getModels().length, 1);
    assert.equal(f.requests.at(-1)?.authorization, 'Bearer fixture-env-after-logout');
    assert.equal(await f.credentials.read('string-ai'), undefined);
  } finally {
    await f.close();
  }
});

test('收到文本后取消Responses关闭连接且不重发', { timeout: 10000 }, async () => {
  const f = await fixture();
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await f.setKey('fixture-key-a');
    await f.models.refresh();
    let closed!: () => void;
    const connectionClosed = new Promise<void>((resolve) => { closed = resolve; });
    f.state.handler = (_req, res) => {
      res.once('close', closed);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(frame({ type: 'response.created', response: { id: 'resp_cancel', status: 'in_progress', output: [] } }));
      res.write(frame({ type: 'response.output_item.added', output_index: 0, item: { type: 'message', id: 'msg_cancel', role: 'assistant', content: [], status: 'in_progress' } }));
      res.write(frame({ type: 'response.output_text.delta', output_index: 0, item_id: 'msg_cancel', content_index: 0, delta: '取消前的中文 👋' }));
    };
    const stream = f.models.streamSimple(f.models.getModels()[0], { messages: [] }, { signal: controller.signal, transport: 'auto' });
    const terminal: string[] = [];
    let deltas = '';
    for await (const event of stream) {
      if (event.type === 'text_delta') { deltas += event.delta; controller.abort(); }
      if (event.type === 'done' || event.type === 'error') terminal.push(event.type);
    }
    assert.equal(deltas, '取消前的中文 👋');
    assert.deepEqual(terminal, ['error']);
    assert.equal((await stream.result()).stopReason, 'aborted');
    await Promise.race([connectionClosed, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('取消后连接未关闭')), 2000); })]);
    assert.deepEqual(f.requests.map((request) => request.url), ['/v1/models', '/v1/responses']);
  } finally {
    if (timer) clearTimeout(timer);
    controller.abort();
    await f.close();
  }
});

test('异常Responses流恰好产生一个错误终态且不重发', { timeout: 10000 }, async () => {
  const f = await fixture();
  try {
    await f.setKey('fixture-key-a');
    await f.models.refresh();
    const variants = ['invalid-json', 'empty', 'missing-terminal', 'disconnected', 'sse-error', 'response-failed'] as const;
    for (const variant of variants) {
      f.state.handler = (_req, res) => {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write(frame({ type: 'response.created', response: { id: 'resp_failure', status: 'in_progress', output: [] } }));
        if (variant === 'invalid-json') res.end('data: {invalid\n\n');
        else if (variant === 'empty') res.end('data: [DONE]\n\n');
        else if (variant === 'missing-terminal') res.end();
        else if (variant === 'disconnected') setImmediate(() => res.destroy());
        else if (variant === 'sse-error') res.end(frame({ type: 'error', code: 'fixture_error', message: '模拟流错误' }));
        else res.end(frame({ type: 'response.failed', response: { status: 'failed', error: { code: 'fixture_failed', message: '模拟失败' } } }));
      };
      const before = f.requests.length;
      const stream = f.models.stream(f.models.getModels()[0], { messages: [] }, { transport: 'auto', maxRetries: 3 });
      const terminal: string[] = [];
      for await (const event of stream) if (event.type === 'done' || event.type === 'error') terminal.push(event.type);
      assert.deepEqual(terminal, ['error'], variant);
      assert.equal((await stream.result()).stopReason, 'error', variant);
      assert.equal(f.requests.length, before + 1, variant);
      assert.equal(f.requests.at(-1)?.url, '/v1/responses');
    }
  } finally {
    await f.close();
  }
});
