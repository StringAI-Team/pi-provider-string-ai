# 贡献指南（Contributing Guide）

感谢关注并参与 `pi-provider-string-ai` 的开发与维护。在提交 Issue 或 Pull Request 前，请阅读以下工程规范与验证要求。

## 1. 开发环境要求

- **Node.js**：`>= 22.19.0`（项目使用原生 ESM、内置测试运行器与 `tsx`）
- **包管理器**：`npm`（请保持 `package-lock.json` 锁定版本一致，安装依赖时无需运行未受信生命周期脚本）
- **Python**（可选，`>= 3.11`）：用于运行文档结构校验（`scripts/validate-docs.py`）与发布包静态审查脚本
- **Windows PowerShell**（可选）：在 Windows 平台上运行 DPAPI 命名 Key 库的真实加密集成测试时使用

克隆仓库并安装开发依赖：

```sh
git clone https://github.com/StringAI-Team/pi-provider-string-ai.git
cd pi-provider-string-ai
npm ci
```

## 2. 日常静态检查与代码规范

项目使用 TypeScript 严格模式进行类型检查，使用 Biome 进行代码静态检查：

```sh
# TypeScript 类型检查（无产物输出）
npm run check

# Biome 代码规范检查
npm run lint
```

代码编写约定：
- 保持模块职责单一，遵循现有 ESM 导入风格（相对导入显式携带 `.js` 扩展名）。
- 配置解析与外部接口响应校验必须采用显式字段白名单与边界检查，不得直接信任未校验的 JSON 数据。
- 面向终端用户的错误提示必须使用固定脱敏文案，严禁将远端响应原文、请求头或 API Key 拼入异常消息。
- 代码、注释、测试夹具与文档中不得写入任何本机私有绝对路径、内部用户名或真实 API Key。

## 3. 运行测试与隔离沙箱要求

仓库测试套件内置了进程级网络护栏（禁止访问外部公网，仅放行本机回环模拟服务端口）与独立的用户目录沙箱，**全程使用合成假凭据，严禁在测试环境中配置真实 API Key**。

### 3.1 设置隔离临时目录（`TMPDIR`）

边界测试与集成测试要求显式指定一个已存在的独立临时目录 `TMPDIR`，以防止污染系统默认目录或真实 Pi 配置：

```sh
# Linux / macOS / Git Bash
mkdir -p /tmp/string-ai-test-tmp
export TMPDIR=/tmp/string-ai-test-tmp
```

```powershell
# Windows PowerShell
$testTmp = Join-Path $env:TEMP 'string-ai-test-tmp'
New-Item -ItemType Directory -Force -Path $testTmp | Out-Null
$env:TMPDIR = $testTmp
```

### 3.2 执行测试命令

```sh
# 运行单元测试
npm test

# 运行宿主与多协议集成测试
npm run test:integration

# 验证真实 npm pack 产物白名单、源码字节一致性及解包后多协议工具闭环
npm run verify:package
```

如需在不联网、无真实 Key 的终端中手工体验完整的 Pi 交互闭环，可运行本地模拟演示：

```sh
npm run demo
# 或运行非交互式 RPC 冒烟检查
npm run demo:smoke
```

## 4. 新增或更新模型能力档案

虽然默认官方端点支持通过 `key-catalog` 以保守文本默认参数自动接入目录中的新对话模型，但内置精确模型能力档案（`src/model-profiles.ts`，用于开放多模态输入限制、精确上下文窗口与思考档位）严禁通过模型名前缀、`owned_by` 字段或价格条目猜测。新增或修改精确模型档案必须遵循以下流程：

1. **获取确切证据**：确认网关目录中的精确模型 ID、实际路由协议（`openai-responses`、`anthropic-messages` 或 `openai-completions`）、上下文窗口、最大输出长度、模态输入限制及可忠实映射的思考档位。
2. **固定上游溯源**：若使用上游参考元数据（`plugin-reference`），必须记录确切包版本或公开目录快照的完整性哈希（SHA-512 / SHA-256），且仅拷贝静态能力字段，不引入上游端点、凭据或自动 fallback。
3. **更新注册表版本**：递增 `src/model-profiles.ts` 中的 `MODEL_REGISTRY_VERSION`（该版本号参与多会话共享 Provider 复用校验）。
4. **补充协议与打包测试**：覆盖全部公开思考档位的序列化校验、流式工具调用多轮续写、参考开关启停及权限撤销场景，并运行只读核验脚本：

```sh
node scripts/verify-model-references.mjs
node --import tsx --test tests/model-families.test.ts tests/model-registry.test.ts tests/profile-compat.test.ts
npm run verify:package
```

完整的模型注册表维护规范见 [docs/model-registry-maintenance.md](docs/model-registry-maintenance.md)。

## 5. 发布白名单与提交边界

当前已发布正式版为 `0.1.0`（`latest`），历史 `beta` 标签保留在 `0.1.0-beta.13`。发布证据、线上核验命令与后续版本发布流程见 [发布说明](docs/releasing.md)。

请向 `StringAI-Team/pi-provider-string-ai` 提交 Issue 和 Pull Request。当前源码采用 [MIT 许可证](LICENSE)；提交代码时应保留相关版权及许可证声明。迁移后的 npm 包白名单新增 `LICENSE`，共 22 个文件；原 `0.1.0` 的 21 文件发布记录保持不变，下一次 npm 发布需递增版本号。

- `package.json` 中的 `files` 数组是精确的 npm 发布白名单。除非经过明确设计与完整验收，请勿将测试辅助脚本、`host-patch/` 宿主补丁或未定版的实验性入口加入 `files`。
- 请勿提交 `.runtime/`、`dist/`、`*.tgz`、`research/` 下的本地验证产物或任何 `.env*` 文件。
- 提交 Pull Request 时，请简要说明改动背景、影响模块、安全/兼容性边界以及本地实际执行通过的检查命令。
