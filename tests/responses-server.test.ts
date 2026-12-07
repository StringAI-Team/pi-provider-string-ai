import assert from 'node:assert/strict';
import test from 'node:test';
import { request } from 'node:http';
import { startResponsesServer } from './helpers/responses-server.js';
import { fixtureKey } from './integration/sandbox.js';

test('metadata夹具不规范化原始请求路径，也不接受代理绝对URL', async () => {
  const server = await startResponsesServer();
  try {
    for (const path of ['/v1/sub2api/balance/../balance', 'http://example.invalid/v1/sub2api/balance']) {
      const status = await new Promise<number | undefined>((resolve, reject) => {
        const req = request({ host: '127.0.0.1', port: server.port, path, method: 'GET',
          headers: { Authorization: `Bearer ${fixtureKey}` } }, (response) => {
          response.resume(); response.once('end', () => resolve(response.statusCode));
        });
        req.once('error', reject); req.end();
      });
      assert.equal(status, 500, path);
    }
    assert.equal(server.failures.length, 2);
  } finally { await server.close(); }
});

test('旧后端夹具仅对三个精确metadata GET返回404，其他请求仍严格拒绝', async () => {
  const server = await startResponsesServer();
  try {
    for (const path of ['/sub2api/balance', '/sub2api/billing', '/sub2api/pricing?model=fixture-model']) {
      const response = await fetch(server.baseUrl + path, { headers: { Authorization: `Bearer ${fixtureKey}` } });
      assert.equal(response.status, 404, path); await response.text();
    }
    assert.deepEqual(server.failures, []);
    for (const [method, path] of [
      ['GET', '/sub2api/other'], ['GET', '/sub2api/balance/'], ['GET', '/sub2api/balance?unexpected=1'],
      ['POST', '/sub2api/balance'], ['GET', '/sub2api/pricing?model=other'],
      ['GET', '/sub2api/pricing?model=fixture-model&unexpected=1'], ['GET', '/responses'],
    ]) {
      const response = await fetch(server.baseUrl + path, { method, headers: { Authorization: `Bearer ${fixtureKey}` } });
      assert.equal(response.status, 500, `${method} ${path}`); await response.text();
    }
    assert.equal(server.failures.length, 7);
    assert.equal(server.actions.filter((action) => action.status === 404).length, 3);
  } finally { await server.close(); }
});
