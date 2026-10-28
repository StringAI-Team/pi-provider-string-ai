# 变更记录

## 未发布：积分条件价卡与账户状态修复

- 未配置 API Key 时提示 `/login string-ai`，不发送账户请求；有 Key 但尚未查询时明确接口未验证。
- 分开显示离线、本地认证解析失败、401、403、404、限流、网络错误和超时；404 仅表示接口未找到，不据此断言后端未支持。
- 保持身份切换清理、401 全局失效和 403 独立接口隔离；不改原生登录、模型选择或费用累计。
- 钱包改为已部署的 `GET /v1/sub2api/balance`，校验 `sub2api.key_balance` 与服务端 `observed_at`；不再读取 `/v1/usage`。
- 价卡标签改为“积分/百万token”和倍率，去掉“非官网统一公示价，非实扣”等解释句。
- `/login string-ai` 与 `/string-ai-help` 只保留创建 Key、登录、选模和不要共享终端；删除协议、参考模板和红字成因说明。
- 余额和价卡时间按 Asia/Shanghai 显示为 `yyyy-mm-dd hh:mm:ss`，不显示 UTC 的 `Z` 和小数秒。
- 默认参考目录对 `deepseek-v4-pro`、`deepseek-v4-flash`、`deepseek-v4.1-flash` 使用 Responses。2026-10-28 用授权 Key 实测三个模型均返回 `OK`；不套用 Pi 的 Chat Completions 模板。`account_dependent` 不生成价卡，档案 `cost: 0` 不是免费。
- 发布 `0.1.0-beta.8`。README 删除未发布的 string-pi 入口、开发验证和不确定分析，只保留安装、登录、选模、价格和更新说明。
- 发布 `0.1.0-beta.7`。更新 README 的当前版本、安装命令和已发布功能说明；`latest` 与 `beta` 都指向本版。
- 发布 `0.1.0-beta.6`。`beta` 标签指向本版，`latest` 保持 `0.0.0-stage`。
- `0.1.0-beta.4` 误包含未提交的 string-pi 源码，不能用当前 token 撤回；本版不包含这些文件。

## 未发布：Windows 命名 Key 与专属启动入口

- 新增 `string-pi` SDK 入口、编译产物与静态 PowerShell 资产；会话前联网目录及明确选模，保留普通 `pi` 插件入口。
- 新增 Windows DPAPI CurrentUser 命名 Key 库、元数据/秘密分离、revision 比较更新与遮罩输入；`/select-key` 打开固定身份新窗口，不传递 Key 参数或旧会话历史。存储发布身份及桥接性能仍在独立复验，不提前宣称安全验收完成。
- 当前源码将原生显式 Ctrl+S 默认保存转交公开文件后端，窗口隔离设置不落全局；每 Key 默认优先，Enter 临时切模不改专属默认。暂时取消同窗新建/fork/恢复/导入，避免旧会话先销毁或模型静默回退；真实完整 TUI 验收仍在进行。
- 保留目录错误白名单分类，真实 manifest 覆盖 20 种失败/离线场景；未知异常不输出远端正文或凭据，分类对象不得执行隐式转换或异常 getter。版本冲突与提交状态不确定分别提示，后者不承诺本次未生效；Key 选择标签使用完整本地 UUID，避免短前缀碰撞。
- 新窗口保留 `PI_OFFLINE` 的存在性（包括空字符串与 0）及隔离 HOME/TMPDIR，但不继承凭据、代理或 Node 预加载。窗口失败回归分别检查超时与真实启动失败，不把 spawn 当 ready。
- 本节不属于已发布 beta.3；专项通过不代表最终全量、完整 TUI、独立审查、包验证或生产联调通过。

## 0.1.0-beta.3（2026-10-27）

### CLI 余额与 String 价卡

