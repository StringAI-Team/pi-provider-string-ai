# String AI Pi Provider

为**官方 Pi** 增加 `string-ai` 提供商：复用原生 API Key 登录、模型选择、原生多协议流式适配器和文件/终端工具，不新增网关或定制 Agent。

**测试版 `0.1.0-beta.3`，使用 npm `beta` 渠道，不是稳定版。** 真实 String AI 模型调用尚未完成验收，官方 Pi 1.4.0 的 SEC-01 限制仍存在（见下方安全边界）。仅建议在独立测试目录使用限额、可撤销的普通 API Key 试用；不把回环模拟结果或 npm 可安装当成生产可用性保证。

## 0.1.0-beta.3 新增功能

本版包含多协议模型发现修复，以及 CLI 余额和 String 模型价格展示。下面的固定版本与 `@beta` 安装方式适用于已发布版本；本地源码包含尚未发布的修改，不等同于公开 beta.3。**2026-10-28 已用普通 API Key 验证正式服 `https://www.string.ink` 的 `/v1/sub2api/balance` 与 `/v1/sub2api/pricing` 返回 200。** 插件不会代改用户认证或默认模型。

## 本机真实试用

### 1. 官网创建 Key

在 `https://www.string.ink/` 创建普通 API Key。不要使用 WebChat 内部 Key 或浏览器登录态。

### 2. 在官方 Pi 安装插件

固定安装此测试版：

```sh
pi --version
pi install npm:pi-provider-string-ai@0.1.0-beta.3
pi list
```

若要跟随测试渠道，可安装 `npm:pi-provider-string-ai@beta`。已使用本地目录版本的用户，应先用 `pi remove <原本地插件路径>` 移除原来源，避免重复注册同名 Provider。

当前 `0.1.0-beta.3` 在 Windows / Node `22.23.2`、官方 Pi `1.4.0` 上验证普通插件加载、模拟工具闭环及实际包产物；历史版本还验证过 Node `24.21.0`，本版未重复该环境验收；引擎最低声明为 Node.js `>=22.19.0`，不代表所有满足声明的版本均已实测。开发者仍可使用 `pi install <本地源码目录>` 直接引用源码，不使用项目内 `.runtime` 副本；普通用户使用上方 npm 安装方式。尚未验证的 Pi 版本不属于支持承诺；`peerDependencies: "*"` 遵循 Pi 包规范，不是全版本兼容声明。

在专用测试项目目录启动 `pi`。已有窗口使用 `/reload` 或重启。

### 3. 登录、选择模型

```text
/login string-ai
/model
```

Key 只在本机 Pi 提示中输入，不发聊天、不放命令参数/源码/截图。Pi 1.4.0 原生 secret 输入并非真正遮罩，登录时避免录屏或共享终端；原生认证存储不是加密保险库。

Pi TUI 登录成功后自动刷新模型；从 `/model` 选择 `string-ai` 下当前可见的模型。**不需要登录 OpenAI/ChatGPT，也不需要填写 Codex TOML。** 默认 Base URL 为 `https://www.string.ink/v1`，全新安装通常无需 `string-ai.json`。

先测试短文本，再在测试目录做“读文件、修改、写测试、运行测试”。检查实际文件和测试输出。`gpt-6-astra` 只有在当前 Key 返回并出现在列表中时才能选；不要把示例当可用性保证。

辅助命令：

- `/string-ai-help`：查看登录和选模步骤，不联网。
- `/string-ai-model`：查看可用数量和 `/model` 操作，不联网、不改设置。
- `/string-ai-status`：查看认证、模型、缺档案、参考模板和过期状态，不联网。
- `/string-ai-refresh`：手动刷新模型目录、余额和价格；不发送推理请求。
- `/string-ai-balance`：查询当前 Key 所属账户的钱包余额；不要求先成功取得模型目录。

## CLI 余额与 String 价格

**当前未发布实现已接入正式服钱包和价卡。** 钱包读 `/v1/sub2api/balance`，价卡读 `/v1/sub2api/pricing`，倍率读 `/v1/sub2api/billing`。状态栏显示“账本余额 <原值> 积分”，模型名显示“积分/百万token”及 Key、模型倍率。服务端字段仍是历史 `USD`，界面不把它显示成美元。价格已含倍率，不再相乘，也不是逐次实扣。

