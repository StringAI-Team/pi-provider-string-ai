import { sha256 } from './admission.mjs';

// 只写入本次 demo 的新宿主副本；不加入通用 admission 补丁或其 ownership。
const allowed = '/^\\/(?:demo-run|demo-help|demo|string-ai-status|model|new|exit)(?: [^\\r\\n]*)?$/';
const denied = `(text.startsWith("!")||(text.startsWith("/")&&!${allowed}.test(text)))`;
const notice = '本地模拟拒绝此原生命令或外部程序入口；仅允许 /demo-run、/demo-help、/string-ai-status、/model、/new、/exit。';
const direct = 'dist/modes/interactive/interactive-mode.js';
const bundle = 'dist/bundle/chunks/chunk-MM3LKT73.js';
export const demoPatchPaths = [direct, bundle];
const expected = {
  [direct]: '633000038a8a9c60111fc9b32481c4015285fe530685277068bc5ed74f77dafa',
  // 已应用原有准入补丁的确切字节，不绕过或改写通用 runtime 的哈希。
  [bundle]: 'f7df065463b01bdc79f58695ce74b2b8dbca0c2dce7f73a2115419883994a4f1',
};
export function patchDemoHostFile(path, bytes, version) {
  if (version !== '1.4.0') throw new Error('Unsupported demo host version');
  if (!expected[path] || sha256(bytes) !== expected[path]) throw new Error(`Demo host hash mismatch: ${path}`);
  let text = bytes.toString('utf8');
  const replace = (before, after) => {
    if (text.split(before).length !== 2) throw new Error(`Demo patch anchor is not unique: ${path}`);
    text = text.replace(before, after);
  };
  const reject = `this.showWarning(${JSON.stringify(notice)});return;`;
  if (path === direct) {
    const anchor = '            // Handle commands\n';
    replace(anchor, `            if (${denied}) { this.editor.setText(""); ${reject} }\n${anchor}`);
    for (const signature of ['async handleOpenExternalEditor() {', 'async handleCopyCommand(options = {}) {', 'async handleClipboardPaste() {', 'async handleRightClickPaste() {', 'async handleBashCommand(command, excludeFromContext = false) {', 'showSessionSelector() {', 'handleDebugCommand() {'])
      replace(signature, signature + '\n        ' + reject);
  } else {
    const anchor = 'setupEditorSubmitHandler(){this.defaultEditor.onSubmit=async text=>{if(text=text.trim(),!!text){';
    replace(anchor, anchor + `if(${denied}){this.editor.setText("");${reject}}`);
    // 这些快捷键不经过 onSubmit，必须在副作用之前独立拒绝。
    for (const signature of ['async handleCopyCommand(options={}){', 'async handleClipboardPaste(){', 'async handleRightClickPaste(){', 'async handleBashCommand(command,excludeFromContext=!1){', 'showSessionSelector(){', 'handleDebugCommand(){'])
      replace(signature, signature + reject);
    // bundle 含扩展编辑器与交互模式两个同名方法，仅定位交互模式。
    replace('async handleOpenExternalEditor(){let editorCmd=this.settingsManager.getExternalEditorCommand()', 'async handleOpenExternalEditor(){' + reject + 'let editorCmd=this.settingsManager.getExternalEditorCommand()');
    const rpc = 'let handleCommand=async command=>{let id=command.id;';
    const types = ['prompt', 'abort', 'new_session', 'get_state', 'get_messages', 'get_commands', 'get_available_models', 'set_model'];
    replace(rpc, rpc + `if(!${JSON.stringify(types)}.includes(command.type))return error(id,command.type,${JSON.stringify(notice)});if(command.type==="prompt"){let text=String(command.message??"").trim();if(text.startsWith("/")&&!${allowed}.test(text))return error(id,command.type,${JSON.stringify(notice)})}`);
  }
  return Buffer.from(text, 'utf8');
}