- 保留普通 API Key 登录，在终端显示账户钱包余额、有效倍率与更新时间；不增加 OAuth 或桌面授权。
- 复用原生选模，在名称说明中区分 Key/模型倍率并展示已含倍率的条件价卡与固定不可用原因；不修改精确模型 ID、协议、原生费用累计或默认设置。
- 账户后台刷新不重建宿主模型快照，保留其他 Provider 的可用性过滤；原生面板已打开时提示重新打开 `/model` 读取更新。
- 独立接口的 403 只清除被拒数据，保留合法钱包结果；401 与身份切换继续清空旧账户。
- 增加独立余额查询与自动/手动刷新，模型目录因欠费失败时仍可查余额；处理离线、换 Key、过期数据、取消及旧服务不支持。
- 配套后端接口尚待合并和部署；本次仅发布插件，不部署服务器，不宣称已完成线上账户验收。

### 多协议模型发现修复

- 默认精确参考模板扩展至 OpenAI、Anthropic/Claude、xAI/Grok；显式模型档案可指定 `api`，未知 ID 与歧义 ID 不猜测。
- 固定初始请求身份（id/api/provider/baseUrl/type），在用户回调完成后及发送前拒绝变化；原回调仍仅调用一次，最终请求约束不随可变模型对象改变。
- Messages 拒绝外部 `options.client`，保留受控 fetch，不能用自带 SDK client 绕开终检。
- 显式档案新增最小 `compat` 白名单：Messages 仅 `forceAdaptiveThinking: true`、`supportsTemperature: false`，Responses 仅 `supportsLongCacheRetention: false`；限定协议和字面值，别名自行声明，不从前缀推断。旧档案省略字段维持原语义；不开放任意 compat、thinkingLevelMap、fallback 或认证 headers。
- 新增 `useBuiltinModels`；保留旧 `useBuiltinOpenAIModels` 的 OpenAI-only 语义以及显式空 `models` 的限制。
- 复用 Pi 原生 Responses / Anthropic Messages / Chat Completions，按模型单一协议发送；修正 Messages 的 `/v1` 地址拼接，保持 Key/端点隔离、请求体终检、禁内部重试。
- 保留 Claude adaptive thinking 与温度限制、Grok 缓存限制与加密推理字段；不整包继承官方 compat/fallback，不改变 `string-ai` 身份。
- 帮助与状态区分真实零模型、缺档案、宿主快照未就绪以及历史启动 `No models available` 警告；不修改宿主、不自动切模或写默认。
- 新增回环协议、真实 manifest 加载与文件工具闭环回归；真实服务未调用，原生宿主既有 SEC-01 失败不在本次修复范围。
- 将已合入 main 的改动发布为 `0.1.0-beta.3`，继续使用 `beta` 标签，不提升 `latest`；仅更新发布元数据与说明，不改生产源码。

## 0.1.0-beta.2（2026-10-26）

- 新增只读 `/string-ai-model` 操作说明；有效目录与宿主快照就绪后，对空闲且未选模的 TUI 会话提示一次，保留现有选择。
- 独立审查后撤下自动切模、插件默认写入及主动恢复，避免 Pi 1.4.0 非条件式异步提交覆盖用户并发选择；不修改宿主。
- 原生 `/model` 中由用户选择，Ctrl+S 保存默认、Enter 仅切换会话、Esc 取消；插件不读写设置文件。
- 快照延迟或忙碌时有界等待，不提前消耗提示机会；会话变更、关闭和重载废弃旧提示。
- 补充原版 manifest、实际 TUI 登录完成方法（渲染替身）、慢 Provider 全量刷新及宿主竞态观察测试；回环模拟不代表真实终端交互或 String 服务验收。
- 保留并解释 Pi 1.4.0 的 `no default model` 红字，真实认证或目录错误不伪装为成功。
- 继续使用 npm `beta` 渠道，不提升 `latest`；真实服务和既有宿主边界仍未全部验收。
- 相关检查 47/47 通过，类型、lint 和实际包四组模拟工具闭环通过；全量仍保留既有失败，不能称全绿。

## 0.1.0-beta.1