**本地未发布修复：**无可用 Key 时显示“未配置 API Key，请先 /login string-ai”且不查询；有 Key 但未查询时显示“账户信息待查询，尚未验证接口”；离线与本地凭据解析错误分别提示。收到 404 时只显示“接口未找到（404）”，需检查端点、反向代理路由及服务端版本，不能直接断言后端不支持。401、403、限流、网络错误与超时各自区分。这些提示修复尚未进入 npm `0.1.0-beta.3`。尚未手动输入 Key 不代表没有凭据：Pi 可能已保存 Key，或存在 `STRING_AI_API_KEY`。

只使用现有 `/login string-ai` 的普通 API Key，不增加网站账号登录、OAuth、桌面应用或浏览器步骤。终端状态栏展示账户钱包余额、当前 Key 的有效倍率及更新时间；启动与任务完成后自动查询，运行期间低频刷新。网络失败不阻断模型调用：同一身份的旧数据注明过期，缺失数据不是零；换 Key 或端点不沿用旧账户信息。非交互模式不启动后台轮询，离线模式不发送这些查询。

原生 `/model` 高亮模型后显示 Key 倍率、模型倍率，以及输入、输出和缓存价格，单位为积分/百万 token。价格已含后端倍率，不再相乘；模型 ID、协议和默认设置不变。缺价或不可报价时显示固定原因，不用 Pi 参考价代替。

已打开的 `/model` 面板不会自动刷新价卡。价卡变化时提示重新打开 `/model`。

2026-10-28 用已保存的普通 API Key 只读探测正式服：`/v1/sub2api/balance` 返回 `sub2api.key_balance`，样例余额 `81.26692085`；`/v1/sub2api/pricing` 对 `gpt-6-astra`、`codex-auto-review` 返回可用 token 价，对 `gpt-image-2.5-flare` 返回 `pricing_incomplete`。未发送推理请求。该结果属于这一次探测，不是持续可用保证。本次不改 Pi 原生 `Model.cost`。

### 服务端怎样接上

不需要新建 Pi 专用服务器。配套代码属于 String 现有 `sub2api` 后端，复用账户、数据库与计价逻辑；npm 包只负责分发客户端，不能替代线上服务升级。服务维护者需先完成后端评审/CI，再在已有测试环境更新并验收，获准后推广生产。若实际反代已完整转发 `/v1/*` 到该服务，通常无需新域名或端口，但必须核对生效配置而非只看仓库模板。

使用默认服务的用户仍只需 `/login string-ai`，无需第二套登录或数据库配置。后端更新后运行 `/string-ai-refresh`、`/string-ai-balance`，重新打开 `/model` 查看价卡。验收须以合法普通测试 Key 分别获得余额、倍率、价格的预期 JSON 为准，不能把健康检查或未认证 401 当作接口已上线。后端未更新时，重新安装同一个 npm 版本不会补齐服务器接口。

## 未发布：Windows `string-pi` 专属入口

当前源码新增轻量 SDK 入口，在创建会话前使用本窗口的固定 Key 获取目录并明确选模；已有的普通 `pi` 插件流程不变。此入口**尚未发布，也未完成全部联合验收**，已发布 `0.1.0-beta.3` 不含它。仅从本仓库构建后运行：

```powershell
npm.cmd run build
node .\dist\string-pi.js --help
node .\dist\string-pi.js
node .\dist\string-pi.js --manage
```

- Windows DPAPI CurrentUser 保护秘密，本地 UUID 元数据与秘密分离；首次输入遮罩，不接受命令行 Key，不读取原生 `auth.json` 或环境 Key。此边界不防同一用户权限下的恶意进程。
- `/select-key` 只打开身份固定的新窗口，不更换旧窗口的 Key、不迁移旧历史；ready 握手后父窗口才以 revision 比较更新下次启动选择。取消、超时和冲突不覆盖已有选择。
- 选模顺序：`--model` → 每 Key 专属默认 → 当前授权目录内的 Pi 全局默认 → 用户明确选择。当前源码将原生 Ctrl+S 显式默认保存接回文件后端，Enter 只切当前会话；专属默认优先，需通过 `--manage` 清除后才继承全局默认。不承诺跨窗口全局默认 CAS。
- 首版拒绝同窗新建/fork/恢复/导入，改用不携带历史的新窗口；其他 Provider、用户/项目扩展、skills 和 `models.json` 叠加关闭，通用用途继续用原生 `pi`。
- 官网 Key 身份/完整能力接口未接入，本地别名不冒充官网名称，未知模型能力不猜测；离线不使用旧目录冒充本次授权。固定错误提示保留认证、权限、路由、限流、超时、空目录和能力未知等分类；版本冲突与提交不确定状态分开，不把未知写入结果说成未修改。

