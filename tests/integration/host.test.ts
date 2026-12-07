import assert from 'node:assert/strict';
import test from 'node:test';
import { runHostScenario } from './sandbox.js';

for (const authMode of ['env', 'login'] as const) {
  test(`真实Pi宿主加载开发包：${authMode}认证 + 回环SSE多轮编码闭环`, { timeout: 120_000 }, async () => {
    const result = await runHostScenario({ authMode });
    assert.equal(result.report.fixture, 'MOCK SSE; not a live model');
    assert.equal(result.report.responseRequests, 5);
    assert.equal(result.report.toolResultRounds, 4);
    assert.equal(result.report.totalTokens, 615);
    assert.equal(result.report.publicNetworkRequests, 0);
    assert.equal(result.report.packageHasNodeModules, false);
    console.log(JSON.stringify({ evidence: result.evidenceDir, ...result.report }));
  });
}
