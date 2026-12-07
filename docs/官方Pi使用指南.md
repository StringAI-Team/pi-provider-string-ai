# 官方 Pi 使用 String AI 插件

## 目标与当前边界

`0.1.0-beta.3` 包含 Claude/Grok 多协议发现修复与 CLI 余额/价卡功能，`0.1.0-beta.2` 不含这些改动。本次仅发布 npm 插件，不部署后端。配套后端接口尚待合并和部署；余额与价卡需服务端支持，旧服务器显示不可用而不阻断原有登录和模型调用。不要将插件发布理解为后端已上线。

这是普通 Pi Provider 插件，不是 String AI 定制 Agent。使用官方 Pi，不需要 `.runtime` 宿主副本，也不使用 `npm run demo` 连接真实服务。

`0.1.0-beta.2` 提供首次 Key 接入的只读选模引导。独立审查发现自动操作存在并发覆盖风险后已撤下，修正版本完成相关回归；历史发布验收与本次发布修复分别记录。未修改官方 Pi 的普通加载、模拟工具闭环与实际打包产物已验证；已知宿主边界失败仍保留。可按下列步骤进行限额真实试用，但尚未使用真实 Key 验证 String 模型调用。完整结果见[用户接入改进记录](用户接入改进记录.md)。

## 1. 官网创建普通 API Key

在 `https://www.string.ink/` 登录自己的账号，创建普通 API Key，选择允许 **目标模型协议（Responses、Messages 或 Chat Completions）、第三方客户端和目标模型** 的分组。推荐先设置较小额度和有效期。不要使用 WebChat 内部 Key、浏览器登录 Cookie 或其他产品票据。

分组绑定在 Key 的服务端记录中；插件不让用户再选一遍分组，不发送自定义 `group` / `group_id`。换 Key 后重新登录；服务端调整同一 Key 的分组后执行 `/string-ai-refresh`。不要假定任意分组都允许 Pi，也不伪装成 Codex 绕过限制。

Key 不要发给助手、贴聊天、提交 Git、放入命令行参数或截图。Pi 1.4.0 的原生 secret 提示并非真正遮罩输入，登录时避免录屏和共享终端。原生认证存储也不是加密保险库，需要保护本机用户目录权限。

## 2. 在已安装的官方 Pi 中安装插件

在 PowerShell 执行：

```powershell
pi --version
pi install npm:pi-provider-string-ai@0.1.0-beta.3
pi list
```

本轮验证版本为官方 Pi 1.4.0。跟随测试渠道可使用 `pi install npm:pi-provider-string-ai@beta`；固定版本不会自动升级。开发者仍可使用 `pi install <本地源码目录>` 直接加载源码，但不要与 npm 来源重复安装。[2]

打开一个专用测试项目目录再运行 `pi`，不要直接让初次试用模型操作重要项目。已有 Pi 窗口请重启或使用 `/reload`。不要照抄历史演示用的 `PI_OFFLINE`、`PI_CODING_AGENT_DIR` 或模拟 Key；使用自己配置的正常 Pi 环境。

## 3. 登录并选择模型

在 Pi 内输入：

```text
/login string-ai
```

只在本机的登录提示中输入 Key。官方 Pi TUI 登录成功后会自动刷新该 Provider 的目录；完成后输入：

```text
/model
```

选择 `string-ai` 下当前 Key 实际返回的模型，例如 `gpt-6-astra` **仅在列表中出现时选择**。登录成功不等于 Key 有余额或已通过真实推理。

默认端点是 `https://www.string.ink/v1`，全新安装无需创建 `string-ai.json`。插件使用当前 Key 的 `/v1/models` 目录，与 Pi 内置 OpenAI、Anthropic/Claude、xAI/Grok **完整 ID 精确匹配且无歧义**的参考模板。`deepseek-v4-pro`、`deepseek-v4-flash`、`deepseek-v4.1-flash` 固定使用 `/v1/responses`；未知模型不凭名字猜测。参考模板在名称和状态中有提示，能力未代表 String 实测，Pi 费用估算不是 String 分组账单。

辅助命令：

```text
/string-ai-help
/string-ai-status
/string-ai-refresh
/string-ai-balance
```

`status/help` 不联网；`refresh` 更新模型目录、余额与价格，不发推理请求。`balance` 可独立查询钱包，模型目录因欠费失败不影响这条查询路径。无需每次登录都手动刷新。

### 余额和模型价格

**未发布的状态提示修复：**本地源码已区分未配置 Key、尚未查询、离线、本地认证解析失败与服务端错误；无 Key 不查询接口。404 只表示接口未找到，应分别核对 `baseUrl`、反代路由和部署版本，不能仅凭 404 判断“后端未支持”。这些修复不在已发布的 `0.1.0-beta.3` 中。首次手动登录前也可能已有环境变量 `STRING_AI_API_KEY` 或 Pi 保存的凭据；不要输出这些凭据进行诊断。

