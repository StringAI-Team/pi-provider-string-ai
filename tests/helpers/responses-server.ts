import assert from 'node:assert/strict';
import { createServer, type ServerResponse } from 'node:http';
import { fixtureKey, originalSource, repairedSource, testSource } from '../integration/sandbox.js';

export const finalText = '已完成：读取文件、修复中文问候、写入测试，并通过 bash 测试。你好，Pi 👋 ✅';
export const fixtureProfile = {
  id: 'fixture-model', name: 'MOCK 中文工具模型 🧪', contextWindow: 32000, maxTokens: 4096,
  reasoning: false, input: ['text'], cost: { input: 1, output: 2, cacheRead: 0.5, cacheWrite: 1 },
  evidence: 'TEST FIXTURE ONLY: deterministic loopback SSE, not a production model capability claim',
};
export interface HttpAction { method: string; path: string; authorization: string; body?: any; status?: number }
export async function startResponsesServer(modelId = fixtureProfile.id) {
  const actions: HttpAction[] = [];
  const failures: string[] = [];
  let round = 0;
  const server = createServer(async (req, res) => {
    const action: HttpAction = { method: req.method ?? '', path: req.url ?? '', authorization: req.headers.authorization ?? '' };
    actions.push(action);
    try {
      assert.equal(action.authorization, `Bearer ${fixtureKey}`, 'only the synthetic credential may reach fixture');
      if (action.method === 'GET' && action.path === '/v1/models') {
        action.status = 200;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ object: 'list', data: [{ id: modelId }, { id: 'unprofiled-must-not-be-enabled' }] }));
        return;
      }
      const path = action.path.split('?')[0];
      if (action.method === 'GET' && ['/v1/sub2api/balance', '/v1/sub2api/billing', '/v1/sub2api/pricing'].includes(path)) {
        const url = new URL(action.path, 'http://127.0.0.1');
        if (url.pathname === '/v1/sub2api/pricing') {
          assert.deepEqual([...url.searchParams.entries()], [['model', modelId]], '价卡仅允许当前模型的精确查询');
        } else assert.equal(url.search, '', '余额与倍率夹具不接受额外参数');
        // 明确模拟旧后端未实现元数据；其他方法、路径及推理断言保持严格。
        action.status = 404;
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { code: 'NOT_FOUND' } }));
        return;
      }
      assert.equal(action.method, 'POST');
      assert.equal(action.path, '/v1/responses', 'no chat/completions or other endpoint is permitted');
      const chunks: Buffer[] = [];
      let bytesRead = 0;
      for await (const chunk of req) {
        const bytes = Buffer.from(chunk);
        bytesRead += bytes.length;
        assert.ok(bytesRead < 1_000_000, 'bounded fixture request');
        chunks.push(bytes);
      }
      action.body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
      const body = action.body;
      assert.equal(body.model, modelId);
      assert.equal(body.stream, true);
      assert.equal(body.store, false);
      assert.equal(body.group, undefined, '分组由 Key 决定，不添加自定义参数');
      assert.equal(body.group_id, undefined);
      if (modelId === 'gpt-6-astra') assert.equal(body.reasoning?.effort, 'xhigh');
      assert.ok(Array.isArray(body.input));
      assert.deepEqual(body.tools.map((tool: any) => tool.name).sort(), ['bash', 'edit', 'read', 'write']);
      assert.ok(body.tools.every((tool: any) => tool.type === 'function'));
      assert.ok(round < 5, 'no retry or duplicate response requests');
      const outputs = body.input.filter((item: any) => item.type === 'function_call_output');
      assert.equal(outputs.length, Math.min(round, 4), 'each new request must carry actual prior tool results');
      assert.deepEqual(outputs.map((item: any) => item.call_id), ['call_read', 'call_edit', 'call_write', 'call_bash'].slice(0, round));
      if (round >= 1) assert.ok(JSON.stringify(outputs[0].output).includes('exports.greet'));
      if (round >= 2) assert.match(JSON.stringify(outputs[1].output), /Successfully replaced/);
      if (round >= 3) assert.match(JSON.stringify(outputs[2].output), /Successfully wrote/);
      if (round >= 4) assert.match(JSON.stringify(outputs[3].output), /# pass 1/);
      const plans = [
        { name: 'read', args: { path: 'greet.cjs' } },
        { name: 'edit', args: { path: 'greet.cjs', edits: [{ oldText: originalSource.trimEnd(), newText: repairedSource.trimEnd() }] } },
        { name: 'write', args: { path: 'greet.test.cjs', content: testSource } },
        { name: 'bash', args: { command: `"${process.execPath.replaceAll('\\', '/')}" --test --test-reporter=tap greet.test.cjs > test-output.tap 2>&1; code=$?; cat test-output.tap; exit "$code"`, timeout: 20 } },
      ];
      action.status = 200;
      await sendSse(res, round, plans[round], modelId);
      round += 1;
    } catch (error) {
      failures.push(error instanceof Error ? error.stack ?? error.message : String(error));
      action.status = 500;
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'MOCK fixture assertion failed; see http-actions evidence' } }));
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject); server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return { actions, failures, port: address.port, baseUrl: `http://127.0.0.1:${address.port}/v1`,
    async close() {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve()); server.closeAllConnections();
      });
    } };
}
async function sendSse(res: ServerResponse, round: number, tool: { name: string; args: Record<string, unknown> } | undefined, modelId: string) {
  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'close' });
  const id = `resp_fixture_${round}`;
  const events: Record<string, unknown>[] = [{ type: 'response.created', response: { id, object: 'response', status: 'in_progress', output: [] } }];
  let item: Record<string, unknown>;
  if (tool) {
    const args = JSON.stringify(tool.args);
    item = { type: 'function_call', id: `fc_${tool.name}`, call_id: `call_${tool.name}`, name: tool.name, arguments: args, status: 'completed' };
    events.push({ type: 'response.output_item.added', output_index: 0, item: { ...item, arguments: '', status: 'in_progress' } });
    const split = Math.max(1, Math.floor(args.length / 2));
    for (const delta of [args.slice(0, split), args.slice(split)])
      events.push({ type: 'response.function_call_arguments.delta', output_index: 0, item_id: item.id, delta });
    events.push({ type: 'response.function_call_arguments.done', output_index: 0, item_id: item.id, arguments: args });
  } else {
    item = { type: 'message', id: 'msg_final', role: 'assistant', status: 'completed',
      content: [{ type: 'output_text', text: finalText, annotations: [] }] };
    events.push({ type: 'response.output_item.added', output_index: 0, item: { ...item, content: [], status: 'in_progress' } });
    for (const delta of ['已完成：读取文件、修复中文问候、', '写入测试，并通过 bash 测试。', '你好，Pi 👋 ✅'])
      events.push({ type: 'response.output_text.delta', output_index: 0, item_id: item.id, content_index: 0, delta });
    events.push({ type: 'response.output_text.done', output_index: 0, item_id: item.id, content_index: 0, text: finalText });
  }
  events.push({ type: 'response.output_item.done', output_index: 0, item });
  events.push({ type: 'response.completed', response: { id, object: 'response', model: modelId, status: 'completed', output: [item],
    usage: { input_tokens: 100, output_tokens: 23, total_tokens: 123,
      input_tokens_details: { cached_tokens: 10, cache_write_tokens: 5 }, output_tokens_details: { reasoning_tokens: 2 } } } });
  let sequence = 0;
  for (const event of events) {
    const bytes = Buffer.from(`event: ${event.type}\ndata: ${JSON.stringify({ ...event, sequence_number: sequence++ })}\n\n`);
    // 拆分每帧及多字节字符，验证 UTF-8 增量解码。
    const emoji = bytes.indexOf(Buffer.from('👋'));
    const unicode = bytes.findIndex((byte) => byte >= 0x80);
    const split = emoji >= 0 ? emoji + 1 : unicode < 0 ? Math.floor(bytes.length / 2) : unicode + 1;
    res.write(bytes.subarray(0, split));
    await new Promise<void>((resolve) => setImmediate(resolve));
    res.write(bytes.subarray(split));
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  res.end();
}
