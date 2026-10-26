# Responses-only Provider 开发记录

## 范围与接口

只修改 `src/provider.ts`、`tests/provider.test.ts`、`tests/helpers/provider-fixture.ts` 和本记录；不改 config/catalog，不访问业务服务、真实凭据或 SSH，不发布或提交。

固定接口：`createStringAiProvider(config: StringAiConfig): StringAiProvider`，`StringAiProvider extends Provider<'openai-responses'>`，新增同步 `getStatus(): StringAiStatus`。

SDK 证据取自本地安装 `@earendil-works/pi-ai@1.4.0`：`dist/models.d.ts`、`dist/models.js`、`dist/auth/helpers.js`、`dist/api/lazy.js`、`dist/api/openai-responses.js`、`dist/utils/provider-retry.js`。仓库暂无 HEAD（`git rev-parse HEAD` 返回128），不伪造 commit。

- `envApiKeyAuth` 原生存储优先、环境回退，登录前后检查取消。
- `createProvider.fetchModels` 默认持久化/恢复目录，不适用于安全内存缓存；改用原生 `refreshModels(context)` 和 `context.publish({ update })`，不提交 `persist`。
- Models 先以存储凭据运行离线阶段，再解析环境凭据运行联网阶段；可用性过滤收到的是存储凭据，而非环境解析结果。
- Responses 原生 SDK 请求设置 `maxRetries: 0`，外层 `retryProviderRequest` 接收用户 maxRetries；薄包装必须强制0。原生 fetch 未禁重定向，薄包装需强制 `redirect: 'error'`。

## 验证基线

Node `v22.23.2`；`npm test` 实际51通过（config/catalog49、已有provider1、并行index1）。均使用本地测试夹具，不代表真实服务兼容。

## 逐行为 RED / GREEN

各轮RED均执行 `node --import tsx --test tests/provider.test.ts`，观察新增断言失败后再修改生产代码。各轮GREEN执行同一命令，再执行 `npm test`；已有SDK行为的回归首跑通过时不增加生产代码，明确记为回归而非伪造RED。以下按最近轮次在前排列，数量为当轮实际输出；其他成员并行新增测试会改变全量总数。


27. 注入fetch、超时、拒绝最终publish、无端点不联网四项回归均首跑通过（至39项）。有效端点状态 RED 39通过/1失败，configured改用最近publish的有效端点后 GREEN Provider40、全量92通过。

26. 配置快照：RED 34通过/1失败（调用者后续修改影响能力），构造时深拷贝配置后 GREEN Provider35、全量87通过。

25. 直接上下文刷新/认证交叉竞态：RED 33通过/1失败（旧环境解析覆盖新Key），上下文发布同时淘汰先前认证解析后 GREEN Provider34、全量86通过。

24. Models并发与单模型移除/重启不恢复回归首跑32项全通过。撤销后503状态 RED 32通过/1失败（错误标stale），独立记录目录是否仍被授权后 GREEN Provider33；不变更checkedAt历史成功时间。

23. context.baseUrl安全边界：RED 29通过/1失败（覆盖端点未验证），同样复用规范化/本地开关后 GREEN Provider30、全量82通过（并行测试数量增加）。

22. 工厂调用也需遵守回环HTTP开关：RED 28通过/1失败（缺失拒绝），复用normalizeBaseUrl后Provider29通过。全量及类型检查结果见最终验收。

21. 模型快照：RED 27通过/1失败（外部ID改写污染内部目录），返回深拷贝后 GREEN Provider28；并行修改期间全量79项中78通过/1失败，失败位于他人负责的config测试（重复模型ID新增用例），未越权改动。

20. 宿主对象复制：RED 26通过/1失败（引用判等拒绝合法副本），按provider/API/type/endpoint/精确ID过滤后 GREEN Provider27、全量77通过。

19. 发送前身份竞态：RED 25通过/1失败（onPayload等待期间换Key仍发送旧Key），在fetch边界再次检查身份后 GREEN Provider26、全量76通过。

