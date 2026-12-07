// 测试专用默认拒绝网络护栏，不是操作系统沙箱。
import net from 'node:net';
import tls from 'node:tls';
import { resolve, sep } from 'node:path';
import { syncBuiltinESMExports } from 'node:module';

export const blockedConnections = [];
export const fetchActions = [];
let allowedPort;
export function allowFixturePort(port) {
  if (allowedPort !== undefined) throw new Error('Fixture port already assigned');
  allowedPort = Number(port);
}
function deny(label) {
  blockedConnections.push(label);
  throw new Error(`INTEGRATION_NETWORK_DENIED: ${label}`);
}
function assertDestination(host, port) {
  if (host !== '127.0.0.1' || Number(port) !== allowedPort || !allowedPort)
    deny(`${host ?? '(unspecified)'}:${port ?? '(unspecified)'}`);
}
const socketConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const normalized = Array.isArray(args[0]) ? args[0] : args;
  const first = normalized[0];
  const options = typeof first === 'object' && first !== null ? first : undefined;
  if (options && options.path && !options.port && !options.host) {
    // Node 工具可能使用本地 IPC，它不是 HTTP 目标。
    const ipcPath = String(options.path).replace(/^\\\\[.?]\\pipe\\/i, '');
    const temporaryRoot = process.env.TMPDIR;
    if (temporaryRoot && resolve(ipcPath).startsWith(resolve(temporaryRoot) + sep))
      return socketConnect.apply(this, args);
  }
  assertDestination(options?.host ?? (typeof normalized[1] === 'string' ? normalized[1] : undefined),
    options?.port ?? first);
  return socketConnect.apply(this, args);
};
tls.connect = function () { return deny('TLS is not allowed in this fixture'); };
const nativeFetch = globalThis.fetch;
globalThis.fetch = async function (input, init) {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.protocol !== 'http:') deny(`${url.protocol}//${url.hostname}`);
  assertDestination(url.hostname, url.port);
  fetchActions.push({ method: init?.method ?? (input instanceof Request ? input.method : 'GET'), path: url.pathname });
  return nativeFetch(input, init);
};
syncBuiltinESMExports();
