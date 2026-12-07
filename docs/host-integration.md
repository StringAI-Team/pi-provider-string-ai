# 宿主集成与补丁维护指南

`pi-provider-string-ai` 标准发布包是一个纯用户态的 Pi Provider 扩展，可直接安装于官方 Pi CLI `1.4.0`。针对桌面多会话宿主（如 Percho）的冷启动激活、换 Key 自动确认，以及原版 Pi `1.4.0` 组合分发器的已知准入边界，仓库在 `host-patch/` 下提供了面向宿主维护者的源码补丁与校验工具。

本文说明各类运行环境的集成方式、边界与补丁应用规范。

## 1. 宿主环境支持矩阵

| 运行宿主 | 直接安装 npm 插件 | 配套宿主补丁 | 行为与边界摘要 |
| --- | --- | --- | --- |
| 官方 Pi CLI `1.4.0` | 支持 | 可选（仅研究/本地加固） | 完整支持 `/login string-ai`、多协议推理、余额价卡与 Windows 命名 Key 库。勿手工用 `models.json` 同名覆盖 `string-ai`。 |
| Percho 桌面端（未打补丁旧版） | 部分支持 | 推荐部署 | 仅在进入会话触发 `session_start` 后注册 Provider；无会话草稿页冷启动及设置面板保存 Key 后不会自动完成目录确认。 |
| Percho 桌面端（已集成配套补丁） | 支持 | 已内置于对应客户端版本 | 支持零会话冷启动目录激活、设置页保存/换 Key/改端点自动确认目录、旧身份快照即时失效与脱敏错误提示。 |
| 仓库内置离线演示宿主（`npm run demo`） | 本地源码加载 | 自动在 `.runtime/` 副本应用 | 仅连接 `127.0.0.1` 随机端口模拟服务，使用合成凭据演示完整工具闭环，不访问公网或真实账户。 |

## 2. 官方 Pi CLI 1.4.0 集成与组合器边界

在未修改的官方 Pi `1.4.0` 中，插件通过 `package.json` 的 `pi.extensions`（`./src/index.ts`）加载，无需额外补丁即可日常使用。

### `models.json` 组合分发器限制（SEC-01）

原版 `@earendil-works/pi-coding-agent@1.4.0` 的 `provider-composer` 在合并用户自定义 `models.json` 与动态原生 Provider 时存在一处已知限制：若用户在本地 `models.json` 中手工配置了 `provider: "string-ai"` 的模型条目，当动态目录为空或协议字段不一致时，宿主组合器可能绕过原生 Provider 的流式入口而直接调用全局协议适配器。

- **普通用户规避方式**：需要补充自定义模型能力档案时，请始终写入 `string-ai.json` 的 `models` 数组（见 [pi-plugin-guide.md](pi-plugin-guide.md)），**不要**在宿主的 `models.json` 中添加 `string-ai` 同名覆盖。（真正的模型与分组权限仍由网关服务端强制校验，但绕过插件会失去本地目录终检与脱敏保护。）
- **宿主维护者参考补丁**：`host-patch/provider-composer-1.4.0.patch` 与 `host-patch/admission.mjs` 提供了可选的 `validateRequest` 分发前准入钩子实现，供本地加固运行时（`scripts/local-host.mjs`）及下游宿主参考。

## 3. Percho 桌面宿主集成契约与补丁

**重要前提**：`host-patch/` 目录下的所有文件均**不包含**在公开 npm 包内。单独升级 `pi-provider-string-ai` npm 包不会修改用户机器上已安装的桌面客户端程序；桌面端修复必须由宿主仓库在对应源码基线上应用补丁并重新构建分发。

### 3.1 `percho:provider-activation:v1` 激活契约

为解决桌面端在“尚未创建任何对话会话（零会话草稿态）”时就需要展示可选模型列表的问题，插件在非固定身份模式下加载时会同步向 `pi.events` 发送显式版本化契约：

```ts
pi.events?.emit('percho:provider-activation:v1', {
  version: 1,
  id: 'string-ai',
  activate: (runtime: ModelRuntime) => {
    // 注册或复用共享原生 Provider，返回停用句柄
    return { deactivate: () => provider.deactivate() };
  },
});
```

- 宿主仅在受信任的用户级扩展发现阶段收集该事件，不执行未受信任工作区扩展工厂，也不创建隐藏会话。
- 卸载、禁用扩展或发生配置冲突重载时，宿主调用 `deactivate()` 使旧实例永久失效，防止残留在途请求写回过期模型目录。

### 3.2 冷启动激活补丁（`host-patch/percho-provider-startup/`）

- **适用宿主基线**：Percho 提交 `b56f2121782f78211e5e02b7fa1c8999feaddbf6`（Percho `0.6.6` / Pi SDK `1.4.0`）。
- **解决问题**：建立用户级扩展预激活、初始目录屏障、全量 Provider 刷新协调（避免局部刷新冲掉其他 Provider 的过滤条件）以及宿主关闭时的取消与停用回收。
- **校验与应用步骤**：详见 [host-patch/percho-provider-startup/README.md](../host-patch/percho-provider-startup/README.md)。应用前后须使用同目录下的 `verify.py` 校验 `manifest.json` 哈希。

### 3.3 换 Key 与端点变更自动确认补丁（`host-patch/percho-key-confirmation/`）

- **适用宿主基线**：Percho 提交 `0f2dc76a021c9cfb9e429ec18e89dba0c3edd4f1`（该基线已包含上述冷启动与刷新协调逻辑，**请勿重复套用** `percho-provider-startup` 补丁）。
- **解决问题**：在桌面设置页保存凭据、完成交互式登录、修改自定义 Provider 或切换网关端点后，立即清除旧身份快照并触发有界全量目录确认；隔离跨次修改的在途请求，防止并发本地面板读取覆盖确认结果或吞掉错误提示。移除凭据保持纯本地操作，不触发联网。
- **校验与应用步骤**（请在独立的干净宿主克隆目录 `<percho-dir>` 中执行）：

```sh
node host-patch/percho-key-confirmation/verify.mjs <percho-dir> base
git -C <percho-dir> apply --check host-patch/percho-key-confirmation/percho-key-confirmation.patch
git -C <percho-dir> apply host-patch/percho-key-confirmation/percho-key-confirmation.patch
node host-patch/percho-key-confirmation/verify.mjs <percho-dir> applied
```

应用完成后，在宿主仓库运行对应的后端与渲染进程测试，详细命令见 [host-patch/percho-key-confirmation/README.md](../host-patch/percho-key-confirmation/README.md)。

## 4. 本地隔离模拟演示环境

为方便开发者在没有真实 API Key、不全局安装 Pi、也不连接外部网络的前提下验证插件加载与工具调用链路，仓库提供了基于 `.runtime/` 独立副本的模拟演示脚本：

```sh
# 启动真实 TUI 交互演示（进入后输入 /demo-run）
npm run demo

# 运行同一独立 CLI 的非交互 RPC 冒烟验收
npm run demo:smoke
```

演示环境仅监听 `127.0.0.1` 随机端口并启用进程内网络护栏与命令白名单，每次运行在 `.runtime/demo/run-*` 下生成独立沙箱。详细操作说明见 [本地体验指南.md](本地体验指南.md)。