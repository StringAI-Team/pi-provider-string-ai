# Percho 用户级 Provider 冷启动补丁

## 交付范围

- 对应插件 `0.1.0-beta.10`；此目录不随 npm 包分发，需与同版插件源码仓库一起交付。
- 唯一宿主基线：`b56f2121782f78211e5e02b7fa1c8999feaddbf6`（Percho desktop manifest 0.6.6，Pi SDK 1.4.0）。不是对任意 upstream/tag 的通用补丁。
- [补丁](percho-provider-startup.patch) 包含 8 个文件：新增 provider-startup/model-refresh 与 model-refresh 测试，以及 Backend、SettingsService、packages-admin 测试、renderer catalog 和 settings-catalog 测试改动。
- [清单](manifest.json) 给出基线、源字节、应用后字节和 LF 规范化 SHA-256。[校验器](verify.py) 只读验证；仅接受 CRLF→LF，不忽略其他差异。
- 不携带 `node_modules`、凭据、auth、会话、raw 审计证据或旧 SDK 通用刷新 FIFO。基线已有 patch-package 文件必须保留；本补丁不修改它。未修补 Pi 的 SEC-01 不由本交付解决。

## 应用（宿主维护者）

使用独立干净克隆，先保全用户工作区；不要 stash/reset/强制覆盖原工作区。`PERCHO_SOURCE` 是能提供该固定 commit 的仓库路径或 URL；不要把某个同名 tag 当作等价基线。需要 Git、Node >=22.19、npm 与 Python 3.11+。

以下为 Git Bash/POSIX shell 示例；Windows 传给 Python/Node/Git 的绝对路径使用 `C:/...`，不要传 `/c/...`。变量按自己的目录设置，不包含真实 Key：

```sh
PLUGIN="<插件源码的绝对路径>"
PATCH_DIR="$PLUGIN/host-patch/percho-provider-startup"
PERCHO_SOURCE="<提供固定commit的Percho仓库>"
PERCHO="<新的独立宿主目录>"
git clone --no-checkout "$PERCHO_SOURCE" "$PERCHO"
git -C "$PERCHO" -c core.autocrlf=false checkout --detach b56f2121782f78211e5e02b7fa1c8999feaddbf6
git -C "$PERCHO" status --porcelain
python "$PATCH_DIR/verify.py" "$PERCHO" --state base
git -C "$PERCHO" -c core.autocrlf=false apply --check "$PATCH_DIR/percho-provider-startup.patch"
git -C "$PERCHO" -c core.autocrlf=false apply "$PATCH_DIR/percho-provider-startup.patch"
python "$PATCH_DIR/verify.py" "$PERCHO" --state applied
```

`status` 必须为空，任何校验或 apply 失败就停止，不使用 `--reject`/忽略空白强行套用。Git for Windows 的系统 `core.autocrlf=true` 也会影响 `git archive` 的输出；需要 `git -c core.autocrlf=false archive <commit>` 才得到与 blob 相同的 LF 快照。不要仅在 apply 时禁用转换而给它输入 CRLF archive。

在新宿主目录按基线锁文件安装依赖并执行其已有 postinstall/patch-package（`npm ci`；需要依赖网络，Electron 安装也可能联网），不要将本补丁直接写进已安装 SDK。交付验证复用了已审查的本地依赖，不等于已完成公网干净安装或 Electron 安装器验收。

```sh
cd "$PERCHO"
npm ci
npm run typecheck --workspace packages/backend
npm run test --workspace packages/backend -- test/model-refresh.test.ts test/packages-admin.test.ts
npm run test --workspace packages/desktop -- src/renderer/src/stores/settings-catalog.test.ts
```

## 实际候选包验收

安装插件仓库锁定的开发依赖后，使用**真实 npm pack 的解包目录**，不是 `src` 入口。npm 白名单仍为 manifest、README、CHANGELOG 和 9 个源码文件，不含本目录、测试或未完成 launcher。

```sh
cd "$PLUGIN"
npm ci --ignore-scripts
npm run check
npm run lint
npm pack --ignore-scripts --offline --json --pack-destination "<候选产物目录>"
python scripts/verify-release-tar.py "<候选产物目录>/pi-provider-string-ai-0.1.0-beta.10.tgz" --extract "<新的不存在的解包目录>"
export TMPDIR="<已创建的本任务临时目录绝对路径>"
export TEST_PERCHO="$PERCHO"
export TEST_PACKAGE="<真实候选包解包后的package绝对路径>"
export TEST_EVIDENCE="<本地日志目录绝对路径>"
python tests/integration/run-percho-startup.py candidate "$TEST_PACKAGE"
python tests/integration/run-percho-blockers.py
```

runner 从自身路径解析插件仓库；`TEST_PERCHO` 默认是插件同级 `percho-string-ai-startup`，`TEST_PACKAGE` 默认源码仓库（正式验包必须覆盖），`TMPDIR` 必填且需已创建；日志默认留在各自 sandbox，可通过 `TEST_EVIDENCE` 指定 startup/check 的日志目录。使用白名单环境、合成 Key、独立 HOME/agent/tmp 和先行回环网络护栏；这不是 OS 沙箱。不要归档测试产生的 auth 或完整会话。

## 激活契约与边界

插件 emit `percho:provider-activation:v1`，不是 SDK startup hook。宿主只发现用户级扩展，不运行未信任项目 factory；注册一次共享实例并等待目录后才允许初始模型查询，无隐藏会话。安装完成后同步刷新选择器。

启动执行全 Provider 刷新，保留其他 Provider 的过滤。HostModelRefresh 只协调宿主拥有的刷新，不把 SDK 通用 ModelRuntime 改为 FIFO；第三方直接 SDK 调用不受该队列保证。503 输出警告并保留工作台，普通本地读不偷偷重试，显式刷新仍会报告失败。撤销/冲突采用失败关闭且要求重启；shutdown 先取消/撤销再 join 启动/重载，任意不返回的 factory 可能导致无界等待。

旧宿主只安装 npm 无法获得零会话冷启动；插件和补丁必须一起部署。本补丁不会自动安装或修改已安装客户端。完整 Electron 键鼠、安装器、真实账户与生产服务不在验收范围。

## 验收状态（不等于全量全绿）

独立复审为 PASS_SCOPED，绑定这组产品字节及四项阻断。发布候选重跑：实际包 startup 成功、blockers 5/5；在固定基线干净快照应用补丁后两项同样成功；8 个补丁文件 LF 规范化全等，其中 6 个与受审工作区逐字节相同，另外 2 个仅换行不同。依赖复用本地审查树，没有宣称独立 npm 安装。

相关回归插件 303/299/4、宿主 66/57/9（总数/通过/失败），失败名称与独立复审逐项一致；renderer 52/52。插件 check/lint、宿主 backend typecheck 和 8 文件 lint 通过。历史全量 29 失败 / 2 跳过仍保留；本轮未跑全量，不以专项数据替代全量。

本地 `npm run verify:package` 仍因未跟踪 launcher 与其“全部 src 都必须入包”的旧假设失败；本次不扩大 npm 白名单或修改该断言。候选使用独立精确白名单验字节和上述真实包 runner，不能将旧脚本写成通过。

原始本地审查记录不随 Git/npm 交付；本目录只有可重建补丁、哈希清单、只读校验器和应用说明。
