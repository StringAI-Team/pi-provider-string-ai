import assert from 'node:assert/strict';
import { test } from 'node:test';

const message = (stopReason = 'stop', errorMessage?: string) => ({ role: 'assistant', stopReason, ...(errorMessage ? { errorMessage } : {}) });
const good = () => [{ type: 'agent_start' }, { type: 'turn_start' }, { type: 'message_start', message: message('pending') }, { type: 'message_end', message: message() }, { type: 'turn_end', message: message() }, { type: 'agent_end' }];
test('each real RPC assistant turn requires exactly one successful terminal, not text alone', async () => {
  const { assertSuccessfulRun } = await import('../scripts/demo/smoke.mjs' as string);
  assert.equal(typeof assertSuccessfulRun, 'function');
  assert.doesNotThrow(() => assertSuccessfulRun(good()));
  for (const reason of ['error', 'aborted', 'pending', 'length', undefined]) {
    const events = good(); events[3].message = { role: 'assistant', stopReason: reason } as any;
    assert.throws(() => assertSuccessfulRun(events), /终态|失败|流/);
  }
  const missing = good().filter(e => e.type !== 'message_end');
  assert.throws(() => assertSuccessfulRun(missing), /终态/);
  const duplicate = good(); duplicate.splice(4, 0, duplicate[3]);
  assert.throws(() => assertSuccessfulRun(duplicate), /终态/);
  const warning = good(); warning[3].message = message('stop', 'failure despite stop');
  assert.throws(() => assertSuccessfulRun(warning), /失败/);
  assert.throws(() => assertSuccessfulRun([...good().slice(0, -1), { type: 'message_update', assistantMessageEvent: { type: 'error' } }, { type: 'agent_end' }]), /流/);
  assert.throws(() => assertSuccessfulRun(good().filter(e => e.type !== 'turn_end')), /终态/);
  assert.throws(() => assertSuccessfulRun(good().filter(e => e.type !== 'agent_end')), /终态/);
  assert.throws(() => assertSuccessfulRun([]), /终态/);
  const intermediateFailure = good(); intermediateFailure.splice(3, 0, { type: 'message_update', message: message('aborted') });
  assert.throws(() => assertSuccessfulRun(intermediateFailure), /失败/);
  const unfinished = good(); unfinished[3].message = message('toolUse'); unfinished[4].message = message('toolUse');
  assert.throws(() => assertSuccessfulRun(unfinished), /终态/);
  const inconsistent = good(); inconsistent[4].message = message('toolUse');
  assert.throws(() => assertSuccessfulRun(inconsistent), /终态/);
});
