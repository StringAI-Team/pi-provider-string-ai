# pi-provider-string-ai

面向官方 Pi CLI（`@earendil-works/pi-coding-agent`）与兼容桌面宿主的 **String AI 多协议模型提供商扩展**。

公开源码仓库：[StringAI-Team/pi-provider-string-ai](https://github.com/StringAI-Team/pi-provider-string-ai)。本项目采用 [MIT 许可证](LICENSE)。

插件基于当前 API Key 在网关实际授权的模型目录（`/v1/models`），结合经过完整性校验的精确模型能力档案与受控的目录自动发现机制，将推理请求分发至 OpenAI Responses、Anthropic Messages 或 OpenAI Chat Completions 原生适配器，并提供交互式积分余额状态栏、精简条件价卡、只读模型诊断及 Windows 本地命名 Key 管理。

## 核心特性

- **多协议精确路由 + 默认目录自动接入**：优先按精确模型 ID 匹配协议与参数约束（`openai-responses`、`anthropic-messages`、`openai-completions`）；在默认官方端点下自动将当前 Key 授权目录中的其他对话模型以保守 Chat Completions 兼容设置接入选择器，不改写模型 ID、不跨协议盲目重试。
- **内置版本化能力注册表（`2026-11-18.2`）**：除复用宿主精确参考模板外，内置 DeepSeek V4 系列、Claude Fable 5.2、GPT-6.1 Terra、GPT-6.2 Astra/Sol、GLM 5.2/5.3、Kimi K3 及 Gemini 3.6–4（Chat Completions 网关桥接）共 18 个精确型号档案。
- **启动自动确认与空闲目录刷新**：已配置凭据的会话启动时自动确认当前授权目录，空闲期间每 5 分钟后台合并检查目录更新，严格遵守宿主联网策略与离线边界。
- **积分余额与精简价卡**：底部状态栏展示账户积分余额（`积分`），`/model` 列表精简展示每百万 token 输入/输出积分单价、当前 Key 倍率与模型倍率。
- **Windows 命名 Key 库**：在 Windows 终端下支持通过 DPAPI（`CurrentUser`）加密保存多把命名 API Key，登录切换前自动校验对应分组的授权目录，不跨 Key 混合模型列表。
- **多会话共享与桌面宿主契约**：同一运行时多会话共享单一 Provider 实例，按代次隔离登录与 `401` 撤销事件，支持 Percho 桌面端 `percho:provider-activation:v1` 激活协议。

## 环境要求

- Node.js `>=22.19.0`
- 官方 Pi CLI（基线 `1.4.0`，并已在隔离环境兼容验证 `1.5.2`）

## 安装与更新

正式版 `0.1.0` 已发布到 npm，基于 `0.1.0-beta.13` 定版，`latest` 已指向 `0.1.0`。`beta` 保留为 `0.1.0-beta.13`，新安装推荐使用默认正式版渠道。发布记录与核验步骤见 [发布说明](docs/releasing.md)。

```bash
# 安装最新正式版（推荐）
pi install npm:pi-provider-string-ai

# 或锁定具体正式版本号
pi install npm:pi-provider-string-ai@0.1.0

# 升级已安装插件
pi update npm:pi-provider-string-ai

# 卸载插件
pi remove npm:pi-provider-string-ai
```

安装或升级后执行 `/reload` 或重启 Pi。

从 `@beta` 或固定的 beta 版本迁移时，先用 `pi list` 确认原安装来源，移除该来源后安装默认正式版渠道，避免重复加载同名插件。具体步骤见 [插件指南](docs/pi-plugin-guide.md#更新与卸载)。

## 快速上手

1. 启动 `pi`，执行交互式登录：
   ```text
   /login string-ai
   ```
   粘贴 String AI API Key（在 Windows 下可选择保存为带别名的本地加密记录，或选择单次普通登录）。也可以通过环境变量 `STRING_AI_API_KEY` 提供凭据。
2. 打开模型选择器切换已授权模型：
   ```text
   /model
   ```
   支持直接带关键词过滤，例如 `/model deepseek`、`/model gpt-6.2` 或 `/model claude`。
3. 常用诊断与管理命令：

| 命令 | 说明 |
| --- | --- |
| `/string-ai-help` | 查看登录、选模与命令提示 |
| `/string-ai-model` | 查看当前是否已选中 `string-ai` 模型 |
| `/string-ai-status` | 查看认证状态、已匹配模型数、档案来源统计与最近错误 |
| `/string-ai-models [精确ID]` | 查看各授权模型的档案来源、未纳入原因或单个模型的详细诊断 |
| `/string-ai-refresh` | 手动重新拉取当前 Key 的模型目录与账户报价 |
| `/string-ai-balance` | 手动刷新并提示当前账户积分余额 |

## 最小配置（可选）

零配置即可连接默认网关 `https://www.string.ink/v1` 并开启官方端点目录自动接入。如需自定义网关端点、调整 `autoDiscoverModels` 或显式声明模型能力档案，可在 `~/.pi/agent/string-ai.json`（项目级为 `.pi/string-ai.json`）创建配置文件：

```json
{
  "baseUrl": "https://www.string.ink/v1",
  "autoDiscoverModels": true,
  "usePiModelReference": true,
  "openaiReferenceOnly": false
}
```

设置环境变量 `PI_OFFLINE=1`（变量存在即生效，含空值）可进入离线模式，插件将跳过远程目录确认与账户网络请求。完整字段定义与自定义 `models` 示例见 [docs/pi-plugin-guide.md](docs/pi-plugin-guide.md)。

## 文档索引

- [插件使用与配置指南](docs/pi-plugin-guide.md)：安装、认证、Windows 命名 Key 库、斜杠命令、18 个内置精确模型与目录自动发现规则、`string-ai.json` 完整配置与故障排查。
- [架构设计与模块边界](docs/architecture.md)：17 个核心源码模块职责、并发代次状态机、网络协议契约与上游参考数据哈希溯源。
- [宿主集成与补丁维护指南](docs/host-integration.md)：官方 Pi `1.4.0` 组合器边界、Percho 桌面端激活契约与源码补丁说明、本地离线模拟演示。
- [模型注册表维护规范](docs/model-registry-maintenance.md)：内置模型能力档案的准入标准、校验脚本与回归测试要求。
- [贡献指南](CONTRIBUTING.md)：本地开发环境、测试沙箱配置、打包安全校验与 PR 规范。
- [安全策略与威胁边界](SECURITY.md)：凭据存储边界、宿主已知限制、Issue 脱敏要求与漏洞私密上报说明。
- [变更记录](CHANGELOG.md)：各版本功能演进与修复记录。

## 运行与安全边界说明

- **宿主存储边界**：`/logout` 仅清除本机 Pi 凭据记录，不会吊销服务端 API Key；Windows 命名 Key 库使用 DPAPI 加密自身秘密文件，但普通 Pi 当前激活凭据仍遵循宿主原生 `auth.json` 机制。
- **不要手工混配同名 `models.json`**：原版 Pi `1.4.0` 的 `models.json` 组合器在同名 provider 条目上可能绕过动态扩展的请求前校验，请使用 `string-ai.json` 管理自定义模型覆盖。
- **桌面宿主补丁独立维护**：Percho 桌面端零会话冷启动与设置面板换 Key 自动目录确认依赖宿主侧同步合入 `host-patch/` 下的源码补丁，详情见 [docs/host-integration.md](docs/host-integration.md)。

## 许可证与仓库迁移

本仓库代码采用 [MIT License](LICENSE)，保留许可证中的版权声明。源码与后续开发已迁移至 `StringAI-Team/pi-provider-string-ai`；原仓库主分支提交历史与目标仓库原有提交均予保留。旧 Issue、PR 仍保留在原仓库，GitHub 页面记录不会随 Git 提交自动迁移。

已发布的 npm `0.1.0` 是迁移前的不可变产物，其元数据仍记录原仓库与 `UNLICENSED`；本次更新适用于当前源码，新的 npm 仓库地址和 MIT 声明将在后续版本发布时生效。
