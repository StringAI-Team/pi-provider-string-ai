// Percho v0.6.6 b56f2121782f78211e5e02b7fa1c8999feaddbf6; exact extracted methods; fixture storage/preferences.
let BUILTIN_PROVIDER_IDS, getSupportedThinkingLevels;
const LEGACY_PROVIDER_IDS = { azure: "azure-openai-responses" };
const NETWORK_REFRESH_TIMEOUT_MS = 15e3;
function cleanIds(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((id) => typeof id === "string").map((id) => id.trim()))].filter(Boolean).sort();
}
function cleanModelMap(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const entries = /* @__PURE__ */ new Map();
  for (const [provider, ids] of Object.entries(value)) {
    const key = provider.trim();
    if (!key) continue;
    const merged = cleanIds([...entries.get(key) ?? [], ...cleanIds(ids)]);
    if (merged.length) entries.set(key, merged);
  }
  return Object.fromEntries([...entries].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
}
function normalizeModelVisibility(value) {
  const raw = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const data = raw;
  const result = { hiddenModels: cleanModelMap(data.hiddenModels) };
  const providers = cleanIds(data.hiddenProviders);
  if (providers.length) result.hiddenProviders = providers;
  const visible = Object.fromEntries(
    Object.entries(cleanModelMap(data.visibleModels)).filter(([provider]) => providers.includes(provider))
  );
  if (Object.keys(visible).length) result.visibleModels = visible;
  return result;
}
function idsFor(map, provider) {
  return map && Object.hasOwn(map, provider) ? map[provider] ?? [] : [];
}
function isModelVisible(prefs, provider, modelId) {
  if (prefs.hiddenProviders?.includes(provider))
    return idsFor(prefs.visibleModels, provider).includes(modelId);
  return !idsFor(prefs.hiddenModels, provider).includes(modelId);
}
function providerModelVisibility(prefs, provider, modelIds) {
  if (!modelIds.length) return prefs.hiddenProviders?.includes(provider) ? "hidden" : "visible";
  const visible = modelIds.filter((id) => isModelVisible(prefs, provider, id)).length;
  return visible === modelIds.length ? "visible" : visible === 0 ? "hidden" : "mixed";
}
function replaceVisibility(prefs, visibility) {
  const next = { ...prefs, ...visibility };
  if (!visibility.hiddenProviders) delete next.hiddenProviders;
  if (!visibility.visibleModels) delete next.visibleModels;
  return next;
}
function withModelsHidden(prefs, provider, modelIds, hidden) {
  const key = provider.trim();
  if (!key) throw new Error("provider is required");
  const visibility = normalizeModelVisibility(prefs);
  const defaultHidden = visibility.hiddenProviders?.includes(key) ?? false;
  const map = { ...defaultHidden ? visibility.visibleModels : visibility.hiddenModels };
  const ids = new Set(idsFor(map, key));
  for (const id of cleanIds(modelIds)) {
    if (hidden !== defaultHidden) ids.add(id);
    else ids.delete(id);
  }
  if (ids.size) {
    const updated = { ...map, [key]: [...ids].sort() };
    if (defaultHidden) visibility.visibleModels = updated;
    else visibility.hiddenModels = updated;
  } else {
    delete map[key];
    if (defaultHidden) visibility.visibleModels = map;
    else visibility.hiddenModels = map;
  }
  return replaceVisibility(prefs, normalizeModelVisibility(visibility));
}
function withModelHidden(prefs, provider, modelId, hidden) {
  if (!modelId.trim()) throw new Error("modelId is required");
  return withModelsHidden(prefs, provider, [modelId], hidden);
}
function withProviderModelsHidden(prefs, provider, hidden) {
  const key = provider.trim();
  if (!key) throw new Error("provider is required");
  const visibility = normalizeModelVisibility(prefs);
  const providers = new Set(visibility.hiddenProviders ?? []);
  if (hidden) providers.add(key);
  else providers.delete(key);
  visibility.hiddenProviders = [...providers].sort();
  delete visibility.hiddenModels[key];
  if (visibility.visibleModels) delete visibility.visibleModels[key];
  return replaceVisibility(prefs, normalizeModelVisibility(visibility));
}
function haystack(model, groupName) {
  return `${model.label} ${groupName} ${model.provider} ${model.id}`.toLowerCase();
}
function filterModelGroups(groups, query) {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return groups;
  const result = [];
  for (const group of groups) {
    const items = group.items.filter((model) => {
      const text = haystack(model, group.name);
      return terms.every((term) => text.includes(term));
    });
    if (items.length > 0) result.push({ name: group.name, items });
  }
  return result;
}
class SettingsService {
  constructor(getRuntime) {
    this.getRuntime = getRuntime;
  }
  getRuntime;
  async readCustomProviders() {
    return {};
  }
  customModelMeta(customEntry) {
    const map = /* @__PURE__ */ new Map();
    const rawModels = customEntry?.models;
    if (!Array.isArray(rawModels)) return map;
    for (const raw of rawModels) {
      if (raw && typeof raw === "object" && typeof raw.id === "string") {
        map.set(raw.id, raw);
      }
    }
    return map;
  }
  async listProviders(options) {
    const runtime = await this.getRuntime();
    if (options?.forceNetwork) {
      const result = await runtime.refresh({
        allowNetwork: true,
        force: true,
        signal: AbortSignal.timeout(NETWORK_REFRESH_TIMEOUT_MS)
      });
      if (result.aborted) throw new Error("\u5237\u65B0\u6A21\u578B\u76EE\u5F55\u8D85\u65F6\uFF0C\u8BF7\u68C0\u67E5\u7F51\u7EDC\u540E\u91CD\u8BD5");
    } else {
      await runtime.refresh({ allowNetwork: false });
    }
    const customs = await this.readCustomProviders();
    const customIds = new Set(Object.keys(customs));
    return runtime.getProviders().map((provider) => {
      const status = runtime.getProviderAuthStatus(provider.id);
      const legacyId = LEGACY_PROVIDER_IDS[provider.id];
      const entryKey = customIds.has(provider.id) ? provider.id : legacyId && customIds.has(legacyId) ? legacyId : void 0;
      const customEntry = entryKey ? customs[entryKey] : void 0;
      const modelMeta = this.customModelMeta(customEntry);
      return {
        id: provider.id,
        name: provider.name || provider.id,
        custom: entryKey !== void 0,
        // 覆写 = models.json 条目存在、有 baseUrl 且 id 为内置（仅填 key 不算覆写）；全新 id = 真自定义
        overridesBuiltin: entryKey !== void 0 && typeof customEntry?.baseUrl === "string" && BUILTIN_PROVIDER_IDS.has(provider.id) || void 0,
        configured: status.configured,
        authSource: status.source,
        authLabel: status.label,
        // 订阅登录（OAuth）能力标记：UI 据此显示「订阅登录」入口（如 ChatGPT Plus/Pro、Claude Pro/Max）
        oauth: provider.auth.oauth ? {
          loginLabel: provider.auth.oauth.loginLabel,
          isSubscription: provider.auth.oauth.isSubscription
        } : void 0,
        // 交互式 api_key 登录（如 Google Vertex：API key/ADC/服务账号三选一）能力标记：UI 据此显示「登录」入口
        // （与自定义 provider 无关：自定义 provider 的 compose auth 会无条件造出 login，入口由表单承担）
        ...provider.auth.apiKey?.login ? { apiKeyLogin: true } : {},
        // 自定义 provider 回填 baseUrl/api，编辑表单预填用（key 永不回读）
        ...customEntry ? {
          baseUrl: typeof customEntry.baseUrl === "string" ? customEntry.baseUrl : void 0,
          api: typeof customEntry.api === "string" ? customEntry.api : void 0,
          // 已在 models.json 落盘的自定义模型定义：编辑表单预填用（区别于 runtime 全量 models）
          customModels: [...modelMeta.values()].map((raw) => ({
            id: String(raw.id),
            ...typeof raw.name === "string" ? { name: raw.name } : {},
            ...raw.reasoning === true ? { reasoning: true } : {},
            ...typeof raw.contextWindow === "number" ? { contextWindow: raw.contextWindow } : {},
            ...typeof raw.maxTokens === "number" ? { maxTokens: raw.maxTokens } : {},
            ...Array.isArray(raw.input) && raw.input.includes("image") ? { imageInput: true } : {}
          }))
        } : {},
        models: runtime.getModels(provider.id).map((model) => {
          const raw = modelMeta.get(model.id);
          return {
            id: model.id,
            name: model.name,
            ...raw ? {
              reasoning: raw.reasoning === true || void 0,
              contextWindow: typeof raw.contextWindow === "number" ? raw.contextWindow : void 0,
              maxTokens: typeof raw.maxTokens === "number" ? raw.maxTokens : void 0,
              imageInput: Array.isArray(raw.input) && raw.input.includes("image") || void 0
            } : {}
          };
        })
      };
    }).sort((a, b) => Number(b.configured) - Number(a.configured) || a.id.localeCompare(b.id));
  }
}
class BackendSeam {
  constructor(getModelRuntime, settings) {
    this.getModelRuntime = getModelRuntime;
    this.settings = settings;
  }
  getModelRuntime;
  settings;
  modelPrefs = { getPrefs: async () => ({ hiddenModels: {} }) };
  async listModels() {
    const [providers, prefs, runtime] = await Promise.all([
      this.settings.listProviders(),
      this.modelPrefs.getPrefs(),
      this.getModelRuntime()
    ]);
    return providers.flatMap(
      (provider) => provider.configured ? provider.models.filter((model) => isModelVisible(prefs, provider.id, model.id)).map((model) => {
        let thinkingLevels;
        let imageInput;
        try {
          const m = runtime.getModel(provider.id, model.id);
          if (m) {
            thinkingLevels = getSupportedThinkingLevels(m);
            imageInput = m.input.includes("image");
          }
        } catch {
          thinkingLevels = void 0;
          imageInput = void 0;
        }
        return {
          provider: provider.id,
          providerName: provider.name,
          id: model.id,
          label: model.name,
          authed: true,
          thinkingLevels,
          imageInput
        };
      }) : []
    );
  }
}
function makeBackend(runtime, helpers) {
  BUILTIN_PROVIDER_IDS = new Set(helpers.builtinProviders().map((p) => p.id));
  getSupportedThinkingLevels = helpers.getSupportedThinkingLevels;
  return new BackendSeam(async () => runtime, new SettingsService(async () => runtime));
}
function picker(models) {
  const groups = (() => {
    const map = /* @__PURE__ */ new Map();
    for (const m of models) {
      const group = map.get(m.provider);
      if (group) {
        group.items.push(m);
      } else {
        map.set(m.provider, { name: m.providerName || m.provider, items: [m] });
      }
    }
    return Array.from(map.values());
  })();
  const filtered = filterModelGroups(groups, "");
  const flat = filtered.flatMap((g) => g.items);
  return { groups: groups.length, flat: flat.length, empty: flat.length === 0 };
}
export {
  filterModelGroups,
  isModelVisible,
  makeBackend,
  normalizeModelVisibility,
  picker,
  providerModelVisibility,
  withModelHidden,
  withModelsHidden,
  withProviderModelsHidden
};
