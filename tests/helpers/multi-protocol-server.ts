import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { StringAiApi } from '../../src/config.js';

export const multiKey = 'fixture-multi-protocol-key';
export const multiText = '已读取回环文件：你好，Pi 👋';

/** 只用于回环协议验收，固定两轮：read 工具和文本终态。 */
export async function multiProtocolServer(api: StringAiApi, modelId: string) {
  const actions: { path: string; method: string; body?: any }[] = [];
  const failures: string[] = [];
  let round = 0;
  const path = api === 'anthropic-messages' ? '/v1/messages' : api === 'openai-completions' ? '/v1/chat/completions' : '/v1/responses';
  const server = createServer(async (req, res) => {
    const pathname = new URL(req.url!, 'http://127.0.0.1').pathname;
    const action: (typeof actions)[number] = { path: pathname, method: req.method! }; actions.push(action);
    try {
      if (pathname === '/v1/models') {
        assert.equal(req.headers.authorization, `Bearer ${multiKey}`);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: modelId }] })); return;
      }
      assert.equal(pathname, path); assert.equal(req.method, 'POST');
      if (api === 'anthropic-messages') assert.equal(req.headers['x-api-key'], multiKey);
      else assert.equal(req.headers.authorization, `Bearer ${multiKey}`);
      let raw = ''; for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw); action.body = body;
      assert.equal(body.model, modelId); assert.equal(body.stream, true);
      if (api === 'openai-responses') assert.equal(body.store, false);
      else if (api === 'anthropic-messages') assert.equal(Object.hasOwn(body, 'store'), false);
      assert.ok(round < 2, '不能重试或增加额外模型轮次');
      if (round === 0) assert.ok(JSON.stringify(body.tools).includes('read'));
      else {
        const content = api === 'openai-responses' ? body.input : body.messages;
        assert.ok(JSON.stringify(content).includes('fixture-file-content'), '第二轮必须包含真实文件工具结果');
      }
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
      for (const event of protocolEvents(api, modelId, round === 0)) {
        const frame = `${api === 'anthropic-messages' ? `event: ${event.type}\n` : ''}data: ${JSON.stringify(event)}\n\n`;
        // 多字节字符跨块，防止仅最终文本正确而增量损坏。
        const bytes = Buffer.from(frame); const firstUnicode = bytes.findIndex((byte) => byte >= 0x80);
        const split = firstUnicode >= 0 ? firstUnicode + 1 : Math.floor(bytes.length / 2);
        res.write(bytes.subarray(0, split)); await new Promise<void>((resolve) => setImmediate(resolve)); res.write(bytes.subarray(split));
      }
      if (api === 'openai-completions') res.write('data: [DONE]\n\n');
      res.end(); round++;
    } catch (error) {
      failures.push(error instanceof Error ? error.message : String(error));
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: '回环协议断言失败' } }));
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); assert.ok(address && typeof address === 'object');
  return { baseUrl: `http://127.0.0.1:${address.port}/v1`, port: address.port, actions, failures,
    async close() { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); } };
}

export function protocolEvents(api: StringAiApi, model: string, tool: boolean): any[] {
  const args = JSON.stringify({ path: 'fixture.txt' });
  if (api === 'anthropic-messages') return [
    { type: 'message_start', message: { id: 'msg_fixture', type: 'message', role: 'assistant', model, content: [], stop_reason: null, usage: { input_tokens: 10, output_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: tool ? { type: 'tool_use', id: 'call_read', name: 'read', input: {} } : { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: tool ? { type: 'input_json_delta', partial_json: args } : { type: 'text_delta', text: multiText } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: tool ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } },
    { type: 'message_stop' },
  ];
  if (api === 'openai-completions') return [
    { id: 'chat_fixture', object: 'chat.completion.chunk', model, created: 1, choices: [{ index: 0, delta: tool ? { role: 'assistant', tool_calls: [{ index: 0, id: 'call_read', type: 'function', function: { name: 'read', arguments: args } }] } : { role: 'assistant', content: multiText }, finish_reason: null }] },
    { id: 'chat_fixture', object: 'chat.completion.chunk', model, created: 1, choices: [{ index: 0, delta: {}, finish_reason: tool ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } },
  ];
  const item = tool ? { type: 'function_call', id: 'fc_read', call_id: 'call_read', name: 'read', arguments: args, status: 'completed' }
    : { type: 'message', id: 'msg_fixture', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: multiText, annotations: [] }] };
  return [
    { type: 'response.created', response: { id: 'resp_fixture', status: 'in_progress', output: [] } },
    { type: 'response.output_item.added', output_index: 0, item: tool ? { ...item, arguments: '', status: 'in_progress' } : { ...item, content: [], status: 'in_progress' } },
    tool ? { type: 'response.function_call_arguments.delta', output_index: 0, item_id: 'fc_read', delta: args } : { type: 'response.output_text.delta', output_index: 0, item_id: 'msg_fixture', content_index: 0, delta: multiText },
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response: { id: 'resp_fixture', model, status: 'completed', output: [item], usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } } },
  ];
}
