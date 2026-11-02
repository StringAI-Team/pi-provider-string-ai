import { appendFileSync } from 'node:fs';
import { createToolGuard } from './policy.mjs';
import { banner, fixtureProfile } from './model.mjs';

export default function demoExtension(pi) {
  const work = process.env.LOCAL_DEMO_WORK;
  if (!work || process.cwd() !== work) throw new Error('本地演示工作目录不一致');
  const guard = createToolGuard(work);
  const help = `${banner}\n输入 /demo-run 开始固定任务：read → edit → write → bash。\n/string-ai-status 查看原生 Provider 状态，/model 查看模型。\n!shell 已禁用。/new 仅重置对话；重启 demo 才创建新的文件。\n/exit 退出，成果保留：${work}`;
  pi.on('session_start', async (_event, ctx) => {
    ctx.ui.setStatus('local-demo', banner);
    ctx.ui.setWidget('local-demo', [banner, '输入 /demo-run 开始实际工具演示；/demo-help 帮助', `成果：${work}`]);
    // 宿主已在 PI_OFFLINE 下初始化；仅此显式回环目录刷新临时在线。
    // 预加载的单端口网络护栏仍有效，不放宽 Provider 的离线政策。
    const offline = process.env.PI_OFFLINE;
    let refreshed;
    try {
      delete process.env.PI_OFFLINE;
      refreshed = await ctx.modelRegistry.refresh({ providers: ['string-ai'], allowNetwork: true, force: true });
    } finally {
      if (offline === undefined) delete process.env.PI_OFFLINE;
      else process.env.PI_OFFLINE = offline;
    }
    if (refreshed.aborted || refreshed.errors.has('string-ai')) throw new Error('本地模拟目录初始化失败');
    const model = ctx.modelRegistry.find('string-ai', fixtureProfile.id);
    if (!model || !await pi.setModel(model)) throw new Error('本地模拟模型选择失败');
    pi.setActiveTools(['read', 'edit', 'write', 'bash']);
    ctx.ui.notify(help, 'info');
  });
  pi.registerCommand('exit', { description: '退出本地演示，保留成果文件', handler: async (_args, ctx) => ctx.shutdown() });
  pi.registerCommand('demo-help', { description: '本地模拟：说明与安全边界', handler: async (_args, ctx) => ctx.ui.notify(help, 'info') });
  const start = async (_args, ctx) => {
    if (!ctx.isIdle()) { ctx.ui.notify('请等待本轮演示结束。', 'warning'); return; }
    pi.sendUserMessage('开始演示');
  };
  pi.registerCommand('demo-run', { description: '本地模拟：运行真实 read/edit/write/bash 示例', handler: start });
  pi.registerCommand('demo', { description: '本地演示（/demo-run 的别名）', handler: start });
  pi.on('input', (event, ctx) => {
    if (event.text.trimStart().startsWith('!')) {
      ctx.ui.notify('本地模拟拒绝任意 !shell；仅允许 /demo-run 中的固定 node 测试。', 'warning');
      return { action: 'handled' };
    }
    return { action: 'continue' };
  });
  // TUI 会在普通 input 钩子前处理 !，因此同时阻止这条原生路径。
  pi.on('user_bash', (_event, ctx) => {
    ctx.ui.notify('本地模拟拒绝任意 !shell；仅允许 /demo-run。', 'warning');
    return { result: { output: '本地模拟：已拒绝任意 shell，未执行。', exitCode: 1, cancelled: false, truncated: false } };
  });
  pi.on('tool_call', (event) => {
    const reason = guard(event.toolName, event.input);
    if (reason) return { block: true, reason, terminate: true };
  });
  pi.on('tool_result', (event) => {
    appendFileSync(process.env.LOCAL_DEMO_TOOL_LOG, JSON.stringify({ toolName: event.toolName, isError: event.isError, content: event.content }) + '\n');
  });
}
