import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
const repo = resolve(import.meta.dirname, '..');

for (const fault of ['failed', 'missing', 'aborted']) test(`real CLI rejects complete expected text followed by ${fault}`, { timeout: 120000 }, async () => {
  const evidence = mkdtempSync(join(tmpdir(), 'demo-stream-failed-'));
  const probe = join(evidence, 'fault.mjs');
  writeFileSync(probe, `const fault = ${JSON.stringify(fault)};
` + String.raw`import http from 'node:http';
import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
let cli;
const spawn = cp.spawn;
cp.spawn = function(...args) { cli = spawn.apply(this, args); console.error('DEMO_CHILD_PID=' + cli.pid); return cli; };
syncBuiltinESMExports();
const end = http.ServerResponse.prototype.end;
http.ServerResponse.prototype.end = function(...args) { if (this.__hold) return this; return end.apply(this, args); };
const original = http.ServerResponse.prototype.write;
http.ServerResponse.prototype.write = function(chunk, ...args) {
  this.__faultBuffer = Buffer.concat([this.__faultBuffer ?? Buffer.alloc(0), Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)]);
  if (!this.__faultBuffer.toString('utf8').endsWith('\n\n')) return true;
  let data = this.__faultBuffer.toString('utf8'); this.__faultBuffer = Buffer.alloc(0);
  const line = data.split('\n').find(x => x.startsWith('data: '));
  if (line) {
    const event = JSON.parse(line.slice(6));
    if (event.type === 'response.completed' && event.response.output?.[0]?.content?.[0]?.text?.startsWith('本地模拟演示完成')) {
      console.error('DEMO_FINAL_FAULT_INJECTED');
      if (fault === 'missing') return true;
      if (fault === 'aborted') {
        this.__hold = true;
        setTimeout(() => cli.stdin.write(JSON.stringify({ id: 'fixture-abort', type: 'abort' }) + '\n'), 100);
        return true;
      }
      data = 'event: response.failed\ndata: ' + JSON.stringify({ type: 'response.failed', sequence_number: event.sequence_number, response: { ...event.response, status: 'failed', error: { code: 'fixture_failure', message: 'DEMO_EXPECTED_STREAM_FAILURE' } } }) + '\n\n';
      console.error('DEMO_FINAL_FAULT_INJECTED');
    }
  }
  return original.call(this, Buffer.from(data), ...args);
};`);
  const child = spawn(process.execPath, ['--import', pathToFileURL(probe).href, 'scripts/local-demo.mjs', '--smoke'], { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', s => { output += s; });
  child.stderr.setEncoding('utf8').on('data', s => { output += s; });
  const timeout = setTimeout(() => child.kill(), 110000);
  const code = await new Promise((done, fail) => { child.once('close', done); child.once('error', fail); }).finally(() => clearTimeout(timeout));
  writeFileSync(join(evidence, 'output.txt'), output);
  console.log('STREAM_FAILURE_EVIDENCE=' + evidence);
  assert.match(output, /DEMO_FINAL_FAULT_INJECTED/);
  const work = output.match(/成果保留：([^\r\n]+)/)?.[1];
  assert.ok(work, output);
  const root = resolve(work, '..');
  const events = JSON.parse(readFileSync(join(root, 'rpc-events.json'), 'utf8'));
  const { finalText } = await import('../scripts/demo/model.mjs' as string);
  const failed = events.filter((e: any) => e.type === 'message_end' && e.message?.role === 'assistant' && ['error', 'aborted'].includes(e.message.stopReason));
  assert.ok(failed.some((e: any) => e.message.content.filter((c: any) => c.type === 'text').map((c: any) => c.text).join('') === finalText), 'fault must reach the real provider after ALL exact expected text');
  assert.equal(code, 1, 'failed assistant must not exit successfully: ' + output);
  assert.equal(existsSync(join(root, 'report.json')), false, 'no success report after stream failure');
  const pid = Number(output.match(/DEMO_CHILD_PID=(\d+)/)?.[1]);
  assert.ok(pid > 0); assert.throws(() => process.kill(pid, 0), 'CLI must be gone after a failed smoke');
  const network = readFileSync(join(root, 'network.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const port = network.find((e: any) => e.type === 'connect').port;
  await assert.rejects(fetch(`http://127.0.0.1:${port}/v1/models`), 'listener must close after failure');
  if (fault === 'aborted') assert.ok(failed.some((e: any) => e.message.stopReason === 'aborted'));

});
