# String AI Pi Provider

为官方 Pi 增加 `string-ai` 提供商。本版为 `0.1.0-beta.12`，增加 Windows 命名 Key 保存与选择、12 个精确模型能力档案，并提供 Percho 换 Key 后自动确认目录的配套补丁。Percho 的自动确认和零会话冷启动须单独部署相应宿主补丁，不能仅升级 npm 获得旧客户端修复。

### 本版适配（2026-11-16）

- Percho 保存/更换 Key、登录成功及端点变更后自动确认目录并同步模型选择器；清除旧身份，隔离迟到响应，确认失败保留可见提示。配套宿主补丁见 `host-patch/percho-key-confirmation/README.md`，必须单独部署，不能靠 npm 插件修改旧客户端。
- 能力档案 `2026-11-16.1` 增加 `gpt-6.1-terra`、3 个 GLM、2 个 Kimi、6 个 Gemini 精确型号，均须当前 Key 的目录实际授权才可选择。Gemini 使用经主站源码核对的 Chat Completions 桥接，不声称原生 thought-signature 完整回放。
- 原清单中另外 4 个 GPT/Grok 型号以及 `glm-5.3-flashx` 尚缺完整能力证据，明确显示 `unverified_capabilities`，不复制相近型号冒充支持。`jev-latest` 为分类器，不作为聊天模型开放。
- 档案与协议边界、完整精确 ID 和校验命令见 `docs/model-registry-maintenance.md`。运行 `node scripts/verify-model-references.mjs` 可只读校验上游固定哈希及字段；不会安装或自动更新插件。
- Windows 普通 `pi` 的 `/login string-ai` 接入命名 Key 库：新增、选择、更名和移除；选择后重新确认该 Key 的模型目录，再交由宿主登录和刷新。

## 安装

```sh
pi install npm:pi-provider-string-ai@0.1.0-beta.12
pi list
```

需要 Node.js `>=22.19.0` 和官方 Pi `1.4.0`。安装后启动 `pi`；已打开的窗口执行 `/reload` 或重启。

已从本地目录安装过同名插件时，先执行 `pi remove <原本地插件路径>`，再安装 npm 版本。

## 登录和选模

在 `https://www.string.ink/` 创建普通 API Key。不要使用 WebChat 内部 Key 或浏览器登录态。

```text
/login string-ai
/model
```

Key 只在 Pi 提示中输入。默认地址是 `https://www.string.ink/v1`，新安装不需要 `string-ai.json`。

在 `/model` 中选择 `string-ai` 下当前 Key 返回的模型。`Ctrl+S` 保存默认模型，`Enter` 只切换当前会话，`Esc` 取消。

可用命令：

- `/string-ai-help`：查看登录和选模步骤。
- `/string-ai-model`：查看可用模型数量。
- `/string-ai-status`：查看认证、模型和价卡状态。
- `/string-ai-models [精确ID]`：查看目录模型的档案来源或未匹配原因，不联网、不切模。
- `/string-ai-refresh`：刷新模型、余额和价格。
- `/string-ai-balance`：查询当前账户余额。

### 命名 Key 与分组切换（Windows）

运行 `/login string-ai`，选择“新增命名 Key 并启用”，确认服务地址，按 Pi 提示输入 Key 和名称，例如“工作组”或“个人组”。目录确认通过后保存。以后再次执行 `/login string-ai`，直接选择保存的名称，无需重复粘贴 Key；也可在同一菜单更名或移除。

每次选择都重新确认当前 Key 的 `/v1/models`，只有目录授权且有能力档案的模型可用。宿主完成登录和刷新后，在 `/model` 中选择模型；不能在本地给 Key 增加服务端未授权的分组，也不合并多把 Key 的授权目录。认证失败、离线、空目录或缺少档案不会启用候选 Key，已有记录仍保留。

名称只存本地，不修改官网名称。命名库与已有 `string-pi` 源码共用 agent 目录下的 `string-pi/`，元数据不含明文 Key，秘密使用 Windows DPAPI CurrentUser 保存。**Pi 原生 `auth.json` 仍按 Pi 自身规则保存当前登录凭据，不因此获得 DPAPI 加密。** 不自动导入环境 Key 或现有登录凭据；可选择“普通登录”不加入命名库。非 Windows 保留原登录方式，不新增明文命名库。

