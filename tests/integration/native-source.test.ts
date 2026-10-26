import assert from 'node:assert/strict';
import test from 'node:test';
import { runHostScenario } from './sandbox.js';

for (const authMode of ['env', 'login'] as const) {
  test(`真实Pi SDK原生源入口诊断(${authMode})：不替代manifest/打包加载验收`, { timeout: 120_000 }, async () => {
    const result = await runHostScenario({ loaderMode: 'native-source', authMode });
    assert.equal(result.report.responseRequests, 5);
    assert.equal(result.report.toolResultRounds, 4);
    assert.equal(result.report.totalTokens, 615);
    assert.equal(result.report.loginPrompts, authMode === 'login' ? 1 : 0);
    console.log(JSON.stringify({ evidence: result.evidenceDir, ...result.report }));
  });
}
