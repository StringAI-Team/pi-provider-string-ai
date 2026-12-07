# String AI Pi Provider 插件指南

`pi-provider-string-ai` 是面向官方 Pi CLI（`@earendil-works/pi-coding-agent`）与兼容桌面宿主的 String AI 多协议模型提供商扩展。插件接入当前 API Key 授权的网关模型目录，对已知型号按精确能力档案分发至 OpenAI Responses、Anthropic Messages 或 OpenAI Chat Completions 适配器，并在默认官方端点下自动发现当前 Key 可用的其余对话模型；同时提供启动与空闲自动同步、账户积分查询、精简动态价卡、模型匹配诊断及 Windows 本地命名 Key 管理。

## 1. 环境要求

- **Node.js**：`>= 22.19.0`
- **宿主版本**：官方 Pi `1.4.x` / `1.5.x`（`@earendil-works/pi-ai` 与 `@earendil-works/pi-coding-agent`）
- **凭证要求**：在 `https://www.string.ink/` 创建的普通 API Key（请勿使用网页端会话 Cookie 或内部临时票据）

## 2. 安装、更新与卸载

### 通过 npm 安装（推荐）

正式版 `0.1.0` 已发布到 npm，基于 `0.1.0-beta.13` 定版。`latest` 已指向 `0.1.0`，`beta` 保留为 `0.1.0-beta.13`；推荐安装默认正式版渠道，或固定到 `0.1.0`。

```sh
# 安装指定版本（固定版本不会自动升级）
pi install npm:pi-provider-string-ai@0.1.0

# 或跟踪默认正式版渠道
pi install npm:pi-provider-string-ai

# 查看已安装扩展
pi list
```

安装完成后启动 `pi`；若当前已有打开的 Pi 会话窗口，执行 `/reload` 或重启进程使其生效。

### 本地源码安装（开发调试）

```sh
git clone https://github.com/StringAI-Team/pi-provider-string-ai.git
cd pi-provider-string-ai
npm install
pi install .
```

> **注意**：不要同时安装本地目录来源与 npm 来源的同名插件。切换安装来源前，先通过 `pi list` 确认路径并执行 `pi remove <原插件来源>`。

### 更新与卸载

```sh
# 更新默认正式版渠道
pi update npm:pi-provider-string-ai

# 卸载固定版本来源（与上面的固定版本安装命令对应）
pi remove npm:pi-provider-string-ai@0.1.0
```

若安装时使用的是不带版本号的默认来源，卸载命令为 `pi remove npm:pi-provider-string-ai`。先通过 `pi list` 确认实际登记的来源。

从 beta 渠道或固定的 `0.1.0-beta.13` 升级时，先运行 `pi list` 确认已登记的安装来源，再执行 `pi remove <原插件来源>` 和 `pi install npm:pi-provider-string-ai`，最后 `/reload` 或重启 Pi。不要同时保留多个同名插件来源。`beta` 渠道不会因发布正式版而自动改为跟踪 `latest`；本次升级无需修改 `string-ai.json` 或重新创建 API Key。

卸载插件或执行 `/logout` 仅清理本机插件注册或本地保存的凭据，不会在服务端吊销 API Key。如需停用 Key，请前往 String AI 控制台撤销。

## 3. 快速开始：登录与选模

### 方式一：交互式登录（推荐）

启动 `pi` 后在主输入框依次执行：

```text
/login string-ai
/model
```

1. 在 `/login string-ai` 提示中输入普通 API Key。默认网关地址为 `https://www.string.ink/v1`，全新安装无需手工创建配置文件。
2. 登录完成后（以及后续每次启动会话时），插件会自动拉取当前 Key 授权的 `/v1/models` 目录，并在会话空闲期间每 5 分钟后台自动同步目录变更（不会自动改动你当前已选定的模型）。
3. 输入 `/model` 打开模型选择器，在 `string-ai` 分组下高亮目标模型：
   - 按 `Ctrl+S`：保存为全局默认模型
   - 按 `Enter`：仅切换当前会话模型
   - 按 `Esc`：取消选择

### 方式二：环境变量认证

在不便于交互登录的场景下，可通过环境变量传入 API Key：

```sh
# Linux / macOS
export STRING_AI_API_KEY="sk-..."

# Windows PowerShell
$env:STRING_AI_API_KEY = "sk-..."
```

