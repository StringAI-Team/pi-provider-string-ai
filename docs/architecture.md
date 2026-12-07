# 架构设计与模块边界

本文介绍 `pi-provider-string-ai`（正式版 `0.1.0`）的整体分层、核心数据流、并发与身份撤销机制，以及内置模型能力注册表的上游溯源方式，供开源贡献者与宿主集成维护者参考。

## 1. 设计目标与核心约束

- **加载期零网络副作用**：扩展入口注册命令与事件监听器时不主动读取环境变量、不解析凭据、不发起任何 HTTP 请求；所有网络交互均由宿主会话启动确认、登录、空闲刷新、显式刷新或推理前准入按需触发。
- **授权目录驱动 + 四级能力解析**：网关 `/models` 目录决定当前 API Key 被授权访问的模型集合；本地注册表按“用户显式档案 > 插件内置精确档案 > 宿主精确参考模板 > Key 目录兼容发现（`autoDiscoverModels` 开启时）”四级优先级构建运行模型，不进行跨协议自动重试或模型 ID 改写。
- **同运行时单实例复用**：在多会话宿主中，通过配置规范化摘要、实现指纹与注册表指纹（含目录解析指纹）校验复用同一 `StringAiProvider` 实例；若配置或身份模式冲突，显式报错并拒绝静默覆盖其他活动会话。
- **脱敏失败关闭**：配置校验拒绝未知字段与非 HTTPS 远程地址；目录与账户异常统一映射为白名单错误码，不向 UI 或日志拼入远端响应正文或凭据。

## 2. 源码模块职责

在 `0.1.0` 中，npm 发布白名单（`package.json` 的 `files` 字段加上 `package.json`、`README.md`、`CHANGELOG.md` 共 21 个文件）包含以下 17 个生产源码模块：

| 模块路径 | 核心职责 |
| --- | --- |
| `src/index.ts` | Pi 扩展入口：处理共享实例复用、发布 `percho:provider-activation:v1` 宿主激活事件、挂载启动与空闲目录刷新、状态栏及 6 个 `/string-ai-*` 斜杠命令。 |
| `src/config.ts` | 读取并严格校验 `string-ai.json`：规范化 `baseUrl`、解析 `useBuiltinModels` 与 `autoDiscoverModels` 默认规则、校验显式 `ModelProfile` 及协议专属 `compat` 约束。 |
| `src/catalog.ts` | 请求 `GET <baseUrl>/models`：执行超时控制、响应体积与条目上限（最多 1000 项）保护、提取目录元数据、重复 ID 去重及 `CatalogError` 分类。 |
| `src/catalog-profile.ts` | 解析 `/models` 条目的可选元数据（协议、上下文、输出上限、模态、非聊天类型过滤），为 `autoDiscoverModels` 生成保守的 `key-catalog` 对话兼容档案并输出实现指纹。 |
| `src/catalog-refresh.ts` | 管理会话启动时的自动凭据解析与目录确认，以及按共享原生 Provider 实例合并的 5 分钟空闲后台目录刷新循环（最后一个会话关闭时自动清理）。 |
| `src/model-profiles.ts` | 维护随包发布的版本化精确模型能力档案（`2026-11-18.2`，共 18 个 `string-profile` / `plugin-reference` 精确型号）、上游完整性摘要及已知能力缺口说明。 |
| `src/model-registry.ts` | 执行四级优先级解析（`explicit` > `string-profile`/`plugin-reference` > `pi-reference` > `key-catalog`），计算注册表指纹并生成结构化模型诊断。 |
| `src/model-diagnostics.ts` | 将模型匹配诊断渲染为长度受限且转义终端控制字符/双向文本字符的只读报告，供 `/string-ai-models` 展示。 |
| `src/deepseek-responses.ts` | 定义经实测走 `/v1/responses` 协议的 DeepSeek V4 系列基础能力档案。 |
| `src/provider.ts` | 实现原生 `Provider`：管理认证解析、同身份目录并发合并、原子快照发布、代次隔离撤销、多协议流式分发及请求发送前同步终检。 |
| `src/model-selection.ts` | 监听目录就绪事件，在空闲且未选模的交互式 TUI 会话中提供单次非侵入选模引导，并实现 `/string-ai-model`。 |
| `src/account-api.ts` | 请求并严格校验网关扩展接口 `/sub2api/balance`、`/sub2api/billing` 与分批 `/sub2api/pricing`（每批最多 100 个模型 ID）。 |
| `src/account-state.ts` | 维护与当前 `(apiKey, baseUrl)` 绑定的钱包余额、倍率及精简选择器价卡标签（输入/输出单价 + Key/模型倍率），处理过期标记与权限撤销联动。 |
| `src/account-ui.ts` | 负责交互式会话底部状态栏展示、每 60 秒及每轮对话后的后台钱包刷新、价卡变更通知与 `/string-ai-balance` 命令。 |
| `src/saved-key-login.ts` | 在 Windows HTTPS 场景下包装原生 API Key 登录流程，提供命名 Key 选择、新增、更名、移除及启用前目录预确认。 |
| `src/profiles.ts` | 管理本地命名 Key 的非敏感元数据索引（按完整端点隔离、独占文件锁与 `revision` 乐观并发控制）。 |
| `src/secret-store.ts` / `src/secret-store.ps1` | 封装 Windows DPAPI（`CurrentUser`）密钥读写桥接，确保明文 API Key 不落入 JSON 索引、命令行参数或错误堆栈。 |

