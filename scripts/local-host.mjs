import { lstatSync, fstatSync, realpathSync, readdirSync, readFileSync, mkdirSync, writeFileSync, symlinkSync, openSync, closeSync, unlinkSync, renameSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hostVersion, manifestSha256, patchHostFile, patches, sha256 } from '../host-patch/admission.mjs';

const ownRoot = resolve(fileURLToPath(new URL('../', import.meta.url)));
// 副本中的脚本仍刷新原项目的同一工作区，不递归创建嵌套运行时。
const projectRoot = ownRoot.endsWith(`${sep}.runtime${sep}pi-local${sep}workspace`) ? resolve(ownRoot, '../../..') : ownRoot;
const localRoot = join(projectRoot, '.runtime/pi-local');
const workspaceRoot = join(localRoot, 'workspace');
const hostRelative = 'node_modules/@earendil-works/pi-coding-agent';
const sourceHost = join(projectRoot, hostRelative);
const hostRoot = join(workspaceRoot, hostRelative);
const statePath = join(localRoot, 'managed.json');
const lockPath = join(localRoot, 'prepare.lock');

function entryExists(path) {
  try { lstatSync(path); return true; } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

function inside(root, path) {
  const rel = relative(root, path);
  if (rel === '..' || rel.startsWith(`..${sep}`) || resolve(root, rel) !== resolve(path)) throw new Error('Local runtime path escaped');
  return rel;
}
function safeDirectory(root, directory, create = false) {
  const rel = inside(root, directory);
  let cursor = root;
  for (const part of ['', ...rel.split(sep).filter(Boolean)]) {
    if (part) cursor = join(cursor, part);
    if (!entryExists(cursor)) {
      if (!create) continue;
      mkdirSync(cursor);
    }
    const stat = lstatSync(cursor);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(`Unsafe runtime directory: ${cursor}`);
  }
}
function regular(path) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error(`Expected regular managed file: ${path}`);
  if (stat.nlink !== 1) throw new Error(`Managed file must have a single link (hardlink refused): ${path}`);
}
function writeManaged(path, bytes, replace = false) {
  if (!replace) {
    writeFileSync(path, bytes, { flag: 'wx' });
    return;
  }
  // 新实体写完后才替换目录项，绝不以 w 截断已有文件（包括状态清单）。
  const temporary = `${path}.${randomUUID()}.tmp`;
  const fd = openSync(temporary, 'wx');
  const owned = fstatSync(fd);
  let closed = false;
  try {
    writeFileSync(fd, bytes);
    closeSync(fd);
    closed = true;
    regular(path);
    renameSync(temporary, path);
  } finally {
    if (!closed) closeSync(fd);
    // 只清理本次创建的临时实体，不递归删除目录或未知用户文件。
    if (entryExists(temporary)) {
      const stat = lstatSync(temporary);
      if (stat.isFile() && stat.nlink === 1 && stat.dev === owned.dev && stat.ino === owned.ino) unlinkSync(temporary);
    }
  }
}
function collect(directory, prefix, entries, filter = () => true) {
  safeDirectory(projectRoot, directory);
  for (const item of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!filter(item.name)) continue;
    const source = join(directory, item.name);
    const target = `${prefix}/${item.name}`;
    if (item.isSymbolicLink()) throw new Error(`Source symlink refused: ${source}`);
    if (item.isDirectory()) collect(source, target, entries, filter);
    else if (item.isFile()) entries.set(target, readFileSync(source));
    else throw new Error(`Unsupported source entry: ${source}`);
  }
}
function packageLinks() {
  const result = {};
  for (const item of readdirSync(join(projectRoot, 'node_modules'), { withFileTypes: true })) {
    if (item.name.startsWith('.')) continue;
    const names = item.name.startsWith('@')
      ? readdirSync(join(projectRoot, 'node_modules', item.name)).map((name) => `${item.name}/${name}`)
      : [item.name];
    for (const name of names) {
      const key = `node_modules/${name}`;
      if (key === hostRelative) continue;
      const target = join(projectRoot, key);
      if (!lstatSync(target).isDirectory() || lstatSync(target).isSymbolicLink()) throw new Error(`Dependency is not an installed directory: ${name}`);
      result[key] = realpathSync(target);
    }
  }
  return result;
}