普通 Pi 同一运行时的 String AI 会话共享登录身份，换 Key 不隔离已有历史；不同组织或信任范围请使用独立会话。`/logout` 不删除命名库；“移除”仅移除本地索引，不退出当前登录、不吊销服务器 Key，加密记录可能保留。命名库按完整服务地址隔离，同域不同反代路径也不能混用。

此功能接在原生交互登录契约上，不等于已为 Percho 的直接 Key 输入框添加命名选择 UI。独立 `string-pi` 启动器仍未包含在发布包中。

## 模型和价格

模型必须与当前 Key 服务目录中的 ID 完全一致。能力档案按“用户显式配置 > 插件自带档案 > Pi 参考模板”匹配，不根据名字前缀或 `owned_by` 猜测协议。

插件自带 `claude-fable-5-2` 的固定参考档案，来源为校验过完整性的 `pi-ai@1.5.2` 模型数据，标为“插件参考”；不需要为了这个 ID 升级 Pi 1.4.0，也不继承上游端点或自动回退模型。参考能力和美元估算费用不表示 String 实测或分组账单。`deepseek-v4-pro`、`deepseek-v4-flash`、`deepseek-v4.1-flash` 保留 String 档案并使用 `/v1/responses`。

没有匹配档案的模型不进入可选列表。用 `/string-ai-models` 查看具体 ID 和原因；超过 20 项时用 `/string-ai-models <精确ID>` 查询。`/string-ai-status` 分别统计网关目录、已匹配、未知及各类档案来源。刷新目录不会下载新的能力档案。

状态栏显示账户积分余额。`/model` 中显示输入、输出和缓存价格，单位是积分/百万 token。价格已包含倍率。

DeepSeek 当前价卡返回 `account_dependent`，因此没有可显示的固定单价。已打开的 `/model` 不会自动刷新，价卡变化后重新打开。

## 配置

配置文件是当前 Pi agent 目录中的 `string-ai.json`，不要写入 Key。修改后执行 `/reload`。

`models: []` 会禁用参考模型。需要恢复时删除该字段，或写入：

```json
{
  "version": 1,
  "useBuiltinModels": true
}
```

显式 `models` 仍可覆盖插件自带档案；添加档案时若要保留其余参考模型，须同时设置 `useBuiltinModels: true`。插件参考档案与 Pi 参考共用该开关；旧 `useBuiltinOpenAIModels: true` 仍只允许 OpenAI 参考，DeepSeek 的既有独立支持不变。

档案支持严格校验的 `thinkingLevelMap` 和 `inputLimits`。必须依据实际能力填写，不要把旧型号改名当成新型号。配置修改后执行 `/reload`；共享宿主若报告实例配置或实现冲突，应重启宿主，不覆盖其他会话的 Provider。

备用地址是 `https://ai.qpcmqam.cn/v1`。使用时同时设置 `baseUrl` 和 `useBuiltinModels: true`，然后执行 `/reload` 和 `/string-ai-refresh`。插件不会自动切换地址。

自定义远程地址必须使用 HTTPS。只有显式设置 `allowInsecureLocalhost: true` 时，才允许本地回环使用 HTTP。

## 常见问题

- `401`：Key 无效或已撤销，重新执行 `/login string-ai`。
- `403`：当前 Key 没有该模型或协议的权限。
- `429`：达到限流、并发或额度限制。
- 没有模型或少了模型：执行 `/string-ai-status`、`/string-ai-models`，检查匹配开关、档案及宿主协议支持；不必反复登录。
- 离线：`PI_OFFLINE` 存在时不会联网刷新。恢复时删除该变量。
- Windows 找不到 Bash：把 Git 的 `bin` 目录加入当前 PowerShell 的 `PATH`。

## 卸载和更新

```sh
pi remove npm:pi-provider-string-ai@0.1.0-beta.12
```

固定版本不会自动升级。更新时安装新的明确版本，或执行：

```sh
pi update npm:pi-provider-string-ai@beta
```

更新插件后执行 `/reload` 或重启。`/logout` 只清除本机 Pi 凭据，不撤销服务端 Key。


## Percho 多会话修复与边界

