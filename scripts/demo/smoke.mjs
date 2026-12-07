import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { originalSource, repairedSource, testSource } from './policy.mjs';
import { finalText } from './model.mjs';

// RPC message_end 是助手终态；text_end 只代表内容块结束。
export function assertSuccessfulRun(events) {
  let active = false, turn = false, assistants = 0, terminals = 0, runs = 0, reason;
  const successful = (message) => {
    assert.ok(message?.role === 'assistant' && ['stop', 'toolUse'].includes(message.stopReason) && !message.errorMessage,
      `助手终态失败：${message?.stopReason}: ${message?.errorMessage ?? ''}`);
  };
  for (const event of events) {
    assert.ok(event.type !== 'error' && event.assistantMessageEvent?.type !== 'error', '流事件失败，不能报告成功');
    assert.ok(!event.message?.errorMessage && !['error', 'aborted'].includes(event.message?.stopReason), '助手终态失败：' + (event.message?.errorMessage ?? event.message?.stopReason));
    if (event.type === 'agent_start') { assert.ok(!active, '重复运行终态'); active = true; }
    if (event.type === 'turn_start') {
      assert.ok(active && !turn, '重复或错序轮次终态'); turn = true; assistants = 0; terminals = 0;
    }
    if (event.type === 'message_start' && event.message?.role === 'assistant') {
      assert.ok(turn && ++assistants === 1, '重复助手终态');
    }
    if (event.type === 'message_end' && event.message?.role === 'assistant') {
      assert.ok(turn && assistants === 1 && ++terminals === 1, '重复或缺失助手终态'); successful(event.message); reason = event.message.stopReason;
    }
    if (event.type === 'turn_end') {
      assert.ok(turn && assistants === 1 && terminals === 1 && event.message?.stopReason === reason, '缺失或不一致助手终态'); successful(event.message); turn = false;
    }
    if (event.type === 'agent_end') { assert.ok(active && !turn && terminals === 1 && reason === 'stop', '缺失运行成功终态'); active = false; runs++; }
  }
  assert.ok(runs === 1 && !active && !turn, '必须恰好一个完整成功运行终态');
}

