import {
  createProvider,
  envApiKeyAuth,
  lazyStream,
  type Provider,
  type Model,
  type Api,
  type Credential,
  type StreamOptions,
} from '@earendil-works/pi-ai';
import { getBuiltinModels } from '@earendil-works/pi-ai/providers/all';
import { openAIResponsesApi, anthropicMessagesApi, openAICompletionsApi } from '@earendil-works/pi-ai/compat';
import { normalizeBaseUrl, type StringAiConfig, type StringAiApi } from './config.js';
import { CatalogError, discoverModels } from './catalog.js';
import { AccountState } from './account-state.js';

/** 最近一次认证解析与目录检查的脱敏快照；不主动读环境或联网。 */
export interface StringAiStatus {
  configured: boolean;
  modelCount: number;
  referenceModelCount?: number;
  unknownCount: number;
  stale: boolean;
  checkedAt?: number;
  lastError?: { code: string; status?: number };
}

export interface StringAiProvider extends Provider<StringAiApi> {
  readonly account: AccountState;
  setAccountEndpoint(baseUrl: string | undefined): void;
  /** 本地宿主在任何组合分发前调用；同步拒绝，不能替代原生 payload 终检。 */
  validateRequest(model: Model<Api>, options?: StreamOptions): void;
  getStatus(): StringAiStatus;
  /** 仅在有效目录发布后通知插件；监听器不能阻塞或改变刷新结果。 */
  onCatalogReady(listener: () => void): () => void;
}

