import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { originalSource } from './runtime.mjs';
export { originalSource };
export const repairedSource = "exports.greet = (name) => '你好，' + name + ' 👋';\n";
export const testSource = `const assert = require('node:assert/strict');
const { test } = require('node:test');
const { writeFileSync } = require('node:fs');
const { greet } = require('./greet.cjs');
test('中文与emoji问候', () => {
  assert.equal(greet('Pi'), '你好，Pi 👋');
  writeFileSync('test-artifact.json', JSON.stringify({ passed: true, message: greet('Pi') }));
});
`;
const node = process.execPath.replaceAll('\\', '/');
if (/["$`\n\r]/.test(node)) throw new Error('不支持带 shell 元字符的 Node 路径');
export const testCommand = `"${node}" --test --test-reporter=tap greet.test.cjs`;
export const editInput = { path: 'greet.cjs', edits: [{ oldText: originalSource.trimEnd(), newText: repairedSource.trimEnd() }] };
export const plan = [
  { name: 'read', args: { path: 'greet.cjs' } },
  { name: 'edit', args: editInput },
  { name: 'write', args: { path: 'greet.test.cjs', content: testSource } },
  { name: 'bash', args: { command: testCommand, timeout: 20 } },
];

export function createToolGuard(work) {
  const root = realpathSync(work);
  function safeFile(name, missing = false) {
    if (!['greet.cjs', 'greet.test.cjs', 'test-artifact.json'].includes(name)) throw new Error('文件不在白名单');
    if (lstatSync(work).isSymbolicLink() || realpathSync(work) !== root) throw new Error('工作目录变化');
    let ancestor = resolve(work);
    while (dirname(ancestor) !== ancestor) {
      if (lstatSync(ancestor).isSymbolicLink()) throw new Error('父目录是符号链接');
      ancestor = dirname(ancestor);
    }
    const file = join(root, name);
    let stat;
    try { stat = lstatSync(file); } catch (error) { if (missing && error.code === 'ENOENT') return file; throw error; }
    if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== 1 || dirname(realpathSync(file)) !== root) throw new Error('拒绝链接或非普通文件');
    return file;
  }
  return (tool, input) => {
    try {
      if (tool === 'read') {
        if (input.path !== 'greet.cjs') throw new Error('只读示例源码');
        safeFile(input.path);
      } else if (tool === 'edit') {
        if (JSON.stringify(input) !== JSON.stringify(editInput)) throw new Error('只允许固定修复');
        safeFile(input.path);
      } else if (tool === 'write') {
        if (input.path !== 'greet.test.cjs' || input.content !== testSource || Object.keys(input).some((key) => !['path', 'content'].includes(key))) throw new Error('只允许固定测试');
        safeFile(input.path, true);
      } else if (tool === 'bash') {
        if (input.command !== testCommand || input.timeout !== 20 || Object.keys(input).some((key) => !['command', 'timeout'].includes(key))) throw new Error('只允许固定 node 测试命令');
        if (readFileSync(safeFile('greet.cjs'), 'utf8') !== repairedSource || readFileSync(safeFile('greet.test.cjs'), 'utf8') !== testSource) throw new Error('测试文件被修改');
        safeFile('test-artifact.json', true);
      } else throw new Error('工具不在白名单');
      return undefined;
    } catch { return '本地模拟安全限制：拒绝此工具请求；只能操作本次 work 中的固定示例。'; }
  };
}