export async function runSmoke(child, closed, run, host) {
  const events = []; let stderr = '', buffer = '', ended = false, sequence = 0;
  child.stdout.setEncoding('utf8').on('data', (data) => {
    buffer += data;
    while (buffer.includes('\n')) {
      const index = buffer.indexOf('\n'), line = buffer.slice(0, index); buffer = buffer.slice(index + 1);
      if (line.trim()) { try { events.push(JSON.parse(line)); } catch { events.push({ type: 'invalid_stdout', line }); } }
    }
  });
  child.stderr.setEncoding('utf8').on('data', (data) => { stderr += data; });
  closed.finally(() => { ended = true; });
  const wait = async (predicate, label, timeout = 30000) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      const event = events.find(predicate);
      if (event) return event;
      if (ended) throw new Error(`CLI 提前结束（${label}）：${stderr}\n${JSON.stringify(events.slice(-4))}`);
      await new Promise((done) => setTimeout(done, 25));
    }
    throw new Error(`CLI 等待超时（${label}）：${stderr}\n${JSON.stringify(events.slice(-4))}`);
  };
  const request = async (type, extra = {}, success = true) => {
    const id = `smoke-${++sequence}`;
    child.stdin.write(JSON.stringify({ id, type, ...extra }) + '\n');
    const event = await wait((e) => e.type === 'response' && e.id === id, type);
    assert.equal(event.success, success, JSON.stringify(event)); return success ? event.data : event;
  };
  const prompt = async (message, turn = false) => {
    const start = events.length;
    await request('prompt', { message });
    if (turn) {
      await wait((e) => events.indexOf(e) >= start && e.type === 'agent_end', message);
      assertSuccessfulRun(events.slice(start));
    }
    return events.slice(start);
  };
  try {
    const commands = (await request('get_commands')).commands.map((item) => item.name);
    for (const name of ['demo-run', 'demo-help', 'string-ai-status']) assert.ok(commands.includes(name), name);
    const statusEvents = await prompt('/string-ai-status');
    assert.ok(statusEvents.some((e) => e.type === 'extension_ui_request' && e.method === 'notify' && /可用模型 1/.test(e.message)), JSON.stringify(statusEvents));
    await prompt('/demo-help');
    for (const message of ['/export ../outside.jsonl', '/share', '/import ../foreign.jsonl', '/login', '/reload']) {
      const denied = await request('prompt', { message }, false); assert.match(denied.error, /拒绝/);
    }
    for (const [type, extra] of [['bash', { command: 'whoami' }], ['export_html', { outputPath: '../outside.html' }], ['switch_session', { sessionPath: '../foreign.jsonl' }]]) {
      const denied = await request(type, extra, false); assert.match(denied.error, /拒绝/);
    }
    const shellEvents = await prompt('!whoami');
    assert.ok(shellEvents.some((e) => /拒绝/.test(e.message ?? '')), JSON.stringify(shellEvents));
    await prompt('你好', true);
    const demoEvents = await prompt('/demo-run', true);
    const streamed = demoEvents.filter((e) => e.type === 'message_update' && e.assistantMessageEvent?.type === 'text_delta').map((e) => e.assistantMessageEvent.delta).join('');
    assert.equal(streamed, finalText, '中文/emoji流增量必须等于最终文本');
    const messages = (await request('get_messages')).messages;
    const results = messages.filter((message) => message.role === 'toolResult');
    const assistants = messages.filter((message) => message.role === 'assistant');
    assert.ok(assistants.every((m) => m.provider === 'string-ai' && m.model === 'local-demo-model' && m.api === 'openai-responses'), '必须走原生String AI Provider');
    assert.deepEqual(results.map((result) => result.toolName), ['read', 'edit', 'write', 'bash']);
    assert.ok(results.every((result) => !result.isError), JSON.stringify(results));
    const final = messages.filter((m) => m.role === 'assistant').at(-1);
    assert.equal(final.content.filter((c) => c.type === 'text').map((c) => c.text).join(''), finalText);
    assert.equal(readFileSync(join(run.work, 'greet.cjs'), 'utf8'), repairedSource);
    assert.equal(readFileSync(join(run.work, 'greet.test.cjs'), 'utf8'), testSource);
    const tap = results.at(-1).content.filter((c) => c.type === 'text').map((c) => c.text).join('');
    assert.match(tap, /# pass 1/); assert.match(tap, /# fail 0/);
    writeFileSync(join(run.root, 'test-output.tap'), tap);
    writeFileSync(join(run.root, 'sandbox.diff'), `--- a/greet.cjs\n+++ b/greet.cjs\n@@ -1 +1 @@\n-${originalSource}+${repairedSource}`);
    await prompt('/demo-run', true);
    let repeat = (await request('get_messages')).messages;
    assert.match(JSON.stringify(repeat.at(-1)), /已经修复/);
    assert.equal(repeat.filter((m) => m.role === 'toolResult').length, 5);
    await request('new_session');
    await prompt('开始演示', true);
    repeat = (await request('get_messages')).messages;
    assert.match(JSON.stringify(repeat.at(-1)), /已经修复/);
    assert.equal(repeat.filter((m) => m.role === 'toolResult').length, 1);
    await prompt('/exit');
    child.stdin.end();
    const code = await Promise.race([closed, new Promise((_, fail) => setTimeout(() => fail(new Error('CLI 退出超时')), 10000).unref())]);
    assert.equal(code, 0, stderr);
    return { root: run.root, work: run.work, hostVersion: host.hostVersion, cliPath: host.cliPath, mode: 'rpc', loaderMode: 'manifest/jiti', commands,
      toolNames: results.map((r) => r.toolName), statusVerified: true, shellBlocked: true, repeatSafe: true, resetSafe: true, mock: true,
      streamedUnicodeVerified: true, nativeProviderVerified: true, exitCommandVerified: true, nativeCommandsBlocked: true, successfulTerminalsVerified: true };
  } finally {
    writeFileSync(join(run.root, 'rpc-events.json'), JSON.stringify(events, null, 2));
    writeFileSync(join(run.root, 'stderr.txt'), stderr);
  }
}
