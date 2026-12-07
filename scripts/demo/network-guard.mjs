// 进程内防误连护栏，不是操作系统沙箱。
import net from 'node:net';
import tls from 'node:tls';
import dgram from 'node:dgram';
import dns from 'node:dns';
import { appendFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

export const blockedConnections = [];
export const fetchActions = [];
const port = Number(process.env.LOCAL_DEMO_PORT);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('LOCAL_DEMO_NETWORK_DENIED: invalid port');
function record(event) {
  if (process.env.LOCAL_DEMO_NETWORK_LOG) appendFileSync(process.env.LOCAL_DEMO_NETWORK_LOG, JSON.stringify(event) + '\n');
}
function deny() {
  blockedConnections.push('nonfixture destination');
  record({ type: 'blocked', reason: 'nonfixture destination' });
  throw new Error('LOCAL_DEMO_NETWORK_DENIED: only this demo loopback port is allowed');
}
function destination(host, target) {
  if (host !== '127.0.0.1' || Number(target) !== port) deny();
}
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const normalized = Array.isArray(args[0]) ? args[0] : args;
  const first = normalized[0];
  const options = typeof first === 'object' && first !== null ? first : undefined;
  destination(options?.host ?? (typeof normalized[1] === 'string' ? normalized[1] : undefined), options?.port ?? first);
  record({ type: 'connect', host: '127.0.0.1', port });
  return connect.apply(this, args);
};
tls.connect = deny;
dgram.createSocket = deny;
for (const name of ['lookup', 'resolve', 'resolve4', 'resolve6', 'reverse']) {
  dns[name] = deny;
  if (dns.promises?.[name]) dns.promises[name] = async () => deny();
}
const nativeFetch = globalThis.fetch;
globalThis.fetch = async function (input, init) {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.protocol !== 'http:' || url.username || url.password) deny();
  destination(url.hostname, url.port);
  const action = { type: 'fetch', method: init?.method ?? (input instanceof Request ? input.method : 'GET'), path: url.pathname };
  fetchActions.push(action); record(action);
  return nativeFetch(input, { ...init, redirect: 'error' });
};
syncBuiltinESMExports();