真实完整 TUI、存储独立复审、最终全量与包验证仍在收尾；方法替身、回环测试或历史包通过均不替代这些门槛。源码说明见本地路径 `docs/String启动器使用与边界.md`（不随 npm 分发）。本轮不发布 npm、不更改用户现有安装、不部署后端。

## 首次选模优化（0.1.0-beta.2）

以下行为从 `0.1.0-beta.2` 开始提供；旧版 `0.1.0-beta.1` 不含这些改动，固定安装旧版的用户需显式安装新版本。

- `/login string-ai` 后由宿主刷新目录。目录有效、宿主可用快照就绪、当前未选模且 TUI 空闲时，显示一次原生操作提示；已有正常模型保持不变。
- 随时用 `/string-ai-model` 查看可用模型数量和操作说明。该命令不弹自定义选模框、不切换模型、不读写默认设置；即使只有一个候选，也由用户决定。
- 在原生 `/model` 中搜索 `string-ai`，高亮目标模型后按 **Ctrl+S** 保存默认；**Enter** 仅切换当前会话，**Esc** 取消。默认值与下次启动的恢复均由 Pi 原生机制管理，项目设置及旧会话恢复可能影响最终选择。
- 独立审查发现 Pi 1.4.0 的异步切模和默认写队列没有条件式提交接口。此前实现的自动切换、插件写默认和主动恢复已撤下，避免覆盖用户同时进行的修改；不宣称原生机制具备跨进程原子冲突保护。
- 宿主快照或空闲状态未就绪时，只读等待最多约 15 秒；未发出提示不消耗机会，后续有效目录刷新可再次触发。流程不发送推理请求、不查询余额。
- **Pi 1.4.0 的首次 `no default model` 红字仍可能先出现。** 宿主在联网刷新前产生它，插件没有受支持的登录完成钩子可拦截；本轮不修改宿主、不注册假模型。该提示不等于 Key 无效；Key 保存也不证明服务端鉴权或目录成功，真正的失败仍需检查。

自动提示不运行于 RPC/print 模式；忙碌或未自动提示时使用 `/string-ai-model`。目录已返回但宿主快照尚未就绪时稍后再试；确需重新获取目录时使用 `/string-ai-refresh`。命令行继续使用 `--provider string-ai --model <精确ID>`。

## 模型能力与费用

可选模型来自**当前 Key 的服务目录**，不是 Pi 内置模型全集。模型 ID 必须精确匹配，不按前缀、`owned_by` 或显示名猜测能力。

1. 显式配置的 String AI 模型档案优先。
2. 当前分支在默认官方端点、未显式提供 `models` 或旧模板开关时，精确匹配 Pi 内置 OpenAI、Anthropic（Claude）、xAI（Grok）的**兼容参考模板**。`deepseek-v4-pro`、`deepseek-v4-flash`、`deepseek-v4.1-flash` 使用 String 实测的 Responses 档案，不套用 Pi 的 Chat Completions 模板。跨来源同 ID 有歧义时不自动注册。名称有“Pi参考”标记，状态有参考模型数量；这不是支持任意系列或任意别名的保证。
3. 未匹配模型保持不可选；不会给未知模型虚构上下文、输出上限或免费价格。

**参考模板不是 String 实测能力；Pi 显示的费用是上游参考估算，不是当前 Key 分组的结算账单。** 实际费用、限额、路由与可用能力以官网和该 Key 的真实调用为准。参考模板保留原生推理档位和费用阶梯，但不复制上游请求头、地址、采样参数或专有兼容开关。

登录并确认模型可用后，如需 `xhigh`，可使用 Pi 原生参数：

```powershell
pi --provider string-ai --model gpt-6-astra --thinking xhigh
```

不强制所有用户使用最高推理档位；具体档位仍受模型模板和服务支持限制。`review_model`、`goals`、客户端网络权限、WSL 确认等不是 Provider 配置，不从 Codex 配置自动迁移。

## 旧配置和自定义端点

配置位于当前 Pi agent 目录的 `string-ai.json`，不包含 Key。修改后 `/reload`。旧文件中的 **`models: []` 是明确限制，不会自动被覆盖**；若只是旧教程模板，删除这个字段，或显式开启参考模板：

```json
{
  "version": 1,
  "useBuiltinModels": true
}
```

不要用此例覆盖自己的其他设置。新开关 `useBuiltinModels` 启用上述模型系列和三个 DeepSeek Responses 档案；旧 `useBuiltinOpenAIModels` 仍保留 OpenAI-only 语义，不静默扩大已有明确配置。显式 `useBuiltinModels: false` 且未单独启用旧开关时关闭参考模板。保留 `models` 而不启用参考模板时，只使用显式档案。

