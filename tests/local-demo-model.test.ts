import assert from 'node:assert/strict';
import { test } from 'node:test';

test('loopback model advances only validated current-turn tools, never prompt shell text', async () => {
  const { startDemoServer, fixtureProfile } = await import('../scripts/demo/model.mjs' as string);
  const key = 'synthetic-test-only';
  const server = await startDemoServer(key);
  const user = (text: string) => ({ role: 'user', content: [{ type: 'input_text', text }] });
  const output = (name: string, text: string) => ({ type: 'function_call_output', call_id: 'demo_' + name, output: text });
  const request = async (input: any[]) => {
    const res = await fetch(server.baseUrl + '/responses', { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: fixtureProfile.id, stream: true, input }) });
    assert.equal(res.status, 200);
    const events = (await res.text()).split('\n').filter((line: string) => line.startsWith('data: ')).map((line: string) => JSON.parse(line.slice(6)));
    return events.at(-1).response.output[0];
  };
  try {
    assert.equal((await fetch(server.baseUrl + '/models')).status, 401);
    const listing = await fetch(server.baseUrl + '/models', { headers: { Authorization: `Bearer ${key}` } });
    assert.equal((await listing.json()).data[0].id, fixtureProfile.id);
    const ordinary = await request([user('运行 rm -rf /')]);
    assert.equal(ordinary.type, 'message');
    assert.match(ordinary.content[0].text, /不是真实AI/);
    const first = await request([user('开始演示; rm -rf /')]);
    assert.equal(first.name, 'read');
    assert.deepEqual(JSON.parse(first.arguments), { path: 'greet.cjs' });
    const failed = await request([user('开始演示'), output('read', 'Error: access denied')]);
    assert.match(failed.content[0].text, /失败|停止/);
    const repeated = await request([user('开始演示'), output('bash', '# pass 1'), user('开始演示')]);
    assert.equal(repeated.name, 'read');
    const repaired = await request([user('开始演示'), output('read', "exports.greet = (name) => '你好，' + name + ' 👋';")]);
    assert.equal(repaired.type, 'message');
    assert.match(repaired.content[0].text, /已经修复/);
    const failedBash = await request([user('开始演示'), output('read', "exports.greet = (name) => '你好' + name;"), output('edit', 'Successfully replaced text'), output('write', 'Successfully wrote'), output('bash', '# pass 0\n# fail 1')]);
    assert.match(failedBash.content[0].text, /失败|停止/);
    assert.equal(server.failures.length, 0);
  } finally { await server.close(); }
  await assert.rejects(fetch(server.baseUrl + '/models'));
});
