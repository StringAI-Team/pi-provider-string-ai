import net from 'node:net';
import tls from 'node:tls';
import { syncBuiltinESMExports } from 'node:module';
function check(host) {
 if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host)) throw new Error('SUITE_NETWORK_DENIED');
}
const connect=net.Socket.prototype.connect;
net.Socket.prototype.connect=function(...args) {
 const values=Array.isArray(args[0])?args[0]:args;
 const first=values[0];
 if(first && typeof first==='object' && first.path && !first.port) return connect.apply(this,args);
 check(first && typeof first==='object' ? (first.host ?? 'localhost') : (typeof values[1]==='string'?values[1]:'localhost'));
 return connect.apply(this,args);
};
const fetch=globalThis.fetch;
globalThis.fetch=async function(input,init) {check(new URL(input instanceof Request?input.url:String(input)).hostname);return fetch(input,init);};
tls.connect=()=>{throw new Error('SUITE_NETWORK_DENIED');};
syncBuiltinESMExports();
await import('node:assert/strict').then(async ({default:assert})=>assert.rejects(globalThis.fetch('https://example.invalid'),/SUITE_NETWORK_DENIED/));
