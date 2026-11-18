import { getAgentDir, type ExtensionAPI, type ModelRuntime } from '@earendil-works/pi-coding-agent';
import { CatalogError } from './catalog.js';
import { loadConfig, type StringAiConfig } from './config.js';
import { createStringAiProvider, currentStringAiProvider } from './provider.js';
import { registerModelSelection } from './model-selection.js';
import { registerAccountUI } from './account-ui.js';
import { modelRegistryFingerprint } from './model-registry.js';
import { formatModelDiagnostics } from './model-diagnostics.js';
import { join, resolve } from 'node:path';
import { createSavedKeyLogin } from './saved-key-login.js';
import { ProfileStore } from './profiles.js';
import { WindowsSecretStore } from './secret-store.js';
import { registerCatalogRefresh } from './catalog-refresh.js';

/** 只展示固定诊断文本，不回显服务响应、凭据或任意错误正文。 */
function catalogErrorDescription(code?: string): string {
  switch (code) {
    case 'auth':
      return '401 认证失败，请检查 Key 是否有效，或重新 /login string-ai。';
    case 'permission':
      return '403 权限不足，请检查 Key 所绑定分组及其模型权限。';
    case 'rate_limit':
      return '429 请求限流，请稍后重试并检查 Key 的使用限制。';
    case 'server':
      return '服务暂时不可用，请稍后重试。';
    case 'timeout':
      return '请求超时，请检查网络后重试。';
    case 'cancelled':
      return '刷新已取消。';
    case 'network':
      return '网络连接失败，请检查连接与端点设置。';
    case 'invalid_catalog':
      return '模型目录格式无效，请联系服务方确认接口。';
    case 'too_large':
      return '模型目录响应过大，请联系服务方确认接口。';
    case 'http':
      return 'HTTP 请求失败，请检查端点设置或稍后重试。';
    default:
      return '刷新失败，请检查认证、网络与模型配置。';
  }
}

function refreshErrorDescription(error: unknown): string {
  return catalogErrorDescription(error instanceof CatalogError ? error.code : undefined);
}