已确认的备用地址是 `https://ai.qpcmqam.cn/v1`，仅手动切换，不自动跨域重发。使用时在 `string-ai.json` 同时设置 `baseUrl` 为该地址和 `useBuiltinModels: true`；不填写 Key，修改后 `/reload`、`/string-ai-refresh`。默认主地址保持不变。

若停在 `/model` 面板，先按 `Esc` 回主输入框再输入命令；面板内输入会作为模型搜索文字。

其他自定义端点示例：

```json
{
  "version": 1,
  "baseUrl": "https://api.example.invalid/v1",
  "useBuiltinModels": true,
  "timeoutMs": 10000
}
```

`example.invalid` 是不可用示例，必须换成你明确选择的端点；它不是 String AI 地址。自定义端点默认不启用参考模板，需显式选择。远程端点必须 HTTPS；测试回环 HTTP 另需 `allowInsecureLocalhost: true`。插件不验证自定义服务的实际能力或信任度。

完整显式档案 `models` 支持：`id`、`name`、`contextWindow`、`maxTokens`、`reasoning`、`input`、`cost`（四项每百万 token 费用）、`evidence`，以及可选 `compat` 和 `api`（`openai-responses` / `anthropic-messages` / `openai-completions`）。旧档案未填 `api` 时仍按 Responses 处理；需要别名或协议覆盖时，在插件自己的完整档案中明确声明，不修改同名 `models.json`。资料须有来源，未知费用不能填零冒充免费。显式档案中的原始 ID 不重命名、不纠正，重复 ID 拒绝。

显式档案的可选 `compat` 仅接受以下严格白名单，不整包开放原生适配器选项：

| `api` | 可声明字段 | 唯一允许值 |
| --- | --- | --- |
| `anthropic-messages` | `forceAdaptiveThinking` | `true` |
| `anthropic-messages` | `supportsTemperature` | `false` |
| `openai-responses`（含未填 `api` 的旧档案） | `supportsLongCacheRetention` | `false` |

例如，需要 adaptive thinking 且禁止温度的 Messages 别名，可在完整档案中显式声明 `"api": "anthropic-messages", "compat": { "forceAdaptiveThinking": true, "supportsTemperature": false }`；需要推理时仍须声明 `reasoning: true` 并由调用方启用推理。别名不按 `claude-` / `grok-` 前缀猜测能力，也不自动继承同品牌参考模板。省略 `compat` 或其中某字段保留原有缺省语义，不自动补限制。Chat Completions 不接受 `compat`；跨协议字段、相反布尔值、未知字段及非对象均拒绝。显式档案仍不开放 `thinkingLevelMap`、`fallback`、认证 headers 或任意 compat；能力声明须由用户据实际服务资料确认。


## 故障提示

- **401**：Key 无效、过期或撤销；重新登录，不输出 Key。
- **403**：检查分组、协议、模型或第三方客户端权限；不伪装 Codex 绕过。
- **429**：检查限流、并发和额度，不跨 Key 或协议重试。
- **无可用模型**：`/string-ai-status` 的当前数量才是诊断依据。可用为 0、未知大于 0 且无目录错误，表示目录已返回但模板/档案未匹配；检查新 `useBuiltinModels` 或补充有来源且包含 `api` 的档案。空目录与 401/403 是不同原因。
- **选模后仍看见 `Warning: No models available`**：Pi 1.4.0 启动时目录尚未刷新即可追加该历史提示，选择成功不会删除它；当前已有可用模型时状态命令会澄清。此修复不修改宿主或伪造模型消红字，亦不把真实目录失败掩盖为历史提示。`no default model` 是另一条宿主提示。
- **服务/网络/超时**：诊断不回显原始服务错误体；同身份旧目录可标为过期，但不算新刷新成功。
- **离线模式**：`PI_OFFLINE` 只要存在（包括空字符串、`0`）便阻止手动刷新。恢复联网需移除变量。
- **Windows 找不到 Bash**：这是 Pi 工具环境问题；在当前 PowerShell 将实际 Git `bin` 目录加到 PATH。本机示例 `$env:Path = 'D:\Git\bin;' + $env:Path`，不要在其他机器照抄路径。

## 安全和兼容边界

