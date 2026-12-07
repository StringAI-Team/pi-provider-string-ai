# 安全策略与威胁边界（Security Policy）

`pi-provider-string-ai` 处理 API 凭据、模型授权目录与多协议请求转发。本文说明项目的安全设计边界、凭据存储机制、已知上游宿主限制以及安全问题上报规范。

## 1. 漏洞私密上报

如果你在本项目中发现了潜在的安全漏洞（例如凭据泄漏、目录授权绕过、路径遍历、未脱敏的远端响应回显或 DPAPI 存储缺陷）：

- **请勿在公开 GitHub Issue、Discussion 或 Pull Request 中直接披露漏洞细节。**
- 请优先通过仓库的 **GitHub Security Advisories（Report a vulnerability）** 私密通道提交报告。
- 报告中建议包含：受影响的版本号、运行平台与 Node.js / Pi 宿主版本、最小复现步骤（请使用合成假凭据如 `sk-test-placeholder`）以及影响范围评估。

## 2. 提交公开 Issue 的脱敏自查清单

在提交普通 Bug 报告前，请务必确认内容中**不包含**：

1. 任何真实的 String AI API Key、环境变量导出片段或 `auth.json` 文件内容。
2. 包含个人身份、组织内部域名或本机敏感目录结构的未脱敏日志。
3. 抓包工具导出的完整 `Authorization` 请求头或会话原文。

插件内置的 `/string-ai-status` 与 `/string-ai-models` 命令经过专门脱敏设计（不输出 Key、不回显服务端原始报文并转义终端控制字符），排查问题时请优先附上这两个命令的输出摘要。

## 3. 凭据存储与权限边界

### 3.1 官方 Pi 原生凭据存储（`auth.json`）

- 在普通 `pi` CLI 中完成 `/login string-ai` 后，当前激活的凭据由官方 Pi 宿主按其原生规则保存在用户配置目录的 `auth.json` 中，**该文件本身并非硬件或系统级加密保险库**。请确保本机用户目录权限受控，不在不可信的多人共享环境留存长期有效的高额度 Key。
- 原生 Pi `1.4.0` 的交互式登录输入框未必完全遮罩屏幕字符，输入 Key 时请避免录屏、直播或屏幕共享。
- 执行 `/logout` 或卸载插件仅清除本机 Pi 保存的凭据记录，**不会在 String AI 服务端吊销该 API Key**。一旦怀疑凭据暴露，请立即前往 String AI 控制台吊销或轮换 Key。

### 3.2 Windows 命名 Key 库（DPAPI）

- 在 Windows 平台且使用 HTTPS 端点时，插件的命名 Key 库将非敏感元数据（本地 UUID、显示别名、规范化端点）与秘密分离保存在 agent 目录下的 `string-pi/`。
- API Key 明文仅通过标准输入管道传给本地 PowerShell 桥接脚本，调用 Windows DPAPI（`DataProtectionScope.CurrentUser`）加密落盘，不写入命令行参数、环境变量或元数据 JSON。
- **边界声明**：Windows DPAPI `CurrentUser` 仅隔离不同操作系统用户与离线磁盘读取，**不能防御运行在同一当前登录用户权限下的恶意进程**。在命名菜单中选择“移除”仅移除本地索引项，不等同于服务端吊销，也不会替换普通 Pi 当前已写入 `auth.json` 的登录态。

### 3.3 环境变量回退与共享会话

- 若启动环境中存在 `STRING_AI_API_KEY`，即使在交互界面执行了 `/logout`，宿主仍可能回退读取该环境变量；彻底移除需清理外部环境变量并重启进程。
- 在标准 Pi 运行时内，同一进程中的多个会话共享当前 `string-ai` Provider 实例身份；不同项目或信任域需要使用不同 API Key 时，请分别启动独立的进程实例。

## 4. 网络、传输与隐私边界

- **强制 HTTPS**：除本地回环地址（`127.0.0.1`、`localhost`、`::1`）在显式配置 `"allowInsecureLocalhost": true` 时允许 HTTP 联调外，所有远程 `baseUrl` 强制要求 `https://`，并拒绝包含用户名密码、查询参数、锚点或 `.` / `..` 路径段的地址。
- **离线开关（`PI_OFFLINE`）**：只要环境变量 `PI_OFFLINE` 存在（即使值为空字符串或 `"0"`），插件即禁止发起目录确认、目录刷新与账户余额/价卡网络请求。恢复在线模式需删除该环境变量并重启进程。
- **固定 SSE 与 `store: false`**：插件拒绝显式 WebSocket 传输，并在支持的协议请求体中附加 `store: false`。请注意：**客户端请求携带 `store: false` 不构成服务端零日志承诺**，亦不阻止本地客户端在磁盘上保存对话历史。
- **错误脱敏**：所有 HTTP 非 200 状态码、超时、JSON 结构异常与超大响应体（目录超过 1000 项）均在客户端拦截并转换为静态错误枚举，防止恶意或故障上游通过错误消息注入终端控制序列或诱导回显敏感数据。

## 5. 已知上游宿主限制披露

- **原版 Pi `1.4.0` 的 `models.json` 组合分发边界（SEC-01）**：在未应用宿主准入补丁的原版 Pi `1.4.0` 中，若用户在宿主全局 `models.json` 内手工定义 `provider: "string-ai"` 的同名覆盖模型，宿主 `provider-composer` 在特定条件下可能绕过插件自身的 `validateRequest` 校验直接调用底层协议适配器。用户应始终通过插件自身的 `string-ai.json` 配置显式模型档案，切勿使用 `models.json` 覆盖 `string-ai`。（注：真实模型与分组授权始终由网关服务端鉴权把关，客户端绕过无法获取未授权的服务端模型访问权限。）
- **桌面端冷启动与换 Key 同步**：Percho 等桌面客户端的零会话冷启动屏障与设置面板换 Key 自动目录确认依赖宿主侧同步合入 `host-patch/` 下的源码补丁，详情见 [docs/host-integration.md](docs/host-integration.md)。