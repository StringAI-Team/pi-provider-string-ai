# 0.1.0 正式版发布

## 发布结果

`pi-provider-string-ai@0.1.0` 已完成 npm 正式版发布，发布后核验结果如下：

| 项目 | 结果 |
| --- | --- |
| npm registry 发布时间（UTC） | `2026-12-07T05:15:06.488Z` |
| 正式版标签 `latest` | `0.1.0` |
| 历史预发布标签 `beta` | `0.1.0-beta.13` |
| 发布文件数量 | 21 |
| registry 完整性摘要 | 与本地验收包一致 |
| 线上 tarball 下载核验 | 与本地验收包逐字节一致 |

发布包 SHA-256：

```text
5bf8fcbeac632974b7b804906f603760c72aa01495b18f9a8db0a3c8e1a075ee
```

npm `dist.integrity`：

```text
sha512-OKbXMby5VtNKCCHgdp4g7sXbUoS0p+GyPn7KrOR+lX+CQAZMfbBjedT+YREENICndm04lepwBJDn2NVBJTu4Nw==
```

上述摘要对应实际发布的 tarball。发布后的仓库文档同步不会改写已发布包内的 README 或 CHANGELOG；重新打包当前仓库会产生不同摘要，不能用它替代原始发布证据。

## 版本与范围

`0.1.0` 基于已发布的 `0.1.0-beta.13` 定版，保留插件运行时、模型档案、配置格式和 21 个文件的 npm 发布白名单。正式版调整版本元数据、发布渠道和文档，不加入实验性独立启动器或宿主补丁。

- `package.json`、`package-lock.json` 及锁文件根包版本均为 `0.1.0`。
- `publishConfig.tag` 为 `latest`，本次发布后默认安装已解析到 `0.1.0`。
- 已发布的 `0.1.0-beta.13` 保留原版本号；不删除历史版本，也不通过移动标签伪装成新的版本号。
- `0.1.0` 不含预发布后缀，但仍处于 `0.x` 开发阶段，不表示已经做出 `1.0` 的 API 稳定性承诺。

## 发布验证

按 [贡献指南](../CONTRIBUTING.md) 配置测试临时目录和依赖，Windows 集成测试需要可在 `PATH` 找到的 Git Bash。

```sh
npm run check
npm run lint
python scripts/validate-docs.py
npm run verify:package
```

`verify:package` 会生成实际 tarball，核对源码字节和文件范围，并使用解包产物执行宿主、多协议和命名 Key 回归。记录其输出的 `archivePath`，进一步执行：

```sh
python scripts/verify-release-tar.py <archivePath>
```

原版 Pi 1.4.0 的 `models.json` 组合器存在已记录的 SEC-01 宿主限制，详见 [宿主集成指南](host-integration.md)。不能将未修补宿主的完整单元测试描述为全通过。实验性启动器测试也不属于本次 21 文件插件发布范围。

本次发布通过类型检查、Lint、文档校验及其回归测试、tarball 白名单与源码字节校验、发布 dry-run；解包产物通过 4 组宿主工具闭环、21 组多协议场景、2 组目录与凭据切换场景，以及 Windows DPAPI 命名 Key 集成测试。

## 线上核验

```sh
npm view pi-provider-string-ai@0.1.0 version dist.integrity --json --registry=https://registry.npmjs.org/
npm view pi-provider-string-ai dist-tags --json --registry=https://registry.npmjs.org/
```

本次核验已确认版本为 `0.1.0`、完整性摘要与上文一致、`latest` 指向 `0.1.0`。后续正式版本发布时，`latest` 可以继续前移，固定版本的完整性摘要应保持不变。

## 后续版本发布

`0.1.0` 已存在，不得重发或覆盖。后续版本需递增版本号，同步锁文件、CHANGELOG 和安装文档，并重新执行上述验证。

先检查身份与已发布版本，确认目标新版本不存在，再发布已验收的同一 tarball：

```sh
npm whoami --registry=https://registry.npmjs.org/
npm view pi-provider-string-ai dist-tags versions --json --registry=https://registry.npmjs.org/
npm publish <archivePath> --access public --tag latest --registry=https://registry.npmjs.org/
npm view pi-provider-string-ai@<newVersion> version dist.integrity --json --registry=https://registry.npmjs.org/
npm view pi-provider-string-ai dist-tags --json --registry=https://registry.npmjs.org/
```

将 `<archivePath>` 和 `<newVersion>` 替换为本次验收产物路径和目标新版本。若身份校验返回 `E401` / `ENEEDAUTH`，使用有效的 npm 登录或发布凭据；不要将 token、密码或一次性验证码写入文档或提交到仓库。

npm 可能先接受上传再异步处理，命令成功退出并不等于公开目录已更新。需等待目标版本可查询、`latest` 指向目标版本，并核对线上包与本地验收包一致，才能记录发布完成。

## 开源状态

源码已迁移至公开仓库 [StringAI-Team/pi-provider-string-ai](https://github.com/StringAI-Team/pi-provider-string-ai)，采用目标仓库既有的 [MIT 许可证](../LICENSE)，保留公司版权声明。

当前 `package.json` 和锁文件的许可证为 `MIT`，仓库、主页和问题反馈地址均指向 `StringAI-Team`。打包白名单及校验脚本已同步纳入 `LICENSE`，当前打包共 22 个文件。

本页上方记录的 npm `0.1.0` 仍是迁移前发布的 21 文件产物，原元数据中的仓库地址与 `UNLICENSED` 不会被源码迁移改写。不要重发 `0.1.0`；新的 npm 元数据和许可证文件需随后续新版本发布。本次迁移未发布新 npm 版本。

迁移通过合并两边 Git 历史完成，保留原仓库主分支历史和目标仓库既有 README、MIT 提交。旧 Issue、PR 等 GitHub 页面记录保留在原仓库，不视为已迁移到新仓库。