- 支持 Responses、Anthropic Messages、Chat Completions 的原生 HTTP/SSE 适配器；宿主默认 `auto` 选择 SSE，显式 WebSocket 拒绝。每个模型按档案选定单一协议，不因失败跨协议、模型或 Key 重发。
- 经插件自身的请求路径固定初始模型 ID、协议、provider、端点和类型；原 `onPayload` 恰好调用一次并 await，回调完成后及实际发送前拒绝身份变动。最终 `model`、`stream:true` 按初始快照校验；Responses 额外要求 `store:false`，Messages 不混入该字段。Messages 拒绝调用方传入的外部 `options.client`，防止替换受控 fetch。`store:false` **不等于服务无日志或 Pi 不保存会话**。
- 参考模板仅白名单保留必要请求语义：Claude adaptive thinking/禁温度标记、Grok 禁长缓存标记及加密推理字段。三个 DeepSeek ID 固定走 `/v1/responses`，不继承 Pi Chat Completions 的 `thinkingFormat` 或 `max_tokens`。价卡返回 `account_dependent` 时没有可展示单价；档案中的 `cost: 0` 只为满足模型类型，不是免费或结算价。
- Provider 禁用内部重试，但 Pi agent 层、其他扩展和手工重试是另一层；限额测试可在自己的设置中禁用 agent 重试，不能声称全局零重复计费。
- 模型目录只在内存中保存，不从磁盘恢复；换 Key/端点隔离目录，401/403 清除可用性。重启离线没有模型可选。
- **原版 Pi 1.4.0 的 SEC-01 限制仍存在**：同名 `models.json` 覆盖可能导致宿主全局 adapter 绕过插件检查。不要为 `string-ai` 再叠加模型、端点或协议覆盖；高级配置使用插件自身配置。插件不是其他扩展或用户代码的安全沙箱，服务端仍须校验 Key/分组/模型/额度。
- 本地宿主补丁是研究设施，不要求普通用户安装，也不宣称上游问题已解决。历史184项通过属于补丁运行时，不代表官方 Pi 全量安全测试全绿。
- `/logout` 不撤销服务端 Key；环境变量 `STRING_AI_API_KEY` 仍可能认证。卸载不清除其他 Provider 的凭据，也不代为撤销 Key。

卸载此固定版本（以 `pi list` 显示的来源为准）：

```sh
pi remove npm:pi-provider-string-ai@0.1.0-beta.3
```

固定版本不会自动升级；升级或回退时显式安装目标版本。跟随 `@beta` 渠道时，使用 `pi update npm:pi-provider-string-ai@beta`，然后 `/reload` 或重启。Pi 1.4.0 的裸 `pi update` 更新宿主，不是只更新插件。

## 开发验证和模拟演示

本机开发、版本迭代和 npm 发布准备统一在 `E:/Code/pi-provider-string-ai` 进行；原 `pi-provider-string-ai-merge` 工作区已归档，不再作为日常入口。收归保留了未提交修改，并未发布新版本；当前源码不等于已公开的 beta.3 冻结包。分支、验证、发布及回退约定见源码文档 `docs/开发与发布管理.md`。

项目开发依赖锁定 Pi 1.4.0。真实服务、官方宿主、打包安装、npm 分发分别验收，不互相替代。设置专用 `TMPDIR` 后：

```sh
npm run check
npm run lint
npm test
npm run test:integration
npm run verify:package
```

原版宿主全量测试保留 SEC-01 已知失败，不能跳过后称全绿；查看本轮记录中的基线差异。打包验证检查实际 npm pack 产物，包含 env/login × 显式/参考模板闭环，均用回环模拟，无真实 Key。

仅看固定模拟演示：`npm run demo` → `/demo-run` → `/exit`。这是真实文件工具搭配固定模拟模型，不是上述真实使用入口。`npm run test:local` 使用隔离补丁宿主，仅作研究回归。

源码工作区说明（不随 npm 包分发）：

以下是本地源码路径，不是 npm 包内链接；上面的接入步骤在包内 README 中已完整提供。

- `docs/官方Pi使用指南.md`
- `docs/开发与发布管理.md`
- `docs/CLI账户状态与后端接入方案.md`
- `docs/用户接入改进记录.md`
- `docs/真实联调与发布待确认清单.md`
- `docs/本地体验指南.md`
- `docs/独立安全审查记录.md`

## 发布

本包的发布配置固定为公共 npm Registry、`public` 可见性和 `beta` 标签。许可证暂保留 `UNLICENSED`，不宣称采用开源许可证。公开 tarball 包含 Provider 源码；GitHub 仓库私有不改变 npm 产物的公开性。

`0.1.0-beta.3` 只用于受控测试，不作为真实服务和全部宿主边界已验收的声明。正式稳定版需完成真实模型、权限、费用、升级/回退验收及已知风险处理。开发脚本、测试和研究材料不包含在 npm tarball 中。