/** 认证与模型刷新交给宿主，加载插件时不自行联网。 */
export default function stringAiExtension(pi: ExtensionAPI): void {
  // 事件同步发送；可信启动器必须在返回前填入配置。
  // 普通 Pi 没有监听器时继续读取本地配置。
  const request: { config?: StringAiConfig; identity?: string; runtime?: Pick<ModelRuntime, 'getRegisteredNativeProvider' | 'registerNativeProvider'> } = {};
  pi.events?.emit('string-ai:launcher-config', request);
  const config = request.config ?? loadConfig(getAgentDir());
  const fixedIdentity = request.config !== undefined;
  const keyDirectory = !fixedIdentity && process.platform === 'win32' && config.baseUrl?.startsWith('https:')
    ? resolve(getAgentDir(), 'string-pi') : undefined;
  const keyLibraryIdentity = keyDirectory ? `${keyDirectory}\n${createSavedKeyLogin.toString()}` : undefined;
  const create = () => {
    const provider = createStringAiProvider(config, fixedIdentity, request.identity);
    if (keyDirectory && provider.auth.apiKey?.login) {
      provider.keyLibraryIdentity = keyLibraryIdentity;
      provider.auth.apiKey.login = createSavedKeyLogin(config,
        () => new ProfileStore(keyDirectory, new WindowsSecretStore(join(keyDirectory, 'secrets'))),
        provider.auth.apiKey.login);
    }
    if (fixedIdentity && provider.auth.apiKey) {
      provider.auth.apiKey.login = async () => {
        throw new Error('当前 String 窗口身份已固定；请用 /select-key 打开新窗口。');
      };
    }
    return provider;
  };
  // 专属启动器拥有独立 runtime，并在初次选模前显式预热；保留其公开握手。
  // 普通多会话 factory 没有 registry，不能先注册再检查（注册已覆盖共享实例）。
  const ensure = (registry: Pick<ModelRuntime, 'getRegisteredNativeProvider'>, register: (provider: ReturnType<typeof create>) => void) => {
    const current = registry.getRegisteredNativeProvider('string-ai');
    if (current) {
      const active = currentStringAiProvider(registry);
      if (active?.keyLibraryIdentity !== keyLibraryIdentity
        || !active?.canReuse?.(config, fixedIdentity, createStringAiProvider.toString(), request.identity, modelRegistryFingerprint()))
        throw new Error('String AI：共享 Provider 配置、身份模式或实现冲突，未覆盖现有实例；请使用独立运行时。');
      return active;
    }
    // 查询与注册之间没有 await；同 runtime 的并发 session_start 只能创建一次。
    const provider = create();
    register(provider);
    return provider;
  };
  // 显式宿主级激活契约（非 SDK startup 钩子），只供用户级资源加载器收集。
  // 不传配置/凭据，不创建会话，不使用固定身份启动器握手。
  if (!fixedIdentity) pi.events?.emit('percho:provider-activation:v1', {
    version: 1,
    id: 'string-ai',
    activate: (runtime: ModelRuntime) => {
      const provider = ensure(runtime, (value) => runtime.registerNativeProvider(value));
      return { deactivate: () => provider.deactivate() };
    },
  });
  if (fixedIdentity && request.runtime && request.identity) {
    const runtime = request.runtime;
    ensure(runtime, (provider) => runtime.registerNativeProvider(provider));
  }
  pi.on('session_start', (_event, ctx) => {
    try { ensure(ctx.modelRegistry, (provider) => pi.registerProvider(provider)); }
    catch (error) {
      ctx.ui.notify('String AI：共享 Provider 配置、身份模式或实现冲突，未覆盖现有实例；请使用独立运行时。', 'error');
      throw error;
    }
  });
  if (config.autoDiscoverModels) registerCatalogRefresh(pi);
  registerModelSelection(pi);
  const accountUI = registerAccountUI(pi);
  pi.registerCommand('string-ai-help', {
    description: '查看 String AI 接入帮助，不发送网络请求',
    handler: async (_args, ctx) => {
      ctx.ui.notify([
        'String AI：在 https://www.string.ink 创建普通 API Key。',
        '/login string-ai 输入 Key。登录后自动刷新目录；选模型用 /model，高亮后 Ctrl+S 保存默认，Enter 只切换当前会话。',
        ...(keyDirectory ? ['/login string-ai 也可新增命名 Key、选择已保存 Key、更名或移除；每次启用前确认该 Key 的模型目录。'] : []),
        '没有可用模型时用 /string-ai-status 查看原因，再用 /string-ai-refresh 重试。',
        'Key 只在 /login string-ai 中输入。输入时不要录屏或共享终端。',
        '/logout 只清除 Pi 已保存的 Key；若设置了 STRING_AI_API_KEY，需从启动环境删除后重启。',
      ].join('\n'), 'info');
    },
  });
  pi.registerCommand('string-ai-refresh', {
    description: '通过宿主全量刷新模型目录并查询 String AI 账户；不发送推理请求',
    handler: async (_args, ctx) => {
      const active = currentStringAiProvider(ctx.modelRegistry);
      if (!active) { ctx.ui.notify('String AI：当前原生 Provider 未注册，请重新加载插件。', 'warning'); return; }
      // 与 Pi 的 modelNetworkEnabled 一致：变量存在即离线，包括空字符串。
      if (!active.baseUrl || process.env.PI_OFFLINE !== undefined) {
        ctx.ui.notify('String AI：未配置端点或处于离线模式，未发送请求。', 'warning');
        return;
      }
      try {
        if (!ctx.modelRegistry.getProviderAuthStatus('string-ai').configured) {
          ctx.ui.notify('String AI：尚未配置认证，请先使用 /login string-ai。', 'warning');
          return;
        }
        const result = await ctx.modelRegistry.refresh({ force: true })
          .finally(() => accountUI.refresh(ctx, true));
        if (result.aborted) {
          ctx.ui.notify('String AI：刷新已取消。', 'warning');
          return;
        }
        if (result.errors.has('string-ai')) {
          ctx.ui.notify(`String AI：${refreshErrorDescription(result.errors.get('string-ai'))}`, 'warning');
          return;
        }
        if (currentStringAiProvider(ctx.modelRegistry) !== active) { ctx.ui.notify('String AI：刷新期间实例已替换，请重新查看状态。', 'warning'); return; }
        const status = active.getStatus();
        const available = ctx.modelRegistry.getAvailable().filter((model) => model.provider === 'string-ai');
        if (status.checkedAt === undefined || (status.modelCount > 0 && available.length === 0)) {
          ctx.ui.notify('String AI：目录尚未发布到宿主可用快照，请稍后重新查看或刷新；未确认刷新成功。', 'warning');
          return;
        }
        if (status.modelCount === 0) {
          ctx.ui.notify(status.unknownCount > 0
            ? `String AI：${status.unknownCount} 个目录模型不是受支持的聊天模型、协议未支持或严格配置下缺少档案。请检查 autoDiscoverModels、useBuiltinModels；用 /string-ai-models 查看具体 ID 与原因。`
            : 'String AI：当前没有可用模型，请检查 Key 分组的模型范围。', 'warning');
          return;
        }
        ctx.ui.notify(`String AI：刷新完成，可用模型 ${status.modelCount}；未匹配模型 ${status.unknownCount}。${status.unknownCount ? '用 /string-ai-models 查看具体 ID 与原因。' : ''}用 /model 选择，Ctrl+S 保存默认。`, status.unknownCount ? 'warning' : 'info');
      } catch (error) {
        ctx.ui.notify(`String AI：${refreshErrorDescription(error)}`, 'error');
      }
    },
  });
  pi.registerCommand('string-ai-status', {
    description: '查看 String AI 配置状态，不发送网络请求',
    handler: async (_args, ctx) => {
      const active = currentStringAiProvider(ctx.modelRegistry);
      if (!active) { ctx.ui.notify('String AI：当前原生 Provider 未注册，请重新加载插件。', 'warning'); return; }
      const status = active.getStatus();
      const referenceCount = status.referenceModelCount ?? 0;
      const configured = ctx.modelRegistry.getProviderAuthStatus('string-ai').configured;
      const authentication = !configured ? '认证未配置' : status.configured ? '认证已解析（不代表服务端验证成功）' : '认证已配置，尚未解析';
      const available = ctx.modelRegistry.getAvailable().filter((model) => model.provider === 'string-ai');
      const catalogHint = !configured || status.lastError || status.stale || status.checkedAt === undefined ? ''
        : available.length > 0 ? '当前已有可用模型；历史启动警告不代表当前目录为空。'
        : status.modelCount > 0 ? '目录已返回，宿主可用快照尚未就绪，请稍后查看。'
        : status.unknownCount > 0 ? '目录已返回但没有匹配的聊天模型；检查协议类型、autoDiscoverModels 和 useBuiltinModels，不必反复登录。'
        : '当前目录为空，请检查 Key 分组的模型权限。';
      const automaticHint = status.catalogModelCount
        ? `Key目录自动接入 ${status.catalogModelCount}；缺失能力使用保守客户端默认，估算费用未知不代表免费。` : '';
      ctx.ui.notify(
        `String AI：端点${active.baseUrl ? '已配置' : '未配置'}；${authentication}；可用模型 ${available.length}；目录模型 ${status.catalogCount ?? status.modelCount + status.unknownCount}；已匹配模型 ${status.modelCount}；未知模型 ${status.unknownCount}；Pi参考模板 ${referenceCount}；插件参考 ${status.pluginReferenceModelCount ?? 0}；String档案 ${status.stringProfileModelCount ?? 0}；用户档案 ${status.explicitModelCount ?? 0}。${automaticHint}${referenceCount > 0 ? 'Pi上游参考能力/估算费用，非String分组实际账单。' : ''}${status.pluginReferenceModelCount ? '插件参考能力及估算费用不是String实测或账单。' : ''}${status.unknownCount ? '用 /string-ai-models 查看具体 ID 与原因。' : ''}${status.stale ? '目录陈旧，请用 /string-ai-refresh 重新确认。' : ''}${status.lastError ? `最近目录错误：${catalogErrorDescription(status.lastError.code)}` : ''}${catalogHint}认证使用 /login string-ai，配置修改后使用 /reload 或重启宿主。`,
      status.stale || status.lastError || status.unknownCount > 0 || (status.checkedAt !== undefined && available.length === 0 && status.modelCount === 0) ? 'warning' : 'info',
      );
    },
  });
  pi.registerCommand('string-ai-models', {
    description: '查看模型 ID、档案来源与未匹配原因；可用精确 ID 查询，不联网',
    handler: async (args, ctx) => {
      const active = currentStringAiProvider(ctx.modelRegistry);
      if (!active) { ctx.ui.notify('String AI：当前原生 Provider 未注册，请重新加载插件。', 'warning'); return; }
      const status = active.getStatus();
      ctx.ui.notify(formatModelDiagnostics(active.getModelDiagnostics?.(), status.stale, args.trim()),
        status.stale || status.unknownCount > 0 || status.lastError ? 'warning' : 'info');
    },
  });
}