注意：若设置了 `STRING_AI_API_KEY`，在交互界面执行 `/logout` 后该环境变量仍会作为回退凭据生效；如需彻底移除，请在外部终端清除该环境变量并重启 `pi`。

### 方式三：命令行直接指定模型启动

当已完成登录且确认当前 Key 拥有对应模型权限后，可在启动命令中直接指定模型与思考档位：

```sh
pi --provider string-ai --model gpt-6.2-astra --thinking high
```

### Windows 命名 Key 管理（多分组切换）

在 Windows 环境下且使用 HTTPS 端点时，普通 `pi` 的 `/login string-ai` 自动接入本地命名 Key 库：

- **新增命名 Key 并启用**：验证当前 Key 的 `/v1/models` 授权目录通过后，将元数据保存在 Pi agent 目录下的 `string-pi/`，并使用 Windows DPAPI（`CurrentUser` 作用域）加密存储密钥。
- **快速切换已保存 Key**：再次运行 `/login string-ai` 时可直接按本地别名（如“工作组”“测试组”）切换，每次启用都会重新校验该 Key 的服务端模型目录，不会合并多把 Key 的模型权限。
- **更名与移除**：支持修改本地显示别名（不影响官网后台名称）或从本地索引中移除记录。
- **普通登录**：仍可选择不写入命名库的单次/普通登录方式。非 Windows 平台保持原版登录流程，不降级创建明文多 Key 库。

> **安全说明**：命名库自身使用 DPAPI 存储秘密，但普通 Pi 宿主激活当前登录态时，仍会按 Pi 原生机制写入 `auth.json`。此外，同一 Pi 运行时内的多个会话共享当前激活的 Provider 身份；涉及不同组织或权限边界时，请使用独立的进程会话。

## 4. 插件斜杠命令参考

插件注册了 6 个斜杠命令，均只通过宿主公开接口读取状态或触发刷新，不会暗中修改默认配置文件或自动重发推理请求：

| 命令 | 是否联网 | 功能说明 |
| --- | --- | --- |
| `/string-ai-help` | 否 | 显示接入步骤、选模快捷键及凭据安全提示。 |
| `/string-ai-model` | 否 | 查看当前已就绪的可用模型数量及原生 `/model` 操作指引。 |
| `/string-ai-status` | 否 | 查看端点状态、认证解析状态、网关目录总数、已匹配数、未开放数、五类档案来源计数（含 `key-catalog`）及最近一次目录错误。 |
| `/string-ai-models [精确ID]` | 否 | 查看目录中各模型的档案来源或未进入可选列表的具体原因；模型超过 20 个时可传入精确 ID 查询单项详情。 |
| `/string-ai-refresh` | 是 | 委托宿主执行全量模型目录刷新，并同步更新账户余额与条件价卡（不发送模型推理请求）。 |
| `/string-ai-balance` | 是 | 独立查询并通知当前账户积分余额、Key 有效倍率及估算价卡状态（即使模型目录因权限受限失败也可单独查询钱包）。 |

## 5. 模型能力档案、自动发现与多协议路由

所有可选模型均以当前 API Key 的 `/v1/models` 实际授权目录为准，并按以下四级优先级构建运行档案：

### 档案匹配优先级

1. **用户显式档案（`explicit`）**：在 `string-ai.json` 的 `models` 数组中显式声明的模型配置，优先级最高。
2. **插件内置精确档案（`string-profile` / `plugin-reference`）**：随插件代码发布的版本化精确能力档案（当前注册表版本 `2026-11-18.2`）。
3. **Pi 宿主参考模板（`pi-reference`）**：当启用 `useBuiltinModels` 时，精确匹配宿主 SDK 内置且无歧义的 OpenAI、Anthropic、xAI 模型模板。
4. **Key 目录自动发现（`key-catalog`）**：当 `autoDiscoverModels` 为 `true`（默认官方端点且未关闭内置参考、未设置静态 `models` 时默认开启）时，自动接入当前 Key 目录中的其余对话模型：
   - 若目录条目显式声明了受支持的协议类型（`openai-responses`、`anthropic-messages` 或 `openai-completions`），经校验后按声明协议接入；未声明协议的目录新型号默认通过 String `/v1/chat/completions` 兼容端点接入，不做跨协议自动重试或模型 ID 改写。
   - 目录未提供完整能力元数据时，采用客户端保守运行默认值：`32,768` 上下文窗口、`4,096` 最大输出、仅文本输入（`["text"]`）、不附加额外推理档位参数，未知估算成本记为 `0`（仅作占位，不代表免费计费）。
   - 自动排除显式声明的非对话类型及已知非对话模型系列（如 embedding、rerank、whisper、tts、moderation、image/video、分类器 `jev-latest` 等）。