本版包含以下多会话目录修复。
普通扩展工厂不再逐会话覆盖 Provider；`session_start` 在首个异步边界前查找同运行时实例，完整配置、实现与认证模式兼容才复用，不兼容明确报冲突且不覆盖。已有暖目录在新会话推理前保持可选；请求前目录确认仅作保留的独立防线，不能代替选择器验收。
同实例、同身份的并发目录 GET 合并，等待受 `timeoutMs` 限制；单个请求取消不取消其他等待者。
不会跨实例缓存授权、自动切换模型/Key/地址或重发推理。普通 Pi 交互登录及应用本版配套补丁的 Percho 保存 Key/端点后由宿主自动确认目录；其他入口发生身份变化、目录被 401/403 撤销或确认失败时，解决原因后仍需显式刷新。

`allowNetwork: false` 只禁止该次宿主刷新联网，不永久禁用后续请求确认。
`PI_OFFLINE` 只要存在（包括空串和 `0`），就禁止目录确认和刷新；它不是整个推理传输的防火墙。
插件无法读取宿主创建时捕获的私有联网设置；要求完全离线的宿主应保持 `PI_OFFLINE` 或阻止请求。
状态、刷新、余额和选模命令读取当前原生 Provider；关闭一个会话只解除自己的 UI 订阅，不清其他会话的账户数据。
账户接口 401 也撤销目录；目录 403 只撤销目录及价卡，独立钱包结果保留。
每次新的账户 401 都独立撤销，包括显式刷新恢复目录后的再次失败；恢复过程中在途的旧目录和请求不能复活。旧错误快照的普通通知不会重复撤销新目录。

原版 Pi 1.4.0 的 `models.json` 组合分发仍可能在空目录/不同 API 时绕过基础 Provider，走全局适配器。
该宿主边界不由插件单独修复；本地已有的 opt-in 宿主补丁会等待准入钩子，插件仍在真正发送前同步终检。
beta.9 的历史验证使用公开 SDK、manifest 与 Percho v0.6.6 提取路径；beta.10 候选另外使用真实 Percho Backend、实际 npm pack 解包入口与回环模拟服务验证零会话激活和首次 SSE 请求。两者都不代表完整 Electron 桌面、安装器或真实服务验收。

**配套宿主是必要条件。** 插件通过 `percho:provider-activation:v1` 发布版本化契约；它不是 Pi SDK 的通用 startup 钩子。配套 Percho 补丁在用户级资源发现后、初始选模和无会话草稿查询前建立共享 Provider 与目录屏障，不创建隐藏会话、不执行未信任项目 factory。未修补的 Percho/官方 Pi 仍只走 `session_start` 等原有路径；单独安装本 npm 包不能修复旧宿主零会话冷启动，也不承诺自动采用默认模型。

宿主维护者需从同版插件源码仓库取得 `host-patch/percho-provider-startup/README.md`、`percho-provider-startup.patch` 与 `manifest.json`。补丁固定宿主基线 `b56f2121782f78211e5e02b7fa1c8999feaddbf6`，含新增 provider-startup/model-refresh 源码与测试；这些维护者材料不在 npm 包内，不要对未知宿主版本直接套用。

配套补丁对启动/设置页的宿主调用协调刷新，启动使用全 Provider 刷新保留其他 Provider 的过滤；不修改 SDK 通用刷新为 FIFO。目录 503 保留工作台并输出警告，普通读取不隐式重试，用户显式刷新仍会报告失败。卸载/禁用/不兼容重载先撤销旧 Provider，需重启，不覆盖其他会话的实例。shutdown 先撤销并取消，再等待宿主自身启动/重载完成；第三方 factory 无强制取消接口，可能无界等待。

`/string-ai-refresh` 显式委托宿主**全量**模型刷新（可能查询其他已配置 Provider），避免 Pi 1.4.0 局部刷新复活其他 Provider 被过滤模型；不强制 `allowNetwork:true`，遵守宿主创建时捕获的联网策略。删除 `PI_OFFLINE` 后应重启原离线运行时。未修补宿主的并发离线 listModels 仍可能废弃冷目录在线发布；配套补丁仅协调 Percho 拥有的调用，不覆盖第三方直接 SDK 刷新。插件不冒报成功、不自动重试或切模。

最终独立复审结论是 **PASS_SCOPED**，只覆盖该插件与受审补丁组合的四项阻断，不是全量全绿。受审相关测试记录为插件 303 项 / 299 通过 / 4 项既有 SEC-01 失败，宿主 66 项 / 57 通过 / 9 项既有 settings 失败，renderer 52/52；此前全量仍有 29 失败 / 2 跳过，不以专项结果抹去。原版 Pi 的 SEC-01 组合器绕过风险仍存在；该冷启动补丁不声称修复原版 SDK 的所有请求准入问题。
