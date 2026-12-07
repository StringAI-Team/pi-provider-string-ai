import assert from 'node:assert/strict';
import test from 'node:test';
import { runHostScenario } from './sandbox.js';

for (const authMode of ['env', 'login'] as const) {
  test(`原版 Pi manifest 加载：${authMode} + 原生精确参考模型 + xhigh + 四工具`, { timeout: 120_000 }, async () => {
    const result = await runHostScenario({ authMode, profileMode: 'builtin' });
    assert.equal(result.report.fixture, 'MOCK SSE; not a live model');
    assert.equal(result.report.profileMode, 'builtin');
    assert.equal(result.report.modelId, 'gpt-6-astra');
    assert.equal(result.report.modelRequests, 1);
    assert.equal(result.report.responseRequests, 5);
    assert.equal(result.report.toolResultRounds, 4);
    assert.equal(result.report.publicNetworkRequests, 0);
    assert.equal(result.report.packageHasNodeModules, false);
    console.log(JSON.stringify({ evidence: result.evidenceDir, ...result.report }));
  });
}
