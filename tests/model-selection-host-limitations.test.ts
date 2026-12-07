import assert from 'node:assert/strict';
import test from 'node:test';
import { AgentSession, SettingsManager } from '@earendil-works/pi-coding-agent';

// 这些是宿主限制观察，不是宣称修复宿主；全部状态仅保存在内存中。
test('OBS01 Pi 1.4.0 原生 setModel 在鉴权等待后无条件提交，插件不得后台调用', async () => {
  let release!: (value: object) => void;
  const auth = new Promise<object>((resolve) => { release = resolve; });
  const initial = { id: 'unknown', provider: 'unknown' };
  const user = { id: 'user-selected', provider: 'other' };
  const candidate = { id: 'candidate', provider: 'string-ai' };
  const state = { model: initial };
  const receiver = { _modelRuntime: { checkAuth: () => auth }, agent: { state },
    get model() { return state.model; }, _getThinkingLevelForModelSwitch: () => 'off',
    sessionManager: { appendModelChange() {} }, setThinkingLevel() {}, _emitModelSelect: async () => {},
  };
  const pending = AgentSession.prototype.setModel.call(receiver as unknown as AgentSession, candidate as never);
  state.model = user;
  release({ type: 'api_key' }); await pending;
  assert.equal(state.model, candidate, '观察宿主缺少预期模型比较，不将其误报为修复通过');
});

test('OBS02 Pi 1.4.0 原生默认写队列不是旧值条件写入，插件不得另建保存者', async () => {
  let disk = JSON.stringify({ defaultProvider: 'other', defaultModel: 'old' });
  const manager = SettingsManager.fromStorage({ withLock(scope, update) {
    const next = update(scope === 'global' ? disk : undefined);
    if (scope === 'global' && next !== undefined) disk = next;
  } });
  await manager.reload();
  assert.equal(manager.getGlobalSettings().defaultModel, 'old');
  manager.setDefaultModelAndProvider('string-ai', 'candidate');
  disk = JSON.stringify({ defaultProvider: 'other', defaultModel: 'concurrent-user-choice' });
  await manager.flush();
  assert.deepEqual(manager.drainErrors(), []);
  assert.equal(JSON.parse(disk).defaultModel, 'candidate', '观察覆盖窗口，不承诺多进程原子冲突保护');
});
