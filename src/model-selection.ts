import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import type { Api, Model } from '@earendil-works/pi-ai';
import type { StringAiProvider } from './provider.js';

const nativeSelection = '输入 /model，搜索 string-ai 并高亮目标模型：Ctrl+S 保存原生默认，Enter 仅切换当前会话，Esc 取消。插件不会替你切换模型或写默认设置。';

function hasSelectedModel(model: Model<Api> | undefined): boolean {
  return !!model && !(model.provider === 'unknown' && model.id === 'unknown' && model.api === 'unknown');
}

function availableCount(ctx: ExtensionContext, provider: StringAiProvider): number {
  const known = provider.getModels();
  return ctx.modelRegistry.getAvailable().filter((model) => model.provider === 'string-ai'
    && known.some((item) => item.provider === model.provider && item.id === model.id
      && item.api === model.api && item.baseUrl === model.baseUrl)).length;
}

/** 只提供原生入口说明；Pi 1.4.0 不提供条件式切模/默认写入的原子接口。 */
function showGuidance(ctx: ExtensionContext, provider: StringAiProvider): void {
  if (!ctx.hasUI || ctx.mode !== 'tui') {
    ctx.ui.notify('String AI：请在交互界面使用 /model；命令行可使用 --provider string-ai --model <精确模型ID>。插件不修改默认设置。', 'info');
    return;
  }
  const status = provider.getStatus();
  if (status.lastError || status.stale) {
    ctx.ui.notify('String AI：目录刷新失败或已过期，请先用 /string-ai-status 查看认证、权限或网络错误，再用 /string-ai-refresh 重试。未选择模型。', 'error');
    return;
  }
  if (!status.configured || status.checkedAt === undefined) {
    ctx.ui.notify('String AI：请先 /login string-ai 并等待目录刷新；Key 保存不等于服务端验证成功。', 'warning');
    return;
  }
  const count = availableCount(ctx, provider);
  if (count === 0) {
    ctx.ui.notify(status.modelCount > 0
      ? 'String AI：目录已返回，宿主可用快照尚未就绪。请稍后用 /string-ai-model 查看；未判定为无可用模型。'
      : 'String AI：当前目录没有匹配的可用模型，请用 /string-ai-status 检查 Key 分组与能力档案。',
    status.modelCount > 0 ? 'info' : 'warning');
    return;
  }
  ctx.ui.notify(`String AI：当前可用模型 ${count} 个。${nativeSelection}价格为参考估算；此提示不发送推理请求。`, 'info');
}

/** 等宿主快照就绪后提示一次；只读、有界等待，不消费未就绪的提示机会。 */
export function registerModelSelection(pi: ExtensionAPI, provider: StringAiProvider): void {
  let currentContext: ExtensionContext | undefined;
  let lifecycle = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const prompted = new Set<string>();
  const cancelTimer = () => { if (timer) clearTimeout(timer); timer = undefined; };
  const schedule = () => {
    cancelTimer();
    const ctx = currentContext;
    if (ctx?.mode !== 'tui' || !ctx.hasUI) return;
    const started = lifecycle;
    const sessionId = ctx.sessionManager.getSessionId();
    // 仅等待内存快照/空闲状态，最多约 15 秒；不轮询网络或写入设置。
    let retries = 150;
    const check = () => {
      timer = undefined;
      try {
        if (started !== lifecycle || ctx !== currentContext || ctx.sessionManager.getSessionId() !== sessionId
          || prompted.has(sessionId) || hasSelectedModel(ctx.model)) return;
        const status = provider.getStatus();
        if (!status.configured || status.checkedAt === undefined || status.lastError || status.stale || status.modelCount === 0) return;
        if (!ctx.isIdle() || ctx.hasPendingMessages() || availableCount(ctx, provider) === 0) {
          if (retries-- > 0) { timer = setTimeout(check, 100); timer.unref?.(); }
          return;
        }
        showGuidance(ctx, provider);
        prompted.add(sessionId);
      } catch { /* 过期上下文或已关闭 UI 不写入；显式命令仍可重试。 */ }
    };
    timer = setTimeout(check, 0);
    timer.unref?.();
  };
  pi.registerCommand('string-ai-model', {
    description: '查看可用模型与原生选模/保存默认的操作提示，不切模、不写设置',
    handler: async (_args, ctx) => {
      try { showGuidance(ctx, provider); }
      catch { ctx.ui.notify('String AI：暂时无法读取模型状态，请稍后重试。', 'error'); }
    },
  });
  provider.onCatalogReady(schedule);
  pi.on('session_start', (_event, ctx) => { lifecycle++; currentContext = ctx; schedule(); });
  pi.on('session_shutdown', () => { lifecycle++; currentContext = undefined; cancelTimer(); });
}