仍然只填一次普通 API Key，不登录第二个账号，不打开桌面应用。交互终端状态栏显示账户钱包余额、Key 有效倍率和更新时间；自动刷新失败保留同身份旧值并标记过期，不显示假零余额。Key 限额/订阅额度不冒充账户钱包。换 Key、端点后不复用旧账户的数据。

原生 `/model` 高亮项下方的名称说明附带 String 条件价卡，包含 Key 有效倍率、模型倍率，以及输入、输出、缓存每百万 tokens 的美元单价。单价已含适用倍率，不要再次相乘；只显示后端明确声明的报价条件，缺失条件显示未知，不承诺最终账单，也不修改 Pi 原生参考费用累计。不能报价时显示固定原因；后端未部署时显示不可用。已有模型选择、Ctrl+S 默认保存和推理协议均保持原样。

Pi 1.4.0 的选模面板打开后不会自动读取迟到的价卡。看到“价卡状态已更新”提示后，按 Esc 关闭并重新打开 `/model`。账户后台刷新不修改宿主模型快照或其他 Provider 的可用性过滤。无分组 Key 即使不能查询倍率或价卡，仍保留后端允许返回的钱包余额。

RPC/print 不启动后台轮询；离线模式不请求余额/价卡。后端接口与插件源码需分别更新，合并 main 不会自动更新当前 npm 安装或生产服务。

无需另建 Pi 专用服务器；服务维护者更新现有 String sub2api 即可。当前安装和版本边界见 [README](../README.md)。详细接入方案仅保留在开发工作区，不作为干净克隆的必需材料；本文不是部署完成通知。

## 0.1.0-beta.2 的选模改进

本版在有效目录与宿主可用快照均就绪后，向空闲且未选模的 TUI 会话提示一次原生操作方法；保留已有正常模型。快照延迟或忙碌时最多只读等待约 15 秒，未提示不消耗机会。随时可用 `/string-ai-model` 查看可用数量与操作说明；不会调用模型推理接口。

插件不自动切模、不读写默认设置，也不主动恢复默认。原生 `/model` 搜索 `string-ai`，高亮模型后 Ctrl+S 保存默认，Enter 仅切换会话，Esc 取消。默认值及启动恢复交由 Pi 原生机制，项目设置或恢复旧会话可能优先。独立审查确认 Pi 1.4.0 没有条件式切模/默认保存接口，因此撤下此前会在异步窗口覆盖用户修改的插件实现；不对宿主多进程冲突保护作额外保证。

Pi 1.4.0 的首次 `no default model` 红字仍可能先出现，不能由独立插件支持的 API 拦截。本轮没有修改宿主、写死收费模型或把目录/鉴权失败包装成成功。`0.1.0-beta.1` 不包含本节改动；请安装 `0.1.0-beta.2` 或之后的适用版本。

## 4. 首次真实任务

先发送一句短文本，确认收到正常回答；再在专用空目录里要求“创建一个问候函数、写测试并运行测试”。检查实际文件和测试输出，不以模型自称完成作为验收。

Windows 的文件工具和 Bash 是 Pi 原生能力，插件不替代其安装。本机 Git Bash 若在 `D:\Git\bin` 且 Pi 找不到，可只在当前 PowerShell 窗口设置：

```powershell
$env:Path = 'D:\Git\bin;' + $env:Path
where.exe bash.exe
pi
```

其他机器使用实际 Git 安装路径。不要因为 shell 未安装误判为 API Key 故障。

## Codex 示例如何对应 Pi

用户提供的 TOML 是 Codex 风格配置，而不是 Pi 插件配置；Pi 不读取那一段 `[model_providers.OpenAI]`。[3]

| 示例字段 | Pi 中的处理 |
|---|---|
| `model_provider = "OpenAI"` | Provider 选择 `string-ai`，不覆盖其他 OpenAI 提供商 |
| `base_url` | 插件默认 `https://www.string.ink/v1`；原始地址不包含聊天界面的 `@url:` 包装 |
| `wire_api = "responses"` | 对应模型使用原生 Responses HTTP/SSE；其他模型按档案 api 使用 Messages 或 Chat Completions，不按失败自动切换 |
| `model` | `/model` 从本 Key 当前可见列表选择 |
| `model_reasoning_effort = "xhigh"` | 由 Pi 的 thinking 设置控制；模板支持且服务允许时可用 `--thinking xhigh` |
| `disable_response_storage = true` | 经插件自身请求路径保持 `store:false`；不等于服务无日志、Pi 不保存会话 |
| `review_model`、`features.goals` | 属于原客户端功能，不伪装成 Provider 功能或自动注入 |
| `network_access`、`windows_wsl_setup_acknowledged` | 原客户端环境/权限设置，不转换为模型参数，也不借此扩大 Pi 工具权限 |
| `requires_openai_auth` | 不让用户再登录 OpenAI/ChatGPT；只使用 String AI 普通 Key |

