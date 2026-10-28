import { getAgentDir, type ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { CatalogError } from './catalog.js';
import { loadConfig, type StringAiConfig } from './config.js';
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
  // EventBus.emit is synchronous; the trusted launcher listener must assign before returning.
  // Ordinary Pi has no listener and retains the existing on-disk configuration path.
  const request: { config?: StringAiConfig } = {};
  pi.events?.emit('string-ai:launcher-config', request);
  const config = request.config ?? loadConfig(getAgentDir());
  const provider = createStringAiProvider(config);
  if (request.config && provider.auth.apiKey) {
    provider.auth.apiKey.login = async () => {
      throw new Error('当前 String 窗口身份已固定；请用 /select-key 打开新窗口。');
    };
  }
  pi.registerProvider(provider);
  registerModelSelection(pi, provider);
  const accountUI = registerAccountUI(pi, provider);
  pi.registerCommand('string-ai-help', {
    description: '查看 String AI 接入帮助，不发送网络请求',
    handler: async (_args, ctx) => {
      ctx.ui.notify([
        'String AI：在 https://www.string.ink 创建普通 API Key。',
        '/login string-ai 输入 Key。登录后自动刷新目录；选模型用 /model，高亮后 Ctrl+S 保存默认，Enter 只切换当前会话。',
        '没有可用模型时用 /string-ai-status 查看原因，再用 /string-ai-refresh 重试。',
        'Key 只在 /login string-ai 中输入。输入时不要录屏或共享终端。',
        '/logout 只清除 Pi 已保存的 Key；若设置了 STRING_AI_API_KEY，需从启动环境删除后重启。',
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
        ctx.ui.notify(`String AI：刷新完成，可用模型 ${status.modelCount}；缺少能力档案 ${status.unknownCount}。用 /model 选择，Ctrl+S 保存默认。`, 'info');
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
