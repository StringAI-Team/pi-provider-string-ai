import {
  createProvider,
  envApiKeyAuth,
  lazyStream,
  type Provider,
  type Model,
  type Api,
  type Credential,
  type StreamOptions,
  type RefreshModelsContext,
} from '@earendil-works/pi-ai';
import { openAIResponsesApi, anthropicMessagesApi, openAICompletionsApi } from '@earendil-works/pi-ai/compat';
import { normalizeBaseUrl, type StringAiConfig, type StringAiApi } from './config.js';
import { CatalogError, discoverModels } from './catalog.js';
import { AccountState } from './account-state.js';
import { modelRegistryFingerprint, resolveModelCatalog, type ModelDiagnostics } from './model-registry.js';

/** 最近一次认证解析与目录检查的脱敏快照；不主动读环境或联网。 */
export interface StringAiStatus {
  configured: boolean;
  modelCount: number;
  referenceModelCount?: number;
  catalogCount?: number;
  pluginReferenceModelCount?: number;
  stringProfileModelCount?: number;
  explicitModelCount?: number;
  catalogModelCount?: number;
  unknownCount: number;
  stale: boolean;
  checkedAt?: number;
  lastError?: { code: string; status?: number };
}

export interface StringAiProvider extends Provider<StringAiApi> {
  readonly account: AccountState;
  /** Non-secret library identity, set only by the ordinary plugin entry point. */
  keyLibraryIdentity?: string;
  /** 宿主撤销后本实例永久失效；只能重启新 runtime。 */
  deactivate(): void;
  /** 配置/实现/登录策略兼容性；只在同一宿主 registry 内复用，不缓存凭据。 */
  canReuse(config: StringAiConfig, fixedIdentity: boolean, implementation: string, identity?: string, registry?: string): boolean;
  setAccountEndpoint(baseUrl: string | undefined): void;
  /** 本地宿主在组合分发前等待；热目录同步校验，冷目录异步确认，不能替代发送终检。 */
  validateRequest(model: Model<Api>, options?: StreamOptions): void | Promise<void>;
  getStatus(): StringAiStatus;
  getModelDiagnostics(): ModelDiagnostics | undefined;
  /** 仅在有效目录发布后通知插件；监听器不能阻塞或改变刷新结果。 */
  onCatalogReady(listener: () => void): () => void;
}

/** 复用 Pi 原生认证和各协议适配器，不自行转换事件或失败重试。 */
function canonicalConfig(config: StringAiConfig): string {
  const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical)
    : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)])) : value;
  return JSON.stringify(canonical({ ...config,
    baseUrl: config.baseUrl ? normalizeBaseUrl(config.baseUrl, config.allowInsecureLocalhost) : undefined }));
}