登录后、确定模型在列表中，命令行也可启动：

```powershell
pi --provider string-ai --model gpt-6-astra --thinking xhigh
```

不要把这条命令当作模型必然存在或服务支持 xhigh 的证明；如果没有该模型，回到 `/model`。

## 老配置与高级配置

旧教程中的 `models: []` 是明确关闭全部档案的配置，不会自动被新默认值覆盖。若该文件只是旧模板而非有意的模型限制，可自行删除 `models` 字段；或在保留其他配置的基础上明确添加：

```json
{
  "version": 1,
  "useBuiltinModels": true
}
```

然后 `/reload` 并刷新。旧 `useBuiltinOpenAIModels` 仍仅开启 OpenAI，不自动扩展；新 `useBuiltinModels` 覆盖上述来源，并包含三个 DeepSeek Responses 档案。别名模型可以提供完整能力档案并设置 `api`（`openai-responses`、`anthropic-messages` 或 `openai-completions`），未声明时保持旧 Responses 行为。不要覆盖自己已有的完整配置；插件不会代删文件。显式档案优先于参考模板；保留显式 `models` 且不启用参考模板时，仍按显式列表工作。

使用自定义端点时，参考模板默认关闭，需要主动开启或提供完整有来源的档案。不要把其他服务的 Key 误用于默认 String AI 端点。

### 已确认的备用地址（手动切换）

默认使用 `https://www.string.ink/v1`；用户确认备用地址为 `https://ai.qpcmqam.cn/v1`。插件不会自动故障转移或把同一请求/Key跨域重发。确需切换时，在当前 agent 目录的 `string-ai.json` 保留原有配置并设置：

```json
{
  "version": 1,
  "baseUrl": "https://ai.qpcmqam.cn/v1",
  "useBuiltinModels": true
}
```

`useBuiltinModels: true` 不能省略：备用域名目前按显式自定义端点处理，否则不会默认启用参考模型。配置不包含 Key；修改后重启 Pi 或 `/reload`，执行 `/string-ai-refresh` 和 `/string-ai-status`，再进入 `/model`。端点切换本身不证明该 Key 在备用站点有效；不会自动修改用户认证或配置。恢复主地址时将 `baseUrl` 改回 `https://www.string.ink/v1`。

### 登录后模型列表为空

模型选择面板中的输入框用于搜索，不能执行 `/login` 等命令。先按 `Esc` 退出面板，在主输入框运行 `/string-ai-refresh`，再运行 `/string-ai-status`。`Saved API key` 仅说明凭据已保存；原版 Pi 对无内置默认模型的自定义 Provider 提示 `no default model`，不等同 Key 无效。没有模型时先看插件诊断，不要反复登录，也不要用同名 `models.json` 覆盖绕过目录。

`Warning: No models available` 是另一条提示：Pi 初始化时目录尚未刷新就可能把它加入界面历史，后来选择成功不会删除旧消息。以 `/string-ai-status` 当前可用数量和最近目录错误为准。可用为 0 且未知大于 0 时，是模板/档案未匹配；不要把它误报为 Key 错误。此 PR 不修改宿主 UI、后台切模或默认配置。

## 故障与安全范围

- 401：检查 Key 是否正确、过期或撤销；不要输出 Key 诊断。
- 403：检查 Key 分组、协议和第三方客户端权限；不伪造官方客户端标识。
- 429：降低频率，检查并发/额度；不跨 Key 或协议重发。
- 目录为空：分组当前可能没有可见模型；缺档案提示则需更新模板或显式确认档案，不等同认证失败。
- 5xx/网络/超时：先确认服务状态；同身份旧目录可能标为过期，过期不是新验证成功。
- `/logout` 只删除相应 Pi 凭据，不撤销服务端 Key；仍存在 `STRING_AI_API_KEY` 时可继续环境回退。

**原版 Pi 1.4.0 已知边界：**不要再为 `string-ai` 添加 `models.json` 同名覆盖来扩展协议或端点。组合器可能绕过插件自身请求校验；这不是服务端分组授权绕过，真正权限仍由服务器执行。本插件不能为其他扩展/用户自定义模型配置充当安全沙箱。本地宿主补丁是研究验收设施，不要求用户安装，但也不宣称此问题在上游已修复。

卸载本地插件：

```powershell
pi remove E:/Code/pi-provider-string-ai
```

卸载不是撤销 Key；需要时在官网撤销，并清理对应本机凭据，不要删除其他 Provider 的认证。

## Sources

[2] https://pi.dev/docs/latest/packages
[3] https://developers.openai.com/codex/config-reference
