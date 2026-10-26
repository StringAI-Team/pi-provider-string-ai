import { getAgentDir, type ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { CatalogError } from './catalog.js';
import { loadConfig } from './config.js';
import { createStringAiProvider } from './provider.js';
import { registerModelSelection } from './model-selection.js';
import { registerAccountUI } from './account-ui.js';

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
  const config = loadConfig(getAgentDir());
  const provider = createStringAiProvider(config);
  pi.registerProvider(provider);
  registerModelSelection(pi, provider);
  const accountUI = registerAccountUI(pi, provider);
  pi.registerCommand('string-ai-help', {
    description: '查看 String AI 接入帮助，不发送网络请求',
    handler: async (_args, ctx) => {
      ctx.ui.notify([
        'String AI：在官网 https://www.string.ink 创建普通 API Key，选择支持目标模型协议（Responses、Messages 或 Chat Completions）及第三方客户端的分组。',
        '最短流程：官网创建 Key → /login string-ai → 等待目录刷新和选模引导。TUI 登录后会自动刷新该 Provider。也可用 /string-ai-model；原生 /model 高亮模型后按 Ctrl+S 保存默认，Enter 仅切换当前会话。',
        '已有正常模型保留；无论候选数量多少，均由你在原生 /model 中选择。插件不切换模型、不写默认设置，也不发送推理请求。',
        'Pi 1.4.0 首次登录可能先显示 no default model 红字，这是宿主未配置内置默认的提示，不等于 Key 无效，也不证明服务端已验证。真实目录/鉴权错误请看 /string-ai-status。',
        'Key 仅在 Pi 原生 /login string-ai 中输入，不要贴到聊天或命令参数。',
        '默认无需 string-ai.json：精确匹配 OpenAI、Claude、Grok 的 Pi参考模板。旧 models:[] 会保持禁用内置参考模板；可删除仅用于旧模板的 models 字段，或显式开启 useBuiltinModels，然后 /reload。旧 useBuiltinOpenAIModels 仍仅启用 OpenAI。插件不会代改用户文件；未知模型仍不注册，需补充含 api 的有来源档案。',
        'No models available 可能是启动时追加的历史警告，不会因选模自动删除。以 /string-ai-status 当前可用数量和最近目录错误为准；它与 no default model 不是同一提示。',
        '/logout 移除 Pi 已保存凭据，但不会清除 STRING_AI_API_KEY 环境变量；若仍生效，请从启动环境移除该环境变量并重启 Pi。',
        'Pi 1.4.0 的 secret prompt 并非真正遮罩；输入时不要录屏或共享终端。Responses 的 store:false 不等于服务端不留日志。',
        '分组由 Key 决定；插件不另选分组，也不额外传 group。换分组、重新发现或故障诊断时使用 /string-ai-refresh，不是每次登录的必需步骤。',
      ].join('\n'), 'info');
    },
  });
  pi.registerCommand('string-ai-refresh', {
    description: '刷新 String AI 目录、余额、Key 倍率与估算价卡，不发送推理请求',
    handler: async (_args, ctx) => {
      // 与 Pi 的 modelNetworkEnabled 一致：变量存在即离线，包括空字符串。
      if (!config.baseUrl || process.env.PI_OFFLINE !== undefined) {
        ctx.ui.notify('String AI：未配置端点或处于离线模式，未发送请求。', 'warning');
        return;
      }
      try {
        if (!ctx.modelRegistry.getProviderAuthStatus('string-ai').configured) {
          ctx.ui.notify('String AI：尚未配置认证，请先使用 /login string-ai。', 'warning');
          return;
        }
        const result = await ctx.modelRegistry.refresh({ providers: ['string-ai'], allowNetwork: true, force: true })
          .finally(() => accountUI.refresh(ctx, true));
        if (result.aborted) {
          ctx.ui.notify('String AI：刷新已取消。', 'warning');
          return;
        }
        if (result.errors.has('string-ai')) {
          ctx.ui.notify(`String AI：${refreshErrorDescription(result.errors.get('string-ai'))}`, 'warning');
          return;
        }
        const status = provider.getStatus();
        if (status.modelCount === 0) {
          ctx.ui.notify(status.unknownCount > 0
            ? `String AI：${status.unknownCount} 个目录模型缺少能力档案，当前没有可用模型。请检查 useBuiltinModels，或补充含 api 的有来源档案。`
            : 'String AI：当前没有可用模型，请检查 Key 分组的模型范围。', 'warning');
          return;
        }
        ctx.ui.notify(`String AI：刷新完成，可用模型 ${status.modelCount}；缺少能力档案 ${status.unknownCount}。使用 /string-ai-model 查看原生选模提示；在 /model 高亮模型后按 Ctrl+S 保存默认，Enter 仅切换当前会话。`, 'info');
      } catch (error) {
        ctx.ui.notify(`String AI：${refreshErrorDescription(error)}`, 'error');
      }
    },
  });
  pi.registerCommand('string-ai-status', {
    description: '查看 String AI 配置状态，不发送网络请求',
    handler: async (_args, ctx) => {
      const status = provider.getStatus() as ReturnType<typeof provider.getStatus> & { referenceModelCount?: number };
      const referenceCount = status.referenceModelCount ?? 0;
      const configured = ctx.modelRegistry.getProviderAuthStatus('string-ai').configured;
      const authentication = !configured ? '认证未配置' : status.configured ? '认证已解析（不代表服务端验证成功）' : '认证已配置，尚未解析';
      const available = ctx.modelRegistry.getAvailable().filter((model) => model.provider === 'string-ai');
      const catalogHint = !configured || status.lastError || status.stale || status.checkedAt === undefined ? ''
        : available.length > 0 ? '当前已有可用模型；历史启动警告不代表当前目录为空。'
        : status.modelCount > 0 ? '目录已返回，宿主可用快照尚未就绪，请稍后查看。'
        : status.unknownCount > 0 ? '目录已返回但没有匹配档案；检查 useBuiltinModels 或补充含 api 的明确模型档案，不必反复登录。'
        : '当前目录为空，请检查 Key 分组的模型权限。';
      ctx.ui.notify(
        `String AI：端点${config.baseUrl ? '已配置' : '未配置'}；${authentication}；可用模型 ${available.length}；目录模型 ${status.modelCount}；未知模型 ${status.unknownCount}；Pi参考模板 ${referenceCount}。${referenceCount > 0 ? 'Pi上游参考能力/估算费用，非String分组实际账单。' : ''}${status.stale ? '目录陈旧，请用 /string-ai-refresh 重新确认。' : ''}${status.lastError ? `最近目录错误：${catalogErrorDescription(status.lastError.code)}` : ''}${catalogHint}认证使用 /login string-ai，配置修改后使用 /reload。`,
      status.stale || status.lastError || (status.checkedAt !== undefined && available.length === 0 && status.modelCount === 0) ? 'warning' : 'info',
      );
    },
  });
}