export function createStringAiProvider(config: StringAiConfig, fixedIdentity = false, fixedIdentityId?: string): StringAiProvider {
  config = structuredClone(config);
  if (config.baseUrl)
    config = {
      ...config,
      baseUrl: normalizeBaseUrl(config.baseUrl, config.allowInsecureLocalhost),
    };
  const compatibility = canonicalConfig(config);
  const implementation = createStringAiProvider.toString();
  const registryFingerprint = modelRegistryFingerprint();
  const account = new AccountState(config.timeoutMs);
  account.identify(undefined, config.baseUrl);
  const catalogListeners = new Set<() => void>();
  let deactivated = false;
  let generation = 0;
  let authGeneration = 0;
  // 身份代次不随同身份刷新变化，专门防止 Key/端点 ABA 复活。
  let identityEpoch = 0;
  let discovery: { key: string; baseUrl: string; epoch: number; controller: AbortController; promise: Promise<Awaited<ReturnType<typeof discoverModels>>> } | undefined;
  let confirming: Promise<void> | undefined;
  let hostRefresh: { pending: Promise<boolean>; offline: boolean } | undefined;
  const invalidateIdentity = () => {
    identityEpoch++;
    discovery?.controller.abort();
    discovery = undefined; confirming = undefined;
  };
  // 每个等待者独立取消；目录 GET 自身有超时，不能由一个会话取消其他会话。
  const waitFor = <T>(pending: Promise<T>, signal?: AbortSignal): Promise<T> => new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = () => { if (timer) clearTimeout(timer); signal?.removeEventListener('abort', cancel); };
    const cancel = () => { finish(); reject(new CatalogError('cancelled')); };
    if (signal?.aborted) { void pending.catch(() => {}); cancel(); return; }
    signal?.addEventListener('abort', cancel, { once: true });
    timer = setTimeout(() => { finish(); reject(new CatalogError('timeout')); }, config.timeoutMs);
    pending.then((value) => { finish(); resolve(value); }, (error) => { finish(); reject(error); });
  });
  const discover = (key: string, baseUrl: string, signal?: AbortSignal) => {
    if (!discovery || discovery.key !== key || discovery.baseUrl !== baseUrl || discovery.epoch !== identityEpoch) {
      const controller = new AbortController();
      const current = { key, baseUrl, epoch: identityEpoch, controller,
        promise: discoverModels({ baseUrl, apiKey: key, signal: controller.signal, timeoutMs: config.timeoutMs }) };
      discovery = current;
      void current.promise.finally(() => { if (discovery === current) discovery = undefined; }).catch(() => {});
    }
    return waitFor(discovery.promise, signal);
  };
  let resolvedKey: string | undefined;
  let catalogKey: string | undefined;
  let endpoint = config.baseUrl;
  let catalogEndpoint: string | undefined;
  const visible = () =>
    Boolean(!deactivated && catalogKey && catalogKey === resolvedKey && catalogEndpoint === endpoint);
  const allowed = (credential: Credential | undefined) =>
    visible() &&
    (credential === undefined ||
      (credential.type === 'api_key' && (!credential.key || credential.key === catalogKey)));
  let models: Model<StringAiApi>[] = [];
  let diagnostics: ModelDiagnostics | undefined;
  let xaiReferenceIds = new Set<string>();
  let hasCatalog = false;
  let autoConfirm = true;
  let status: Omit<StringAiStatus, 'configured' | 'modelCount'> = {
    unknownCount: 0,
    stale: false,
  };
  let accountAuthRevocation = account.getAuthRevocationVersion();
  account.onChange(() => {
    const revocation = account.getAuthRevocationVersion();
    if (revocation === accountAuthRevocation) return;
    accountAuthRevocation = revocation;
    // 账户401同样撤销当前身份授权，迟到目录响应不得覆盖撤销。
    generation++; invalidateIdentity(); autoConfirm = false;
    models = []; xaiReferenceIds.clear(); hasCatalog = false;
    diagnostics = undefined;
    status = { unknownCount: 0, stale: false, lastError: { code: 'auth', status: 401 } };
  });
  // 环境凭据由宿主AuthContext解析；不能另读process.env破坏测试/浏览器隔离。
  const nativeAuth = envApiKeyAuth('String AI API Key', ['STRING_AI_API_KEY']);
  const apiKey = {
    ...nativeAuth,
    login: async (interaction: Parameters<NonNullable<typeof nativeAuth.login>>[0]) => {
      interaction.signal.throwIfAborted();
      interaction.notify({
        type: 'info',
        message:
          '在 https://www.string.ink 创建普通 API Key，然后在此输入。保存后等待目录刷新；用 /model 选择，Ctrl+S 保存默认，Enter 只切换当前会话。输入时不要录屏或共享终端。',
      });
      // 提示后仍调用原生登录；凭据持久化与取消语义由 Pi 管理。
      if (!nativeAuth.login) throw new Error('String AI 原生 API Key 登录不可用。');
      return nativeAuth.login(interaction);
    },
    resolve: async (input: Parameters<typeof nativeAuth.resolve>[0]) => {
      if (deactivated) return undefined;
      const ticket = ++authGeneration;
      const result = await nativeAuth.resolve(input);
      if (deactivated) return undefined;
      if (ticket === authGeneration) {
        if (resolvedKey !== result?.auth.apiKey) {
          generation++; invalidateIdentity();
          if (resolvedKey !== undefined) autoConfirm = false;
          // 身份变化即销毁旧目录，不能切回旧身份后复活先前的授权快照。
          models = [];
          diagnostics = undefined;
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
    if (deactivated) throw new Error('String AI 已停用，请重启宿主。');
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
    const epoch = identityEpoch;
    const key = options?.apiKey;
    let callbackModel = model;
    const assertIdentity = () => {
      if (epoch !== identityEpoch || options?.apiKey !== key) throw new Error('String AI 请求身份在发送前改变。');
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
        if (identity.api === 'openai-responses' && model.reasoning && xaiReferenceIds.has(identity.id)) {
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
  const refreshCatalog = async (context?: RefreshModelsContext): Promise<boolean> => {
    if (deactivated) return false;
      // 不读取stored，也不提供persist：授权目录仅限本实例内存。
      // 原生publish与本地代次双重检查，覆盖宿主刷新及直接并发调用。
      // 同身份离线阶段只同步本地状态，不能抢占自主联网确认的发布代次。
      // 联网发布仍互相取代；离线身份变化在获准提交时另行递增代次。
      let ticket = context?.allowNetwork === false ? generation : ++generation;
      const publish = async (update: () => void) => {
        let applied = false;
        const commit = () => {
          if (ticket !== generation || context?.signal.aborted) return;
          update(); applied = true;
        };
        // 自主确认只有本地代次授权；宿主刷新仍必须取得宿主 publish 授权。
        let accepted: boolean;
        if (context) {
          accepted = await context.publish({ update: commit });
        } else {
          commit();
          accepted = true;
        }
        return accepted && applied && ticket === generation && !context?.signal.aborted;
      };
      const key = context ? (context.credential?.type === 'api_key' ? context.credential.key : undefined) : resolvedKey;
      const requestedUrl = context ? context.baseUrl ?? config.baseUrl : endpoint;
      const baseUrl = requestedUrl
        ? normalizeBaseUrl(requestedUrl, config.allowInsecureLocalhost)
        : undefined;
      if (
        !(await publish(() => {
          if (endpoint !== baseUrl || (key && resolvedKey !== key)) {
            if (context?.allowNetwork === false) ticket = ++generation;
            if (resolvedKey !== undefined) autoConfirm = false;
            invalidateIdentity();
          }
          endpoint = baseUrl;
          if (key) {
            authGeneration++;
            resolvedKey = key;
          }
          account.identify(resolvedKey, endpoint);
          if (catalogEndpoint !== baseUrl || (key && catalogKey !== key)) {
            models = [];
            diagnostics = undefined;
            xaiReferenceIds.clear();
            hasCatalog = false;
            status = { unknownCount: 0, stale: false };
            catalogKey = key;
            catalogEndpoint = baseUrl;
          }
        }))
      )
        return false;
      if (context?.allowNetwork === false || process.env.PI_OFFLINE !== undefined || !baseUrl || !key) return true;
      let catalog: Awaited<ReturnType<typeof discoverModels>>;
      try {
        catalog = await discover(key, baseUrl, context?.signal);
      } catch (error) {
        const failure = error instanceof CatalogError ? error : new CatalogError('network');
        await publish(() => {
          const revoked = failure.code === 'auth' || failure.code === 'permission';
          if (revoked) {
            identityEpoch++; autoConfirm = false;
            if (failure.code === 'auth') account.clear();
            else account.revokePricing();
            models = [];
            diagnostics = undefined;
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
      const discovered = resolveModelCatalog(catalog, config, baseUrl);
      const published = await publish(() => {
        catalogKey = key;
        catalogEndpoint = baseUrl;
        models = discovered.models;
        diagnostics = discovered.diagnostics;
        xaiReferenceIds = discovered.xaiReferenceIds;
        hasCatalog = true;
        status = {
          unknownCount: catalog.length - discovered.models.length,
          stale: false,
          checkedAt: Date.now(),
        };
      });
      if (published) {
        for (const listener of catalogListeners) {
          try { listener(); } catch { /* UI 订阅失败不改变目录刷新结果。 */ }
        }
      }
      return published;
  };
  const confirmRequest = async (model: Model<Api>, options?: StreamOptions) => {
    const epoch = identityEpoch;
    const key = options?.apiKey;
    const identity = { id: model.id, api: model.api, provider: model.provider, baseUrl: model.baseUrl, type: model.type };
    const unchanged = () => {
      if (epoch !== identityEpoch || key !== options?.apiKey || Object.entries(identity).some(([field, value]) => model[field as keyof typeof identity] !== value))
        throw new Error('String AI 请求身份在目录确认期间改变，请重新发起请求。');
      if (options?.signal?.aborted) throw new CatalogError('cancelled');
    };
    unchanged();
    // 不用调用者的模型或 Key 修改当前身份；只确认宿主已解析的有效身份。
    if (!hasCatalog && autoConfirm && !['auth', 'permission'].includes(status.lastError?.code ?? '') && key && key === resolvedKey && endpoint && process.env.PI_OFFLINE === undefined) {
      const host = hostRefresh;
      const acceptedOffline = host ? await waitFor(host.pending, options?.signal) && host.offline : true;
      unchanged();
      // 仅获准的离线阶段完成不代表目录已确认；请求可以进行自己的首次确认。
      // 联网发布被拒绝、取消或失败时不得用自主发布绕过宿主授权。
      if (acceptedOffline && !hasCatalog && autoConfirm && key === resolvedKey
        && process.env.PI_OFFLINE === undefined && !['auth', 'permission'].includes(status.lastError?.code ?? '')) {
        if (!confirming) {
          const pending = refreshCatalog().then(() => {}); confirming = pending;
          void pending.finally(() => { if (confirming === pending) confirming = undefined; }).catch(() => {});
        }
        await waitFor(confirming, options?.signal);
      }
    }
    unchanged(); assertRequest(model, options);
  };
  // 本地宿主 await 钩子后可能有调度间隙；按原始 options 对象保存身份断言。
  const admissions = new WeakMap<StreamOptions, () => void>();
  const validateRequest = (model: Model<Api>, options?: StreamOptions): void | Promise<void> => {
    const epoch = identityEpoch;
    const identity = { id: model.id, api: model.api, provider: model.provider, baseUrl: model.baseUrl, type: model.type };
    const key = options?.apiKey;
    if (options) admissions.set(options, () => {
      if (epoch !== identityEpoch || key !== options.apiKey || Object.entries(identity).some(([field, value]) => model[field as keyof typeof identity] !== value))
        throw new Error('String AI 请求身份在准入后改变。');
    });
    if (hasCatalog || !autoConfirm || !resolvedKey || options?.apiKey !== resolvedKey || !endpoint
      || process.env.PI_OFFLINE !== undefined || ['auth', 'permission'].includes(status.lastError?.code ?? ''))
      return assertRequest(model, options);
    return confirmRequest(model, options);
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
          if (options) admissions.get(options)?.();
          const guarded = requestOptions(model, options);
          await confirmRequest(model, options);
          return adapter(model).stream(model, context, guarded);
        }),
      streamSimple: (model, context, options) =>
        lazyStream(model, async () => {
          if (options) admissions.get(options)?.();
          const guarded = requestOptions(model, options);
          await confirmRequest(model, options);
          return adapter(model).streamSimple(model, context, guarded);
        }),
    },
  });
  return {
    ...provider,
    canReuse: (next, fixed, source, identity, registry = modelRegistryFingerprint()) => !deactivated && fixed === fixedIdentity && (!fixed || (!!fixedIdentityId && identity === fixedIdentityId))
      && source === implementation && registry === registryFingerprint && canonicalConfig(next) === compatibility,
    validateRequest,
    deactivate: () => {
      deactivated = true; generation++; authGeneration++; invalidateIdentity(); autoConfirm = false;
      models = []; xaiReferenceIds.clear(); hasCatalog = false; resolvedKey = undefined;
      diagnostics = undefined;
      catalogKey = undefined; catalogEndpoint = undefined; account.identify(undefined, undefined);
      catalogListeners.clear();
    },
    account,
    setAccountEndpoint: (baseUrl) => {
      const next = baseUrl ? normalizeBaseUrl(baseUrl, config.allowInsecureLocalhost) : undefined;
      if (next === endpoint) return;
      generation++; invalidateIdentity(); autoConfirm = false; endpoint = next; models = []; xaiReferenceIds.clear(); hasCatalog = false;
      diagnostics = undefined;
      catalogKey = undefined; catalogEndpoint = undefined; status = { unknownCount: 0, stale: false };
      account.identify(resolvedKey, endpoint);
    },
    onCatalogReady: (listener) => { catalogListeners.add(listener); return () => { catalogListeners.delete(listener); }; },
    getModels: () => (visible() ? structuredClone(models).map((model) => ({ ...model, name: model.name + account.priceLabel(model.id, true) })) : []),
    getAllModels: () => (visible() ? structuredClone(models).map((model) => ({ ...model, name: model.name + account.priceLabel(model.id, true) })) : []),
    filterModels: (items, credential) => (allowed(credential) ? items.filter(knownModel) : []),
    filterAllModels: (items, credential) =>
      allowed(credential) ? items.filter(knownModel) : [],
    getModelDiagnostics: () => visible() && diagnostics ? structuredClone(diagnostics) : undefined,
    getStatus: () => ({
      configured: Boolean(endpoint && resolvedKey),
      modelCount: visible() ? models.length : 0,
      ...((config.useBuiltinModels || config.useBuiltinOpenAIModels)
        ? {
            referenceModelCount: visible()
              ? diagnostics?.entries.filter((entry) => entry.source === 'pi-reference').length ?? 0
              : 0,
          }
        : {}),
      ...(visible() && diagnostics ? {
        catalogCount: diagnostics.entries.length,
        pluginReferenceModelCount: diagnostics.entries.filter((entry) => entry.source === 'plugin-reference').length,
        stringProfileModelCount: diagnostics.entries.filter((entry) => entry.source === 'string-profile').length,
        explicitModelCount: diagnostics.entries.filter((entry) => entry.source === 'config').length,
        catalogModelCount: diagnostics.entries.filter((entry) => entry.source === 'key-catalog').length,
      } : {}),
      ...(visible() ? structuredClone(status) : { unknownCount: 0, stale: false }),
    }),
    refreshModels: (context) => {
      const current = { pending: refreshCatalog(context), offline: context.allowNetwork === false };
      // 离线读不能遮蔽正在进行的联网发布及其拒绝/取消结果。
      if (!hostRefresh || hostRefresh.offline || !current.offline) hostRefresh = current;
      void current.pending.finally(() => { if (hostRefresh === current) hostRefresh = undefined; }).catch(() => {});
      return current.pending.then(() => {});
    },
  };
}

/** 每次读取公开的原生注册入口；不把组合 Provider 强转，也不回退已替换实例。 */
export function currentStringAiProvider(registry: { getRegisteredNativeProvider?(id: string): Provider | undefined }): StringAiProvider | undefined {
  const current = registry.getRegisteredNativeProvider?.('string-ai') as Partial<StringAiProvider> | undefined;
  return current?.id === 'string-ai' && typeof current.getStatus === 'function'
    && typeof current.setAccountEndpoint === 'function' && typeof current.onCatalogReady === 'function'
    && current.account !== undefined ? current as StringAiProvider : undefined;
}