> 仓库中另有实验性独立启动器源码（如 `src/string-pi.ts`、`src/launcher-*.ts`）、宿主补丁目录 `host-patch/` 与本地模拟脚本 `scripts/`，这些文件均不在 npm 插件发布白名单内。

## 3. 核心数据流与生命周期

### 3.1 启动、实例绑定与空闲目录同步

1. 宿主加载扩展入口 `stringAiExtension(pi)`，读取本地 `string-ai.json`（不存在则使用默认 `version: 1` 配置）。
2. 在支持宿主级预激活的桌面环境（如打了配套补丁的 Percho）中，插件同步发出 `percho:provider-activation:v1` 事件，允许宿主在创建任何会话前注册共享原生 Provider。
3. 在标准 Pi CLI 中，`session_start` 事件触发时，插件在同一同步调用栈内检查 `ctx.modelRegistry.getRegisteredNativeProvider('string-ai')`：若不存在则创建并注册，若已存在则通过 `canReuse(...)` 核验配置、身份模式、注册表指纹与实现指纹一致后复用。
4. `catalog-refresh.ts` 在会话启动后（非 `PI_OFFLINE` 且宿主允许模型联网时）通过宿主公开认证接口解析当前凭据并自动确认模型目录；随后对同一共享 Provider 实例维护单一的 **5 分钟空闲刷新循环**（仅在所有绑定会话均空闲且无在途刷新时触发，不改动当前已选模型，所有会话关闭后自动销毁定时器）。

### 3.2 并发合并与代次撤销状态机

`src/provider.ts` 内部维护三组单调递增序号，防止慢请求回写旧身份数据：

- `identityEpoch`：每当当前有效凭据发生变化、清空或收到 `401` 撤销时递增，使在途的旧身份目录请求结果直接作废。
- `authGeneration`：每当收到 `401`、`403` 或登出清空授权时递增，立即阻断后续模型流式准入。
- `generation`：每次发起新刷新时递增，仅允许当前同一 `(apiKey, baseUrl)` 的最新结果或并发合并（`inflight`）请求落盘内存快照。

### 3.3 多协议推理分发与发送前终检

调用 `provider.stream(model, context, options)` 时按以下顺序执行：

1. **同步终检**：校验目标模型当前仍在已确认的 `verifiedIds` 集合内，且 `options.transport` 未显式请求被禁止的传输层（仅允许默认或 `'sse'`，显式 `'websocket'` 立即拒绝）。
2. **补全已确认目录**：若此前尚未完成首次目录确认且未处于离线模式，在发起推理前先用当前请求携带的 `apiKey` 完成一次目录确认。
3. **协议参数塑形与原生分发**：
   - `openai-responses`：调用 `streamOpenAIResponses`，按 `thinkingLevelMap` 映射 `reasoningEffort`，并在模型不支持长缓存保留时收敛 `cacheRetention`。
   - `anthropic-messages`：调用 `streamAnthropic`，对 `forceAdaptiveThinking` 模型统一走自适应思考预算映射。
   - `openai-completions`：调用 `streamOpenAICompletions`，按 `compat` 注入 Z.ai `thinking` 对象、Kimi 助手 `reasoning_content` 续写参数或网关桥接思考强度，默认附加 `store: false`（除非档案声明 `supportsStore: false`）。

## 4. 账户与目录错误联动策略

模型目录与账户钱包采用解耦但协同的失效规则：

- **任意接口返回 `401`**：视为当前 API Key 认证失效，同时撤销可用模型目录、价卡与钱包有效状态。
- **目录接口返回 `403`**：仅撤销模型目录与关联价卡；独立钱包余额（`/sub2api/balance`）若仍可访问则予以保留，方便用户通过 `/string-ai-balance` 排查是否因欠费或分组变更受限。
- **网络超时或 `5xx`**：若此前同一身份已有验证通过的快照，保留快照并标记 `stale: true`，提示用户稍后通过 `/string-ai-refresh` 重新确认，不把临时故障伪装为空账户或零余额。

## 5. 上游能力参考数据溯源说明

`src/model-profiles.ts` 中标记为 `plugin-reference` 的 15 个内置精确参考档案（另有 3 个 `string-profile` DeepSeek 实测档案，合计 18 个内置精确型号）仅引用上游公开的模型静态能力元数据（上下文窗口、最大输出 token、模态类型、思考档位映射与基础参考单价），**不包含任何上游服务端点、认证逻辑、自动回退策略或会话扩展**：

- `@earendil-works/pi-ai@1.5.2` 静态目录快照（校验固定归档 SHA-512）：用于 `claude-fable-5-2`、`gpt-6.1-terra`、`glm-5.2`、`glm-5.3`、`glm-5.3-flash`、`kimi-k3`、`kimi-k3.1-pro`、`gemini-3.6-flash`、`gemini-3.7-flash`、`gemini-3.8-flash`、`gemini-4-argon`。
- Pi 官方公开 OpenAI 模型目录响应快照（校验固定响应 SHA-256）：用于 `gpt-6.2-astra`、`gpt-6.2-sol`。
- Pi 官方公开 Google 模型目录响应快照（校验固定响应 SHA-256）：用于 `gemini-4-carbon`、`gemini-4-hydrogen`，并结合网关 Chat Completions 桥接实现裁剪了无法忠实映射的思考档位。

可通过只读脚本 `node scripts/verify-model-references.mjs` 在内存中重新核验上述固定哈希与字段一致性。详细维护流程见 [model-registry-maintenance.md](model-registry-maintenance.md)。