/** 复用 Pi 原生认证和各协议适配器，不自行转换事件或失败重试。 */
export function createStringAiProvider(config: StringAiConfig): StringAiProvider {
  config = structuredClone(config);
  if (config.baseUrl)
    config = {
      ...config,
      baseUrl: normalizeBaseUrl(config.baseUrl, config.allowInsecureLocalhost),
    };
  const account = new AccountState(config.timeoutMs);
  account.identify(undefined, config.baseUrl);
  const catalogListeners = new Set<() => void>();
  let generation = 0;
  let authGeneration = 0;
  let resolvedKey: string | undefined;
  let catalogKey: string | undefined;
  let endpoint = config.baseUrl;
  let catalogEndpoint: string | undefined;
  const visible = () =>
    Boolean(catalogKey && catalogKey === resolvedKey && catalogEndpoint === endpoint);
  const allowed = (credential: Credential | undefined) =>
    visible() &&
    (credential === undefined ||
      (credential.type === 'api_key' && (!credential.key || credential.key === catalogKey)));
  let models: Model<StringAiApi>[] = [];
  let xaiReferenceIds = new Set<string>();
  let hasCatalog = false;
  let status: Omit<StringAiStatus, 'configured' | 'modelCount'> = {
    unknownCount: 0,
    stale: false,
  };
  // 环境凭据由宿主AuthContext解析；不能另读process.env破坏测试/浏览器隔离。
  const nativeAuth = envApiKeyAuth('String AI API Key', ['STRING_AI_API_KEY']);
  const apiKey = {
    ...nativeAuth,
    login: async (interaction: Parameters<NonNullable<typeof nativeAuth.login>>[0]) => {
      interaction.signal.throwIfAborted();
      interaction.notify({
        type: 'info',
        message:
          '请在 String 官网创建普通 API Key 时选择支持目标模型协议（Responses、Messages 或 Chat Completions）和第三方客户端的分组；Pi 无需再传 group。Pi参考模型能力与费用仅为兼容参考，非 String 能力确认或 String 账单。Pi 1.4 的 secret 输入是非遮罩输入，请不要录屏或共享终端。保存 Key 后等目录刷新和选模引导，也可用 /string-ai-model 查看操作提示；在原生 /model 高亮模型后按 Ctrl+S 保存默认，Enter 仅切换当前会话。插件不切模、不写设置。宿主首次 no default model 红字只是未设内置默认的提示，不等于认证失败；真实目录或权限错误仍需检查。',
      });
      // 提示后仍调用原生登录；凭据持久化与取消语义由 Pi 管理。
      if (!nativeAuth.login) throw new Error('String AI 原生 API Key 登录不可用。');
      return nativeAuth.login(interaction);
    },
    resolve: async (input: Parameters<typeof nativeAuth.resolve>[0]) => {
      const ticket = ++authGeneration;
      const result = await nativeAuth.resolve(input);
      if (ticket === authGeneration) {
        if (resolvedKey !== result?.auth.apiKey) {
          generation++;
          // 身份变化即销毁旧目录，不能切回旧身份后复活先前的授权快照。
          models = [];
          xaiReferenceIds.clear();
          hasCatalog = false;
          catalogKey = undefined;
          catalogEndpoint = undefined;
          status = { unknownCount: 0, stale: false };
        }
        resolvedKey = result?.auth.apiKey;
        account.identify(resolvedKey, endpoint);
      }
      return result;
    },
  };
  const knownModel = (model: {
    id: string;
    api: string;
    provider: string;
    baseUrl: string;
    type?: string;
  }) =>
    (model.type === undefined || model.type === 'chat') &&
    model.provider === 'string-ai' &&
    models.some((item) => item.id === model.id && item.api === model.api && item.baseUrl === model.baseUrl);
  const assertRequest = (model: Model<Api>, options?: StreamOptions) => {
    if (model.api === 'anthropic-messages' && options && 'client' in options && options.client !== undefined)
      throw new Error('String AI 不允许传入外部 client，请使用受控传输。');
    if (options?.transport && !['auto', 'sse'].includes(options.transport))
      throw new Error('String AI 仅支持 HTTP/SSE。');
    if (
      [model.headers, options?.headers].some(
        (headers) =>
          headers &&
          Object.keys(headers).some((name) => ['authorization', 'x-api-key'].includes(name.toLowerCase())),
      )
    ) {
      throw new Error('String AI 不允许覆盖认证头，请使用原生 API Key 认证。');
    }
    if (!visible() || options?.apiKey !== catalogKey || !knownModel(model)) {
      throw new Error('String AI 尚未确认当前凭据和端点下的模型可用性，请刷新模型目录。');
    }
  };
  // 只包装请求策略；事件、工具调用和SSE转换完全交给Pi原生适配器。
  const requestOptions = <T extends StreamOptions>(
    model: Model<Api>,
    options?: T,
  ): T & StreamOptions => {
    // 回调可修改展示属性，但请求身份与协议规则以初始快照为准。
    const identity = Object.freeze({
      id: model.id, api: model.api, provider: model.provider, baseUrl: model.baseUrl, type: model.type,
    });
    const includeEncryptedReasoning = identity.api === 'openai-responses'
      && model.reasoning && xaiReferenceIds.has(identity.id);
    let callbackModel = model;
    const assertIdentity = () => {
      for (const current of [model, callbackModel]) {
        if (current.id !== identity.id || current.api !== identity.api
          || current.provider !== identity.provider || current.baseUrl !== identity.baseUrl
          || current.type !== identity.type) {
          throw new Error('String AI 请求身份不得在回调或序列化期间改变。');
        }
      }
    };
    const assertPayload = (payload: unknown) => {
      if (
        typeof payload !== 'object' ||
        payload === null ||
        !('model' in payload) ||
        payload.model !== identity.id ||
        !('stream' in payload) ||
        payload.stream !== true ||
        (identity.api === 'openai-responses' && (!('store' in payload) || payload.store !== false))
      ) {
        throw new Error(
          'String AI 最终请求必须保持已确认的模型、stream=true；Responses 必须 store=false。',
        );
      }
    };
    return {
      ...options,
      // 不允许调用方自带 SDK 客户端替换受控 fetch 路径。
      ...(identity.api === 'anthropic-messages' ? { client: undefined } : {}),
      transport: 'sse',
      maxRetries: 0,
      onPayload: async (payload, requestModel) => {
        // 原生 xAI 适配器按 provider 名补加此字段；保留语义而不伪装 Provider。
        if (includeEncryptedReasoning) {
          const body = payload as { include?: string[] };
          body.include = [...new Set([...(body.include ?? []), 'reasoning.encrypted_content'])];
        }
        callbackModel = requestModel;
        const replacement = await options?.onPayload?.(payload, requestModel);
        assertIdentity();
        const finalPayload = replacement === undefined ? payload : replacement;
        assertPayload(finalPayload);
        return finalPayload;
      },
      fetch: (input, init) => {
        assertIdentity();
        assertRequest({ ...model, ...identity }, options);
        // 检查原生SDK已经序列化的原文，不再次调用toJSON或改写合法字段。
        let payload: unknown;
        try {
          if (typeof init?.body !== 'string') throw new Error();
          payload = JSON.parse(init.body);
        } catch {
          throw new Error('String AI 最终请求必须是可验证的 JSON。');
        }
        assertPayload(payload);
        return (options?.fetch ?? globalThis.fetch)(input, {
          ...init,
          redirect: 'error',
        });
      },
    } as T & StreamOptions;
  };
  // Pi 1.4.0 的扩展加载器对未知子路径按根入口别名展开；使用其显式支持的入口。
  const responses = openAIResponsesApi();
  const messages = anthropicMessagesApi();
  const completions = openAICompletionsApi();
  const adapter = (model: Model<Api>) => {
    switch (model.api) {
      case 'openai-responses': return responses;
      case 'anthropic-messages': return messages;
      case 'openai-completions': return completions;
      default: throw new Error('String AI 未支持该请求协议。');
    }
  };
  const provider = createProvider<StringAiApi>({
    id: 'string-ai',
    name: 'String AI',
    baseUrl: config.baseUrl,
    auth: { apiKey },
    models: [],
    api: {
      stream: (model, context, options) =>
        lazyStream(model, async () => {
          assertRequest(model, options);
          return adapter(model).stream(model, context, requestOptions(model, options));
        }),
      streamSimple: (model, context, options) =>
        lazyStream(model, async () => {
          assertRequest(model, options);
          return adapter(model).streamSimple(model, context, requestOptions(model, options));
        }),
    },
  });
  return {
    ...provider,
    validateRequest: assertRequest,
    account,
    setAccountEndpoint: (baseUrl) => {
      const next = baseUrl ? normalizeBaseUrl(baseUrl, config.allowInsecureLocalhost) : undefined;
      if (next === endpoint) return;
      generation++; endpoint = next; models = []; xaiReferenceIds.clear(); hasCatalog = false;
      catalogKey = undefined; catalogEndpoint = undefined; status = { unknownCount: 0, stale: false };
      account.identify(resolvedKey, endpoint);
    },
    onCatalogReady: (listener) => { catalogListeners.add(listener); return () => { catalogListeners.delete(listener); }; },
    getModels: () => (visible() ? structuredClone(models).map((model) => ({ ...model, name: model.name + account.priceLabel(model.id) })) : []),
    getAllModels: () => (visible() ? structuredClone(models).map((model) => ({ ...model, name: model.name + account.priceLabel(model.id) })) : []),
    filterModels: (items, credential) => (allowed(credential) ? items.filter(knownModel) : []),
    filterAllModels: (items, credential) =>
      allowed(credential) ? items.filter(knownModel) : [],
    getStatus: () => ({
      configured: Boolean(endpoint && resolvedKey),
      modelCount: visible() ? models.length : 0,
      ...((config.useBuiltinModels || config.useBuiltinOpenAIModels)
        ? {
            referenceModelCount: visible()
              ? models.filter(
                  (model) => !config.models.some((profile) => profile.id === model.id),
                ).length
              : 0,
          }
        : {}),
      ...(visible() ? structuredClone(status) : { unknownCount: 0, stale: false }),
    }),
    refreshModels: async (context) => {
      // 不读取stored，也不提供persist：授权目录仅限本实例内存。
      // 原生publish与本地代次双重检查，覆盖宿主刷新及直接并发调用。
      const ticket = ++generation;
      const publish = async (update: () => void) => {
        let applied = false;
        const accepted = await context.publish({
          update: () => {
            if (ticket !== generation || context.signal.aborted) return;
            update();
            applied = true;
          },
        });
        return accepted && applied && ticket === generation && !context.signal.aborted;
      };
      const key = context.credential?.type === 'api_key' ? context.credential.key : undefined;
      const requestedUrl = context.baseUrl ?? config.baseUrl;
      const baseUrl = requestedUrl
        ? normalizeBaseUrl(requestedUrl, config.allowInsecureLocalhost)
        : undefined;
      if (
        !(await publish(() => {
          endpoint = baseUrl;
          if (key) {
            authGeneration++;
            resolvedKey = key;
          }
          account.identify(resolvedKey, endpoint);
          if (catalogEndpoint !== baseUrl || (key && catalogKey !== key)) {
            models = [];
            xaiReferenceIds.clear();
            hasCatalog = false;
            status = { unknownCount: 0, stale: false };
            catalogKey = key;
            catalogEndpoint = baseUrl;
          }
        }))
      )
        return;
      if (!context.allowNetwork || !baseUrl || !key) return;
      let catalog: Awaited<ReturnType<typeof discoverModels>>;
      try {
        catalog = await discoverModels({
          baseUrl,
          apiKey: key,
          signal: context.signal,
          timeoutMs: config.timeoutMs,
        });
      } catch (error) {
        const failure = error instanceof CatalogError ? error : new CatalogError('network');
        await publish(() => {
          const revoked = failure.code === 'auth' || failure.code === 'permission';
          if (revoked) {
            if (failure.code === 'auth') account.clear();
            else account.revokePricing();
            models = [];
            xaiReferenceIds.clear();
            hasCatalog = false;
          }
          status = {
            ...status,
            unknownCount: revoked ? 0 : status.unknownCount,
            stale: hasCatalog,
            lastError: {
              code: failure.code,
              ...(failure.status === undefined ? {} : { status: failure.status }),
            },
          };
        });
        throw failure;
      }
      const profiles = new Map(config.models.map((profile) => [profile.id, profile]));
      const discoveredXaiIds = new Set<string>();
      const discovered: Model<StringAiApi>[] = catalog.flatMap(({ id }) => {
        const profile = profiles.get(id);
        if (!profile) {
          const sources = config.useBuiltinModels ? ['openai', 'anthropic', 'xai'] as const
            : config.useBuiltinOpenAIModels ? ['openai'] as const : [];
          // 只接受精确且无歧义的参考；名称前缀和 owned_by 不作为能力证据。
          const matches = sources.flatMap((source) => getBuiltinModels(source).filter((item) =>
            item.id === id && ['openai-responses', 'anthropic-messages', 'openai-completions'].includes(item.api)
            && (item.type === undefined || item.type === 'chat')));
          const reference = matches.length === 1 ? matches[0] : undefined;
          if (!reference) return [];
          if (reference.provider === 'xai') discoveredXaiIds.add(id);
          // 仅保留请求所必需的推理语义及明确的能力限制，不继承扩展能力。
          const messageCompat = (reference as Model<'anthropic-messages'>).compat;
          const responseCompat = (reference as Model<'openai-responses'>).compat;
          const compat = {
            ...(reference.api === 'anthropic-messages' && messageCompat?.forceAdaptiveThinking === true
              ? { forceAdaptiveThinking: true } : {}),
            ...(reference.api === 'anthropic-messages' && messageCompat?.supportsTemperature === false
              ? { supportsTemperature: false } : {}),
            ...(reference.api === 'openai-responses' && responseCompat?.supportsLongCacheRetention === false
              ? { supportsLongCacheRetention: false } : {}),
          };
          // 白名单复制，不能继承官方端点、认证、采样、fallback 或会话扩展。
          const {
            name,
            contextWindow,
            maxTokens,
            reasoning,
            input,
            cost,
            thinkingLevelMap,
            inputLimits,
          } = reference;
          return [
            structuredClone({
              id,
              name: `${name}（Pi参考）`,
              contextWindow,
              maxTokens,
              reasoning,
              input,
              cost,
              ...(thinkingLevelMap === undefined ? {} : { thinkingLevelMap }),
              ...(inputLimits === undefined ? {} : { inputLimits }),
              ...(Object.keys(compat).length === 0 ? {} : { compat }),
              api: reference.api as StringAiApi,
              provider: 'string-ai',
              // Anthropic SDK 自行追加 /v1/messages，其他适配器追加相对 /responses。
              baseUrl: reference.api === 'anthropic-messages' ? baseUrl.slice(0, -3) : baseUrl,
            }),
          ];
        }
        const { evidence: _evidence, api = 'openai-responses', ...capabilities } = profile;
        return [
          {
            ...capabilities,
            api,
            provider: 'string-ai',
            baseUrl: api === 'anthropic-messages' ? baseUrl.slice(0, -3) : baseUrl,
          },
        ];
      });
      const published = await publish(() => {
        catalogKey = key;
        catalogEndpoint = baseUrl;
        models = discovered;
        xaiReferenceIds = discoveredXaiIds;
        hasCatalog = true;
        status = {
          unknownCount: catalog.length - discovered.length,
          stale: false,
          checkedAt: Date.now(),
        };
      });
      if (published) {
        for (const listener of catalogListeners) {
          try { listener(); } catch { /* UI 订阅失败不改变目录刷新结果。 */ }
        }
      }
    },
  };
}
