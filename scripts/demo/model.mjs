import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { originalSource, repairedSource, plan } from './policy.mjs';
export const banner = '本地模拟，不是真实AI、不产生模型费用';
export const fixtureProfile = {
  id: 'local-demo-model', name: '本地模拟模型 🧪（非真实AI）', contextWindow: 32000, maxTokens: 4096,
  reasoning: false, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  evidence: '仅用于固定流程的回环模拟演示，不代表真实模型能力',
};
export const finalText = '本地模拟演示完成：已实际读取和修复 greet.cjs，写入中文/emoji测试，并通过真实 node --test。你好，Pi 👋 ✅';
const help = `${banner}。这是固定流程，不会理解或执行任意任务。输入 /demo-run 或「开始演示」，观看 read → edit → write → bash；/demo-help 查看帮助。`;
function textOf(item) {
  if (typeof item.content === 'string') return item.content;
  return (item.content ?? []).map((part) => part.text ?? '').join('');
}
function choose(input) {
  const lastUser = input.findLastIndex((item) => item.role === 'user');
  if (lastUser < 0 || !/开始演示|^\/demo(?:-run)?$/.test(textOf(input[lastUser]))) return { text: help };
  const results = input.slice(lastUser + 1).filter((item) => item.type === 'function_call_output');
  const valid = [
    (out) => out.includes(originalSource.trimEnd()),
    (out) => /Successfully replaced/.test(out),
    (out) => /Successfully wrote/.test(out),
    (out) => /# pass 1\b/.test(out) && /# fail 0\b/.test(out) && !/exited with code [1-9]/i.test(out),
  ];
  for (const [i, result] of results.entries()) {
    const output = typeof result.output === 'string' ? result.output : JSON.stringify(result.output);
    if (i === 0 && output.includes(repairedSource.trimEnd())) return { text: '示例已经修复；没有重复修改或伪报测试成功。请退出后重新启动 demo，获得独立的新示例目录。/new 仅重置对话，不覆盖文件。' };
    if (i > 3 || !String(result.call_id).includes(`demo_${plan[i].name}`) || !valid[i](output))
      return { text: '本地模拟停止：工具结果失败或与固定流程不符，未报告成功。请保留目录检查结果，再重新启动演示。' };
  }
  return results.length === 4 ? { text: finalText } : { tool: plan[results.length] };
}
async function sendSse(res, choice) {
  const id = randomUUID();
  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'close' });
  const events = [{ type: 'response.created', response: { id, object: 'response', status: 'in_progress', output: [] } }];
  let item;
  if (choice.tool) {
    const { name, args } = choice.tool;
    const argumentText = JSON.stringify(args);
    item = { type: 'function_call', id: `fc_${id}`, call_id: `demo_${name}_${id}`, name, arguments: argumentText, status: 'completed' };
    events.push({ type: 'response.output_item.added', output_index: 0, item: { ...item, arguments: '', status: 'in_progress' } });
    events.push({ type: 'response.function_call_arguments.delta', output_index: 0, item_id: item.id, delta: argumentText });
    events.push({ type: 'response.function_call_arguments.done', output_index: 0, item_id: item.id, arguments: argumentText });
  } else {
    item = { type: 'message', id: `msg_${id}`, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: choice.text, annotations: [] }] };
    events.push({ type: 'response.output_item.added', output_index: 0, item: { ...item, content: [], status: 'in_progress' } });
    for (const delta of Array.from(choice.text)) events.push({ type: 'response.output_text.delta', output_index: 0, item_id: item.id, content_index: 0, delta });
    events.push({ type: 'response.output_text.done', output_index: 0, item_id: item.id, content_index: 0, text: choice.text });
  }
  events.push({ type: 'response.output_item.done', output_index: 0, item });
  events.push({ type: 'response.completed', response: { id, object: 'response', model: fixtureProfile.id, status: 'completed', output: [item], usage: { input_tokens: 10, output_tokens: 10, total_tokens: 20, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } } });
  for (const [sequence_number, event] of events.entries()) {
    const bytes = Buffer.from(`event: ${event.type}\ndata: ${JSON.stringify({ ...event, sequence_number })}\n\n`);
    const unicode = bytes.findIndex((byte) => byte >= 0x80);
    const split = unicode < 0 ? Math.floor(bytes.length / 2) : unicode + 1;
    res.write(bytes.subarray(0, split));
    await new Promise((resolve) => setImmediate(resolve));
    res.write(bytes.subarray(split));
  }
  res.end();
}
export async function startDemoServer(key) {
  const actions = [], failures = [];
  const server = createServer(async (req, res) => {
    const action = { method: req.method, path: req.url, status: 0 };
    actions.push(action);
    const json = (status, payload) => { action.status = status; res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(payload)); };
    try {
      if (req.headers.authorization !== `Bearer ${key}`) return json(401, { error: { message: 'demo synthetic credential required' } });
      if (req.method === 'GET' && req.url === '/v1/models') return json(200, { object: 'list', data: [{ id: fixtureProfile.id }] });
      if (req.method !== 'POST' || req.url !== '/v1/responses') return json(404, { error: { message: 'demo endpoint only' } });
      const chunks = []; let length = 0;
      for await (const chunk of req) { length += chunk.length; if (length > 1_000_000) throw new Error('body too large'); chunks.push(chunk); }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (body.model !== fixtureProfile.id || body.stream !== true || !Array.isArray(body.input)) return json(400, { error: { message: 'invalid demo request' } });
      const choice = choose(body.input);
      action.tool = choice.tool?.name; action.status = 200;
      await sendSse(res, choice);
    } catch { failures.push('mock protocol failed'); if (!res.headersSent) json(500, { error: { message: 'mock protocol failed' } }); else res.end(); }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = server.address().port;
  return { port, baseUrl: `http://127.0.0.1:${port}/v1`, actions, failures,
    async close() { await new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }); } };
}