### 插件内置精确适配模型清单

除宿主 SDK 已内置的精确匹配模型外，插件内置了以下 18 个精确型号档案（仍须当前 Key 分组实际授权）：

| 模型系列 | 精确模型 ID | 路由协议（`api`） | 档案类别与说明 |
| --- | --- | --- | --- |
| DeepSeek | `deepseek-v4-pro`, `deepseek-v4-flash`, `deepseek-v4.1-flash` | `openai-responses` | `string-profile`；走 `/v1/responses`，单价随账户条件变化。 |
| Anthropic | `claude-fable-5-2` | `anthropic-messages` | `plugin-reference`；启用自适应思考（`forceAdaptiveThinking`）。 |
| OpenAI | `gpt-6.1-terra`, `gpt-6.2-astra`, `gpt-6.2-sol` | `openai-responses` | `plugin-reference`；支持多档推理强度（`gpt-6.2-astra` / `gpt-6.2-sol` 最高支持 `xhigh`，`gpt-6.2-sol` 另含 `minimal`）与图像输入限制。 |
| GLM | `glm-5.2`, `glm-5.3`, `glm-5.3-flash` | `openai-completions` | `plugin-reference`；启用 Z.ai 思考格式与工具流式兼容。 |
| Kimi | `kimi-k3`, `kimi-k3.1-pro` | `openai-completions` | `plugin-reference`；工具多轮续写保留助手推理内容。 |
| Gemini | `gemini-3.6-flash`, `gemini-3.7-flash`, `gemini-3.8-flash`, `gemini-4-argon`, `gemini-4-carbon`, `gemini-4-hydrogen` | `openai-completions` | `plugin-reference`；经网关 `/v1/chat/completions` 桥接，仅开放网关可忠实映射的思考档位。 |

### 诊断状态说明

通过 `/string-ai-models [精确ID]` 检查目录模型的匹配来源或被过滤原因时，常见状态含义如下：

- `key-catalog`：通过 Key 目录自动发现接入（例如目录中尚未建立独立精确档案的新对话型号或后缀变体）。
- `unsupported_type`：非对话生成类模型（例如分类器 `jev-latest` 或语音/向量/图像模型），不作为聊天模型开放。
- `unverified_capabilities`：当关闭 `autoDiscoverModels`（严格精确模式）时，目录中存在该 ID（如 `grok-4.7-fast`、`glm-5.3-flashx`），但缺少经完整核验的精确能力档案，因此在严格模式下不予开放。
- `reference_disabled`：当前配置关闭了内置参考模板开关且未开启自动发现。
- `missing_profile`：在严格精确模式下未匹配到任何内置档案或宿主模板，如需使用可开启 `autoDiscoverModels: true` 或在 `string-ai.json` 中补充完整显式档案。

维护与更新内置模型注册表的工程规范见 [model-registry-maintenance.md](model-registry-maintenance.md)。

## 6. 账户余额与精简动态价卡

在交互式 TUI 会话中，插件会在底部状态栏及模型选择器中提供账户与费率信息：

- **状态栏积分余额**：会话启动、每轮对话结束及后台定时（60 秒）自动更新当前账户积分余额与 Key 有效倍率。若网络瞬断刷新失败，同身份旧值会保留并标记为过期，不会伪造为零余额。
- **精简模型选择器显示与价卡**：`/model` 列表中的模型名称不再附带冗余参考来源后缀；估算价卡精简展示**输入/输出单价（积分 / 百万 token，去除多余浮点尾数）、当前 Key 倍率与模型倍率**，避免在窄终端中截断溢出。部分按账户动态计费的模型会提示随账户变化。
- **价卡刷新机制**：Pi 原生 `/model` 面板仅在打开瞬间读取快照。当后台检测到价卡数值变更时，状态栏与通知会提示重新打开 `/model` 查看最新价格。

## 7. 配置文件参考（`string-ai.json`）

默认情况下无需创建配置文件。需要自定义网关地址、切换自动发现模式、调整超时或补充显式模型档案时，可在 Pi 的 agent 配置目录下创建 `string-ai.json`。

