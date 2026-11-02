import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import { normalizeBaseUrl } from './config.js';
import { currentStringAiProvider, type StringAiProvider } from './provider.js';

interface Options {
  fetch?: typeof globalThis.fetch;
  setInterval?: (callback: () => void, ms: number) => unknown;
  clearInterval?: (timer: unknown) => void;
}
/** 仅使用原生认证及公开 registry/UI API，不切换模型或写入默认设置。 */
export function registerAccountUI(pi: ExtensionAPI, provider?: StringAiProvider, options: Options = {}) {
  let context: ExtensionContext | undefined;
  let generation = 0;
  let timer: unknown;
  let unsubscribe: (() => void) | undefined;
  let unsubscribeCatalog: (() => void) | undefined;
  let busy: Promise<void> | undefined;
  let lastPricing = '';
  let pricingHint = '';

  const setTimer = options.setInterval ?? ((callback, ms) => { const handle = setInterval(callback, ms); handle.unref?.(); return handle; });
  const clearTimer = options.clearInterval ?? ((handle) => clearInterval(handle as ReturnType<typeof setInterval>));
  const tui = (ctx?: ExtensionContext) => ctx?.hasUI && ctx.mode === 'tui';
  const setStatus = (text?: string) => {
    try { if (tui(context)) context?.ui.setStatus?.('string-ai-account', text); } catch { /* UI 已关闭或被替换时不影响业务。 */ }
  };
  const accountLabel = () => (process.env.PI_OFFLINE !== undefined ? '离线模式，未联网。' : '') + (provider?.account.statusLabel() ?? '未注册') + pricingHint;
  const display = () => setStatus(accountLabel());
  // 账户展示不重建宿主快照；Pi 的部分刷新会丢失其他 Provider 的可用性过滤。
  // 动态模型名称由原生 /model 打开时的全量刷新读取，不取消后台目录。
  const accountChanged = () => {
    if (context && currentStringAiProvider(context.modelRegistry) !== provider) return;
    if (!provider) return;
    const slot = provider.account.snapshot().pricing;
    // 仅比较价卡内容与有效性；时间戳变化不应每分钟重复打断用户。
    const pricing = JSON.stringify({ data: slot.value?.data, multiplier: slot.value?.multiplier, conditions: slot.value?.conditions, stale: slot.stale, error: slot.error });
    if (pricing !== lastPricing) {
      const changed = (provider.getStatus().modelCount > 0 && (slot.value !== undefined || slot.error !== undefined)) || pricingHint !== '';
      lastPricing = pricing;
      if (changed) {
        pricingHint = ' · 价卡状态已更新，请重新打开 /model';
        // Pi 原生选择器只读取打开时的快照，不能承诺已打开面板自动更新。
        // 保留状态栏提示，即使通知被面板遮挡也仍有可靠的重新打开入口。
        try { if (tui(context)) context?.ui.notify('String AI：价卡已更新。请重新打开 /model 查看。', 'info'); } catch { /* UI 异常不影响账户查询。 */ }
      }
    }
    display();
  };
  const refresh = async (ctx: ExtensionContext, afterCurrent = false): Promise<void> => {
    const ticket = generation;
    if (busy) {
      await busy;
      if (!afterCurrent || ticket !== generation) return;
      return refresh(ctx);
    }
    const current = currentStringAiProvider(ctx.modelRegistry);
    if (!current) { setStatus(undefined); return; }
    if (current !== provider) {
      unsubscribe?.(); unsubscribeCatalog?.(); provider = current; lastPricing = ''; pricingHint = '';
      if (context && tui(context)) {
        unsubscribe = provider.account.onChange(accountChanged);
        unsubscribeCatalog = provider.onCatalogReady(() => { if (context) void refresh(context); });
      }
    }
    const work = async () => {
      // 固定本轮实例；每个异步边界后重新检查当前注册入口。
      const provider = current;
      const valid = () => ticket === generation && currentStringAiProvider(ctx.modelRegistry) === provider;
      let authenticated = false;
      try {
        if (!ctx.modelRegistry.getProviderAuthStatus('string-ai').configured) {
          provider.account.identify(undefined, undefined);
          provider.account.clearAuthResolution();
          display(); return;
        }
        // 离线时仍由原生认证在本地解析，及时使已切换身份的数据失效。
        const acceptsAuth = provider.account.authGuard();
        const auth = await ctx.modelRegistry.getProviderAuth('string-ai');
        if (!valid() || !acceptsAuth(auth?.auth.apiKey)) return;
        const base = auth?.auth.baseUrl ?? ctx.modelRegistry.getProvider('string-ai')?.baseUrl;
        const endpoint = base ? normalizeBaseUrl(base, true) : undefined;
        provider.setAccountEndpoint(endpoint);
        provider.account.identify(auth?.auth.apiKey, endpoint);
        // 同一身份解析成功也须清除本地解析错误；不能清除服务端401/403。
        provider.account.clearAuthResolution();
        if (!auth?.auth.apiKey || !endpoint || process.env.PI_OFFLINE !== undefined) { provider.account.cancel(); display(); return; }
        authenticated = true;
        await provider.account.refresh(provider.getModels().map((model) => model.id), options.fetch);
        if (!valid()) return;
        display();
      } catch {
        // 未确认身份时不得保留旧账户展示，也不回显任意异常文本。
        if (valid() && !authenticated) { provider.account.clear('auth_resolution'); display(); }
      }
    };
    const pending = work(); busy = pending;
    try { await pending; } finally { if (busy === pending) busy = undefined; }
  };
  const stop = () => {
    generation++;
    unsubscribe?.(); unsubscribe = undefined;
    // 会话只解除订阅；共享实例的数据和其他会话在途请求不属于本会话。
    lastPricing = ''; pricingHint = '';
    if (timer !== undefined) clearTimer(timer);
    timer = undefined;
    unsubscribeCatalog?.(); unsubscribeCatalog = undefined;
    setStatus(undefined);
    context = undefined; busy = undefined;
  };
  pi.on('session_start', (_event, ctx) => {
    stop(); context = ctx;
    provider = currentStringAiProvider(ctx.modelRegistry);
    if (!tui(ctx) || !provider) return;
    const started = generation;
    const backgroundRefresh = () => { if (started === generation && context) void refresh(context); };
    unsubscribe = provider.account.onChange(accountChanged);
    unsubscribeCatalog = provider.onCatalogReady(backgroundRefresh);
    timer = setTimer(backgroundRefresh, 60_000);
    backgroundRefresh();
  });
  pi.on('agent_end', (_event, ctx) => { if (tui(ctx) && context) { context = ctx; void refresh(ctx, true); } });
  pi.on('session_shutdown', stop);
  pi.registerCommand('string-ai-balance', {
    description: '查询 String AI 账户余额、当前 Key 有效倍率与估算价卡',
    handler: async (_args, ctx) => {
      await refresh(ctx, true);
      const current = currentStringAiProvider(ctx.modelRegistry);
      ctx.ui.notify(current ? (process.env.PI_OFFLINE !== undefined ? '离线模式，未联网。' : '') + current.account.statusLabel() : 'String AI：当前原生 Provider 未注册。', 'info');
    },
  });
  return { refresh };
}