18. 取消、断网/限流/无效目录脱敏、环境Key离线三个回归首跑均通过（至24项），未改生产代码。延迟publish竞态 RED 24通过/1失败（淘汰任务仍联网），返回实际应用状态后 GREEN Provider25、全量75通过。

17. SSE回归使用原生SDK已通过20项，无生产改动。认证头覆盖 RED 20通过/1失败（不同Key仍发送），拒绝model/options的Authorization覆盖后 GREEN Provider21、全量71通过。`npm run check` 前一轮已通过。

16. 推理入口身份隔离：RED 18通过/1失败（手持旧Model仍发请求），校验API/ID/端点/Key及已确认目录后 GREEN Provider19、全量69通过。

15. 重定向：RED 17通过/1失败（请求到达/capture），薄fetch包装强制redirect:error后 GREEN Provider18、全量68通过。

14. 禁止重试：RED 16通过/1失败（503产生3次POST），两种stream入口强制maxRetries=0后 GREEN Provider17、全量67通过。

13. 非HTTP transport：RED 15通过/1失败（原生忽略transport并发HTTP），在原生lazyStream薄边界拒绝auto/websocket/websocket-cached后 GREEN Provider16、全量66通过。

12. 状态快照：RED 14通过/1失败（嵌套错误被外部修改），返回独立状态副本后 GREEN Provider15、全量65通过。

11. 直接刷新与首次失败：RED 13通过/1失败（configured/错误不可见），通过 publish 绑定上下文凭据和错误身份后 GREEN Provider14、全量64通过；无已成功目录时不标stale。

10. 认证异步竞态：RED 12通过/1失败（迟到环境解析隐藏新目录），认证独立代次保护后 GREEN Provider13、全量63通过。

9. 换Key后迟到成功：RED 11通过/1失败（切回旧Key复活目录），认证身份变化递增代次后 GREEN Provider12、全量62通过。

8. publish拒绝提交回归首跑10通过（已有行为）；直接并发晚到覆盖 RED 10通过/1失败，增加本地代次并在原生 update 内再次检查后 GREEN Provider11、全量61通过。

7. 离线/端点隔离：RED 8通过/1失败（变更端点仍暴露旧目录），发布端点身份后 GREEN Provider9、全量59通过。offline不发请求；新实例不恢复存储目录。

6. 401/403撤销：RED 7通过/1失败（仍返回旧模型），撤销可用性后 GREEN Provider8、全量58通过。

5. stale与合法空：RED 6通过/1失败（stale未设置），分类错误仍抛出并通过 publish 标记后 GREEN Provider7、全量57通过；成功空目录清除旧模型和错误。

4. 换Key隔离：RED 5通过/1失败（旧模型仍可用），以最近解析Key绑定内存目录并实现两个原生 filter 后 GREEN Provider6、全量56通过；状态不暴露旧账号计数。

3. 原生环境回退/取消为已有 SDK 行为，新增回归测试首跑4通过，未改生产实现。动态发现新增后 RED 4通过/1失败（请求数0），实现精确交集与 publish 内存提交后 GREEN Provider 5通过、全量55通过。

2. 原生存储优先与状态：RED 2通过/1失败（configured=false），仅包装原生 resolve 记录解析状态后 GREEN Provider 3通过、全量53通过。

1. 初始状态：新增 `getStatus` 用例；`node --import tsx --test tests/provider.test.ts` RED 1通过/1失败（缺失方法），实现接口后 GREEN 2通过；`npm test` 52通过。

## 最终接口与状态语义

```ts
export interface StringAiStatus {
  configured: boolean;
  modelCount: number;
  unknownCount: number;
  stale: boolean;
  checkedAt?: number;
  lastError?: { code: string; status?: number };
}
export interface StringAiProvider extends Provider<'openai-responses'> {
  getStatus(): StringAiStatus;
}
export function createStringAiProvider(config: StringAiConfig): StringAiProvider;
```