/** 不安装依赖、不读凭据或用户配置、不访问网络。 */
export async function prepareLocalHost() {
  safeDirectory(projectRoot, localRoot, true);
  let lock;
  // 其它调用者可能正在准备同一工作区；不覆盖其锁。
  for (let attempt = 0; attempt < 100; attempt++) {
    try { lock = openSync(lockPath, 'wx'); break; } catch (error) {
      if (error.code !== 'EEXIST' || attempt === 99) throw error;
      await new Promise((done) => setTimeout(done, 100));
    }
  }
  try {
    const manifestBytes = readFileSync(join(sourceHost, 'package.json'));
    const manifest = JSON.parse(manifestBytes);
    if (manifest.name !== '@earendil-works/pi-coding-agent' || manifest.version !== hostVersion || sha256(manifestBytes) !== manifestSha256) throw new Error('Unsupported host manifest/version/hash');
    const files = new Map();
    const sourceFiles = new Map();
    collect(sourceHost, '', sourceFiles);
    if (!sourceFiles.has(`/${manifest.bin.pi}`)) throw new Error(`Missing host CLI source: ${manifest.bin.pi}`);
    // 枚举源目录不会报告缺失的声明目标，必须逐项检查后才能准备写入。
    for (const patch of patches) {
      const bytes = sourceFiles.get(`/${patch.path}`);
      if (!bytes) throw new Error(`Missing declared host patch target: ${patch.path}`);
      if (sha256(bytes) !== patch.before) throw new Error(`Host source hash mismatch: ${patch.path}`);
    }
    const originalHashes = {};
    const patchedHashes = {};
    for (const [name, bytes] of sourceFiles) {
      const path = name.slice(1);
      originalHashes[path] = sha256(bytes);
      const content = patches.some((patch) => patch.path === path) ? patchHostFile(path, bytes, manifest.version) : bytes;
      files.set(`${hostRelative}/${path}`, content);
      if (!content.equals(bytes)) patchedHashes[path] = { before: sha256(bytes), after: sha256(content) };
    }
    if (patches.length === 0 || Object.keys(patchedHashes).length !== patches.length || patches.some((patch) => !Object.hasOwn(patchedHashes, patch.path))) {
      throw new Error('Incomplete host patch count');
    }
    for (const path of ['src', 'tests', 'scripts', 'host-patch']) collect(join(projectRoot, path), path, files, (name) => name !== '__pycache__' && !name.endsWith('.pyc'));
    for (const path of ['package.json', 'package-lock.json', 'README.md', 'CHANGELOG.md', 'tsconfig.json', 'biome.json']) {
      regular(join(projectRoot, path));
      files.set(path, readFileSync(join(projectRoot, path)));
    }
    const links = packageLinks();
    let previous = { format: 1, files: {}, links: {} };
    if (entryExists(statePath)) {
      regular(statePath);
      previous = JSON.parse(readFileSync(statePath, 'utf8'));
      if (previous.format !== 1 || previous.projectRoot !== projectRoot || previous.workspaceRoot !== workspaceRoot) throw new Error('Unknown runtime ownership manifest');
    } else if (entryExists(workspaceRoot)) {
      throw new Error('Refusing unowned runtime workspace');
    }
    safeDirectory(projectRoot, workspaceRoot);
    // 写入前完整预检所有目标，遇到修改或未知文件即拒绝。
    for (const [name, hash] of Object.entries(previous.files)) {
      const target = join(workspaceRoot, name);
      inside(workspaceRoot, target);
      safeDirectory(projectRoot, dirname(target));
      regular(target);
      if (sha256(readFileSync(target)) !== hash) throw new Error(`Managed file was modified: ${name}`);
      if (!files.has(name)) throw new Error(`Managed source removed; refusing automatic deletion: ${name}`);
    }
    for (const [name, target] of Object.entries(previous.links)) {
      if (links[name] !== target) throw new Error(`Dependency set changed: ${name}`);
    }
    for (const name of files.keys()) {
      const target = join(workspaceRoot, name);
      safeDirectory(projectRoot, dirname(target));
      if (entryExists(target) && !Object.hasOwn(previous.files, name)) throw new Error(`Unknown file collision: ${name}`);
    }
    for (const [name, target] of Object.entries(links)) {
      const path = join(workspaceRoot, name);
      safeDirectory(projectRoot, dirname(path));
      if (entryExists(path)) {
        if (!Object.hasOwn(previous.links, name) || !lstatSync(path).isSymbolicLink() || realpathSync(path) !== target) throw new Error(`Unknown or redirected dependency: ${name}`);
      } else if (Object.hasOwn(previous.links, name)) throw new Error(`Managed dependency missing: ${name}`);
    }
    safeDirectory(projectRoot, workspaceRoot, true);
    const hashes = {};
    for (const [name, bytes] of files) {
      const target = join(workspaceRoot, name);
      safeDirectory(projectRoot, dirname(target), true);
      hashes[name] = sha256(bytes);
      if (hashes[name] !== previous.files[name]) writeManaged(target, bytes, Object.hasOwn(previous.files, name));
    }
    for (const [name, target] of Object.entries(links)) {
      const path = join(workspaceRoot, name);
      safeDirectory(projectRoot, dirname(path), true);
      if (!entryExists(path)) symlinkSync(target, path, process.platform === 'win32' ? 'junction' : 'dir');
    }
    const result = { workspaceRoot, hostRoot, cliPath: join(hostRoot, manifest.bin.pi), hostVersion, patched: true };
    regular(result.cliPath);
    // 仅更新本脚本明确管理的状态，不触碰其它用户文件。
    writeManaged(statePath, JSON.stringify({ format: 1, projectRoot, workspaceRoot, files: hashes, links, originalHashes, patchedHashes }, null, 2), entryExists(statePath));
    return result;
  } finally {
    closeSync(lock);
    unlinkSync(lockPath);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { console.log(JSON.stringify(await prepareLocalHost(), null, 2)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
