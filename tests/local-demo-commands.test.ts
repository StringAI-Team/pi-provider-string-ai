import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
const ownRoot = resolve(import.meta.dirname, '..');
const repo = /[\\/]\.runtime[\\/]pi-local[\\/]workspace$/.test(ownRoot) ? resolve(ownRoot, '../../..') : ownRoot;
const file = 'dist/modes/interactive/interactive-mode.js';
const original = readFileSync(join(repo, 'node_modules/@earendil-works/pi-coding-agent', file));

test('demo guard runs before real native command dispatch and fails closed on drift', async () => {
  const { patchDemoHostFile } = await import('../host-patch/demo-commands.mjs' as string);
  const patched = patchDemoHostFile(file, original, '1.4.0').toString('utf8');
  assert.throws(() => patchDemoHostFile(file, Buffer.concat([original, Buffer.from(' ')]), '1.4.0'), /hash/);
  assert.throws(() => patchDemoHostFile(file, original, 'other'), /version/);
  const start = patched.indexOf('    setupEditorSubmitHandler() {');
  const end = patched.indexOf('    subscribeToAgent()', start);
  const setup = new Function('return ({' + patched.slice(start, end) + '}).setupEditorSubmitHandler')();
  const blocked: string[] = [], native: string[] = [], prompts: string[] = [];
  const ui: any = { defaultEditor: {}, editor: { setText() {}, addToHistory() {} }, showWarning(s: string) { blocked.push(s); },
    session: { isCompacting: false, isStreaming: false }, flushPendingBashComponents() {}, onInputCallback(s: string) { prompts.push(s); },
    showSelector() { throw new Error('forbidden native session import'); },
    handleModelCommand: async () => native.push('model'), handleClearCommand: async () => native.push('new') };
  for (const method of ['handleExportCommand','handleShareCommand','handleImportCommand','handleBashCommand','handleCopyCommand','handleBugCommand','handleDebugCommand','handleLoginCommand','handleReloadCommand','showSessionSelector','showSettingsSelector']) ui[method] = () => { throw new Error('forbidden native dispatch: ' + method); };
  setup.call(ui);
  for (const command of ['/export ../outside.jsonl', '/share', '/import ../other.jsonl', '!whoami', '!!whoami', '/copy', '/bug', '/debug', '/login', '/reload', '/resume', '/settings', '/unknown', '/model\n/share']) await ui.defaultEditor.onSubmit(command);
  assert.equal(blocked.length, 14);
  for (const command of ['/model', '/new', '/demo-run', '/demo-help', '/string-ai-status', '/exit', '你好']) await ui.defaultEditor.onSubmit(command);
  assert.deepEqual(native, ['model', 'new']);
  assert.deepEqual(prompts, ['/demo-run', '/demo-help', '/string-ai-status', '/exit', '你好']);
  for (const method of ['handleOpenExternalEditor', 'handleCopyCommand', 'handleClipboardPaste', 'handleRightClickPaste', 'handleBashCommand', 'showSessionSelector', 'handleDebugCommand']) {
    const prefix = ['showSessionSelector', 'handleDebugCommand'].includes(method) ? '    ' : '    async ';
    const begin = patched.indexOf(prefix + method + '(');
    const finish = patched.indexOf('\n    }', begin) + '\n    }'.length;
    const fn = new Function('return ({' + patched.slice(begin, finish) + '}).' + method)();
    await fn.call(ui, 'anything');
  }
  assert.equal(blocked.length, 21, 'keyboard/native side entrances must be guarded too');
});