- `configured`：有效端点存在且最近一次原生认证解析/刷新上下文具有Key，并不表示服务器已验证Key有效。这是 Provider 接口语义；当前 `/string-ai-status` 仅显示配置档案数和宿主可用模型数，未展示该快照的认证来源、stale、checkedAt 或错误分类。不要把接口能力当成命令已实现。
- `modelCount`：当前身份可用的精确交集数量；`unknownCount`：发现但未配置ModelProfile的ID数，不回显这些ID或名称。
- `checkedAt`：最后一次成功目录发布的Unix毫秒时间；错误/撤销不伪造新的成功时间。新账号/端点不继承旧时间。
- `stale`：本身份已确认且未撤销的内存目录因最新刷新失败而保留。401/403立即清空可用目录，随后网络错误也不能复活stale授权。
- `lastError`：仅分类和可选HTTP状态，不含Key、URL、请求/响应正文或原始异常。返回状态与模型均为独立快照。
- `refreshModels`分类失败抛出 `CatalogError`，原生 `Models.refresh()` 按SDK契约收集进 `errors`。取消/迟到/被拒绝publication不覆盖已有状态。

## 边界与明确限制

- 只支持HTTP/SSE Responses；`auto` 固定选择 SSE，显式 WebSocket 仍拒绝；不支持OAuth、后台/延迟任务、图像生成或跨协议/模型/Key自动回退。输入图像等能力仅来自用户完整ModelProfile，不从ID猜测。
- 目录仅在Provider实例内存保存：不读取 `context.stored`，不向 `context.publish` 提供 `persist`，不会持久化授权模型清单。**重启后离线不能恢复可用目录**，需重新联网发现。`allowNetwork:false` 无论是否force都不得联网。
- 推理必须先在相同Key/端点完成发现；新Key、未知ID、移除ID、外部端点及Authorization头覆盖不能绕过检查。`maxRetries`无条件设0；fetch强制 `redirect:'error'`，包括同源重定向。已发送的HTTP请求不能撤回已发生的计费。
- 自定义fetch属于受信宿主注入；包装传递重定向禁止选项，无法约束恶意fetch忽略选项、自行重试或改写请求。宿主 agent 自动重试以及用户主动重试均不在Provider内部控制范围；本机 Pi 1.4.0 默认开启 agent 重试，集成夹具显式关闭，不能宣称全局防重复计费。
- `getStatus()`不主动读凭据存储/环境，故调用方必须先经原生认证接口刷新观察；离线发现不执行任何环境探测或网络请求。凭据实际删除但尚未经宿主解析时，同步状态可能仍反映上次观察。
- 当前不设TTL，每次允许网络的刷新都会重新检查；没有跨账号持久化缓存、ETag或增量恢复。
- 测试仅真实回环HTTP和受控fetch，使用内存CredentialStore/AuthContext；未访问业务服务、真实凭据或真实用户配置，没有真实服务能力/工具/计费兼容性保证。

## 最终验证

- `node --import tsx --test tests/provider.test.ts`：退出码0，40项，40通过、0失败、0取消、0跳过。
- `npm test`：退出码0，92项，92通过、0失败、0取消、0跳过。
- `npm run check`：退出码0。
- `node node_modules/@biomejs/biome/bin/biome format --indent-style=space --indent-width=2 --line-width=100 --javascript-formatter-quote-style=single src/provider.ts tests/provider.test.ts tests/helpers/provider-fixture.ts`：退出码0。

最后仅格式化允许的三个TypeScript文件并整理中文记录。Biome初次使用错误参数 `--quote-style` 返回1且未写文件；查询本地help后改用 `--javascript-formatter-quote-style=single`，格式化、只读检查和TypeScript检查均通过。全量期间一次他人config重复ID用例RED被如实记录，后续由该成员修复后全量转绿；没有修改其文件。仓库尚无提交，未执行git提交/推送或npm发布。