- 首个公开 npm 测试版本，使用 `beta` 渠道；不作为稳定版发布。
- 增加 npm 安装、固定版本与卸载说明；补充仓库元数据和显式发布配置。
- 保持 Provider 生产源码不变；保留 `UNLICENSED`，本次不自行决定开源许可证。
- 实际包仅包含 manifest、README、CHANGELOG 和四个 Provider 源文件，不包含宿主补丁、凭据、依赖目录及审计产物。
- 原版 Pi 1.4.0 的 SEC-01 限制继续存在；真实 String AI 服务尚未完成验收，模拟工具闭环不等于生产可用性承诺。

## 0.1.0-dev.0（未发布）

### 普通官方 Pi 接入收敛（2026-10-23）

- 用户确认正式端点后，缺省使用 `https://www.string.ink/v1`，普通流程不再要求模拟宿主或手工填写地址。
- 新增可选择的 Pi 内置 OpenAI Responses 精确 ID 参考模板；显式档案优先，未知 ID 不猜测。模板能力/费用不代表 String 实测或分组账单。
- 保留显式 `models: []` 的限制；自定义端点默认不启用参考模板，不静默迁移用户文件。
- 完善原生登录说明、帮助与脱敏状态/刷新诊断；分组随 Key 绑定，不新增分组参数。
- 请求终检增加 `store:false`，不将其宣传为服务或客户端不保存日志。
- 新增未修改官方 Pi 的参考模板 manifest 集成与实际打包验证；具体结果另见 `docs/用户接入改进记录.md`，不沿用历史补丁运行时全绿数字。
- README 改为官方 Pi 使用入口，模拟演示单列。原版组合器的 SEC-01 未修复且发布风险仍需明确接受或解决。

### 历史开发与模拟验收

- 建立独立 ESM TypeScript Pi 扩展包；宿主 SDK 使用 peerDependencies，开发版本由锁文件固定。
- 实现严格配置校验、HTTPS 地址规范化、有限超时与响应大小的模型目录发现。
- 注册 `string-ai`，复用原生 API Key 登录和 Responses 适配器；新增状态与手动刷新命令。
- 模型可用性限定为服务目录与经确认能力档案的交集；不内置猜测的生产端点、模型或价格。
- 添加回环模拟测试、宿主集成验证及包内容检查；各项实际结果见工作区的 Markdown 验证报告。
- 修复 Pi 1.4.0 manifest/jiti 对适配器子路径的解析问题，使用宿主支持的 compat 原生工厂；支持默认 auto 固定走 SSE，继续拒绝显式 WebSocket。

- 修复 LOGIC-01：原 `onPayload` 完成后和原生 SDK 序列化后验证最终 model/stream，保留合法回调和单次序列化语义。
- SEC-01 本地修复：新增可选 `validateRequest` 准入与分发保留契约，覆盖隔离宿主 unbundled 与 bundled CLI；原安装不改，上游 Pi 1.4.0 仍有该问题。
- 新增 `npm run demo`：无需全局安装 Pi/真实 Key，真实终端搭配回环模拟模型完成受限文件工具演示；`demo:smoke` 验证同一 CLI 的 RPC 路径。
- 新增 `npm run test:local`：在独立运行时执行单测、集成、打包、类型和 lint 门；审查修复后父任务 Node22/24 均为184/184单测、6/6集成及其余门通过。
- 修复运行时静态硬链接写穿及补丁/CLI 预检缺口；已有文件改为非截断替换，未知文件不自动删除。
- 演示专用宿主在原生命令分发前限制 export/share/import/shell 等入口；smoke 按完整成功终态验收，拒绝完整文案后失败、缺终态或取消。第二轮两路独立复核均通过，结论仅限本地模拟体验。
- 新增本地体验与宿主修复 Markdown 指南；真实 API 和公开发布仍未执行。

没有生产服务修改、鉴权真实模型联调、npm 发布或 Git 提交。已按用户授权进行正式站点无凭据只读探测和生产版本标识核查；未读取真实 Key。当前面向用户本机限额试用，不构成正式支持承诺。模拟演示仍不得填真实 Key。
