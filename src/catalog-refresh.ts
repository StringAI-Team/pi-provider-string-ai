import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import { currentStringAiProvider } from './provider.js';

const intervalMs = 5 * 60_000;
interface RefreshLoop {
  contexts: Set<ExtensionContext>;
  timer: ReturnType<typeof setInterval>;
  controller: AbortController;
  pending?: Promise<void>;
}
const loops = new WeakMap<object, RefreshLoop>();

/** One host-owned refresh per runtime; never write defaults or select a model. */
export function registerCatalogRefresh(pi: ExtensionAPI): void {
  let detach: (() => void) | undefined;
  pi.on('session_start', async (_event, ctx) => {
    detach?.();
    const registry = ctx.modelRegistry;
    const owner = currentStringAiProvider(registry);
    if (!owner) return;
    let loop = loops.get(owner);
    const run = (): Promise<void> => {
      if (!loop || loop.controller.signal.aborted || process.env.PI_OFFLINE !== undefined) return Promise.resolve();
      if (loop.pending) return loop.pending;
      const active = currentStringAiProvider(registry);
      if (!active || active !== owner) return Promise.resolve();
      const notify = () => {
        const context = [...current.contexts][0];
        try { context?.ui.notify('String AI：自动目录确认未完成；用 /string-ai-status 查看原因，修复后可重新登录或刷新。', 'warning'); } catch { /* Closed UI must not reject the refresh task. */ }
      };
      const status = active.getStatus();
      if (['auth', 'permission'].includes(status.lastError?.code ?? '')
        || (status.checkedAt !== undefined && Date.now() - status.checkedAt < intervalMs)
        || [...loop.contexts].some(context => !context.isIdle() || context.hasPendingMessages())) return Promise.resolve();
      const current = loop;
      const pending = (async () => {
        try {
          // The snapshot may lag native registration, especially for environment credentials.
          if (!registry.getProviderAuthStatus('string-ai').configured
            && !(await registry.getProviderAuth('string-ai'))?.auth.apiKey) return;
          if (current.controller.signal.aborted) return;
          const result = await registry.refresh({ force: true, signal: current.controller.signal });
          if (!current.controller.signal.aborted && result.errors.has('string-ai'))
            notify();
        } catch {
          if (!current.controller.signal.aborted) notify();
        }
      })();
      current.pending = pending;
      void pending.finally(() => { if (current.pending === pending) current.pending = undefined; });
      return pending;
    };
    if (!loop) {
      const timer = setInterval(() => { void run(); }, intervalMs);
      timer.unref?.();
      loop = { contexts: new Set(), timer, controller: new AbortController() };
      loops.set(owner, loop);
    }
    loop.contexts.add(ctx);
    const attached = loop;
    detach = () => {
      attached.contexts.delete(ctx);
      if (attached.contexts.size === 0) {
        clearInterval(attached.timer); attached.controller.abort();
        if (loops.get(owner) === attached) loops.delete(owner);
      }
    };
    await run();
  });
  pi.on('session_shutdown', () => { detach?.(); detach = undefined; });
}
