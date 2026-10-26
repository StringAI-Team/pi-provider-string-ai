// 仅集成测试使用：端口由白名单子进程环境注入，不修改正式宿主。
import { allowFixturePort } from './network-guard.mjs';
const port = Number(process.env.STRING_AI_TEST_PORT);
if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error('测试端口无效');
allowFixturePort(port);