> **重要**：配置文件严格校验未知字段，且**绝不能写入 API Key**。修改配置后请执行 `/reload` 或重启宿主。

### 顶层配置字段

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `version` | `1` | 必填 | 配置协议版本号，固定为整数 `1`。 |
| `baseUrl` | `string` | `"https://www.string.ink/v1"` | 网关基础地址。远程地址必须使用 `https://`，不允许包含查询串、锚点或越界路径。 |
| `useBuiltinModels` | `boolean` | 默认端点且未设 `models` 时为 `true`，否则为 `false` | 是否启用内置精确模型档案与宿主多协议参考模板（OpenAI / Anthropic / xAI / DeepSeek / GLM / Kimi / Gemini）。 |
| `useBuiltinOpenAIModels` | `boolean` | 同上（兼容旧开关） | 历史兼容开关，仅启用 OpenAI Responses 参考模板（及既有 DeepSeek 档案）。新配置建议统一使用 `useBuiltinModels`。 |
| `autoDiscoverModels` | `boolean` | 默认官方端点、启用 `useBuiltinModels` 且未设 `models` 时为 `true`，否则为 `false` | 是否自动将当前 Key `/v1/models` 目录中其余对话模型通过兼容档案接入 `/model`。 |
| `models` | `ModelProfile[]` | `[]` | 用户显式定义的模型能力档案列表（最多 1000 项，ID 不可重复）。注意：显式设置 `models` 时，`useBuiltinModels` 与 `autoDiscoverModels` 默认均变为 `false`，需保留时请显式声明为 `true`。 |
| `timeoutMs` | `number` | `10000` | 目录发现与账户查询超时时间（毫秒），取值范围 `1` 至 `60000` 的整数。 |
| `allowInsecureLocalhost` | `boolean` | `false` | 仅在本地联调回环地址（`127.0.0.1`、`localhost`、`::1`）时允许 `http://`。 |

### 常见配置示例

#### 示例 1：切换到备用网关地址并启用内置模型与自动发现

切换非默认域名时，`useBuiltinModels` 与 `autoDiscoverModels` 均不会自动开启，可按需显式声明：

```json
{
  "version": 1,
  "baseUrl": "https://example-gateway.your-domain.com/v1",
  "useBuiltinModels": true,
  "autoDiscoverModels": true
}
```

保存后依次执行 `/reload`、`/string-ai-refresh` 与 `/string-ai-status`。插件不会在主备地址之间自动故障转移或跨域重发 Key。

#### 示例 2：关闭自动发现，仅允许经过精确档案核验的模型（严格模式）

```json
{
  "version": 1,
  "useBuiltinModels": true,
  "autoDiscoverModels": false
}
```

#### 示例 3：在保留内置模型的同时补充自定义精确模型档案

```json
{
  "version": 1,
  "useBuiltinModels": true,
  "autoDiscoverModels": true,
  "timeoutMs": 15000,
  "models": [
    {
      "id": "custom-model-exact-id",
      "name": "Custom Model Display Name",
      "api": "openai-responses",
      "contextWindow": 128000,
      "maxTokens": 32768,
      "reasoning": true,
      "thinkingLevelMap": {
        "off": "none",
        "low": "low",
        "medium": "medium",
        "high": "high"
      },
      "input": ["text", "image"],
      "inputLimits": {
        "maxRequestBytes": 20971520,
        "images": {
          "maxPerRequest": 20,
          "resize": {
            "maxWidth": 2000,
            "maxHeight": 2000,
            "maxBytes": 4718592,
            "jpegQuality": 80
          }
        }
      },
      "cost": {
        "input": 1.0,
        "output": 4.0,
        "cacheRead": 0.1,
        "cacheWrite": 0
      },
      "evidence": "Verified against gateway documentation on 2026-12-01"
    }
  ]
}
```

显式档案还支持与协议匹配的 `compat` 字段：
- `openai-responses`：`supportsLongCacheRetention`（`false`）
- `anthropic-messages`：`forceAdaptiveThinking`（`true`）、`supportsTemperature`（`false`）
- `openai-completions`：`supportsStore`（`false`）、`supportsDeveloperRole`（`false`）、`supportsReasoningEffort`（`boolean`）、`maxTokensField`（`"max_tokens"` | `"max_completion_tokens"`）、`supportsStrictMode`（`boolean`）、`thinkingFormat`（`"openai"` | `"zai"`）、`requiresReasoningContentOnAssistantMessages`（`true`）、`zaiToolStream`（`true`）

## 8. 环境变量与离线控制

| 环境变量 | 作用说明 |
| --- | --- |
| `STRING_AI_API_KEY` | 提供环境变量方式的 API Key 回退认证。 |
| `PI_OFFLINE` | 与官方 Pi 联网判定保持一致：**只要该环境变量存在**（包括空字符串或 `"0"`），即视为离线模式，禁止启动目录确认、5 分钟空闲刷新、手动目录刷新和账户查询。恢复联网须删除该变量并重启进程。 |

## 9. 宿主集成与安全边界说明

- **请求终检与隐私字段**：经插件自身发送的模型请求会同步校验目标模型授权与传输模式（默认固定 SSE，拒绝显式 WebSocket），并在支持的协议上附加 `store: false`。请注意这不等同于网关无审计日志或本地客户端不保存对话历史。
- **错误脱敏**：所有网络、HTTP 与目录解析异常均映射为固定本地诊断文案，不向终端回显远端原始响应体、堆栈或 API Key。
- **避免 `models.json` 同名覆盖**：在未打补丁的原版 Pi `1.4.0` 中，请勿在宿主 `models.json` 中为 `string-ai` 手工叠加同名自定义模型来绕过协议或目录限制，以免触发宿主组合分发器绕过插件校验路径。
- **Percho 桌面端配套补丁**：插件内置了多会话共享 Provider 复用与 `percho:provider-activation:v1` 激活契约，但桌面客户端的“零会话冷启动目录激活”和“设置页换 Key 自动确认”需要桌面宿主侧同步集成源码仓库中的配套补丁（见 [percho-provider-startup](../host-patch/percho-provider-startup/README.md) 与 [percho-key-confirmation](../host-patch/percho-key-confirmation/README.md)）。单独升级 npm 插件包不会修改已安装的旧版桌面客户端二进制。

## 10. 常见问题排查

1. **启动时提示 `no default model` 或历史记录中留有 `Warning: No models available`**
   原版 Pi 对不内置静态默认模型的动态 Provider 会在目录拉取完成前打印一次初始提示。只要随后 `/string-ai-status` 显示“可用模型 > 0”，即可正常进入 `/model` 选择并按 `Ctrl+S` 保存默认，无需重复登录。
2. **登录后 `/model` 中没有任何 `string-ai` 模型**
   先按 `Esc` 退出模型搜索框，在主输入框依次运行 `/string-ai-status` 与 `/string-ai-models`：
   - 若“目录模型 > 0、可用模型 = 0”：检查 `string-ai.json` 是否误配了 `"models": []` 或自定义 `baseUrl` 漏掉了 `"useBuiltinModels": true` / `"autoDiscoverModels": true`。
   - 若“目录模型 = 0”且无报错：当前 API Key 绑定的服务端分组没有分配可见模型。
3. **自动发现的模型没有思考档位或无法传入图片**
   `key-catalog` 自动发现模型在网关目录未提供完整能力声明时采用仅文本、无额外推理控制的保守默认配置。若确认该模型支持图像或多档思考，可在 `string-ai.json` 的 `models` 中为其添加显式档案（并保留 `"useBuiltinModels": true`）。
4. **报错 `401 认证失败`**
   Key 无效、已过期或已在后台撤销。请执行 `/login string-ai` 更新有效凭据；账户接口返回 401 时也会同步撤销本地已缓存的目录授权。
5. **报错 `403 权限不足`**
   当前 Key 所属分组未开启目标模型、对应协议（Responses / Messages / Chat Completions）或第三方客户端访问权限。请在控制台调整分组权限后执行 `/string-ai-refresh`。
6. **报错 `429 请求限流`**
   触发并发数、频率或配额上限，请降低调用频率并检查账户额度。
7. **配置修改并 `/reload` 后提示“共享 Provider 配置、身份模式或实现冲突”**
   多会话宿主中其他活动会话仍持有旧配置的共享 Provider 实例，插件拒绝直接覆盖以免污染在途会话。请完全重启宿主进程使新配置生效。

## 11. 延伸阅读

- [架构设计与模块边界](architecture.md)
- [宿主集成与补丁维护指南](host-integration.md)
- [模型注册表维护规范](model-registry-maintenance.md)
- [安全策略与威胁边界](../SECURITY.md)
- [开发与贡献指南](../CONTRIBUTING.md)
