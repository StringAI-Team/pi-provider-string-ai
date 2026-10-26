import { lstatSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { sha256 } from '../../host-patch/admission.mjs';
import { demoPatchPaths, patchDemoHostFile } from '../../host-patch/demo-commands.mjs';

/** 从已验证通用宿主快照创建一次性副本；绝不原地改写通用宿主及其 manifest。 */
export function prepareDemoHost(host, run) {
  if (!lstatSync(host.workspaceRoot).isDirectory() || lstatSync(host.workspaceRoot).isSymbolicLink()) throw new Error('Unsafe demo source root link');
  const workspaceRoot = join(run.root, 'pi-local', 'workspace');
  const manifest = JSON.parse(readFileSync(join(host.workspaceRoot, '..', 'managed.json'), 'utf8'));
  if (manifest.format !== 1 || manifest.workspaceRoot !== host.workspaceRoot) throw new Error('Unknown demo source ownership');
  const hostRelative = 'node_modules/@earendil-works/pi-coding-agent';
  const files = new Map();
  const hashes = {};
  const inside = (root, name) => {
    const path = resolve(root, name), rel = relative(root, path);
    if (!rel || isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep)) throw new Error('Demo source path escaped');
    let cursor = root;
    for (const part of rel.split(sep)) {
      cursor = join(cursor, part);
      if (lstatSync(cursor).isSymbolicLink()) throw new Error('Demo source link refused');
    }
    return path;
  };
  for (const [name, expected] of Object.entries(manifest.files)) {
    const source = inside(host.workspaceRoot, name);
    if (!lstatSync(source).isFile()) throw new Error('Demo source is not a regular file');
    let bytes = readFileSync(source);
    if (sha256(bytes) !== expected) throw new Error(`Demo source hash mismatch: ${name}`);
    const path = name.startsWith(hostRelative + '/') ? name.slice(hostRelative.length + 1) : '';
    if (demoPatchPaths.includes(path)) bytes = patchDemoHostFile(path, bytes, host.hostVersion);
    files.set(name, bytes); hashes[name] = sha256(bytes);
  }
  for (const path of demoPatchPaths) if (!files.has(hostRelative + '/' + path)) throw new Error('Demo host patch source missing');
  const links = {};
  for (const [name, target] of Object.entries(manifest.links)) {
    if (!name.startsWith('node_modules/') || name.includes('..') || name.includes('\\')) throw new Error('Unsafe demo dependency path');
    const source = join(host.workspaceRoot, name);
    if (!lstatSync(source).isSymbolicLink() || realpathSync(source) !== target) throw new Error('Demo dependency redirected');
    links[name] = target;
  }
  // run.root 由 mkdtemp 创建；不复用、不覆盖任何已有工作区。
  if (!lstatSync(run.root).isDirectory() || lstatSync(run.root).isSymbolicLink()) throw new Error('Unsafe demo root');
  mkdirSync(join(run.root, 'pi-local'));
  mkdirSync(workspaceRoot);
  for (const [name, bytes] of files) {
    const target = join(workspaceRoot, name);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, bytes, { flag: 'wx' });
    if (sha256(readFileSync(target)) !== hashes[name]) throw new Error('Demo copy verification failed');
  }
  for (const [name, target] of Object.entries(links)) {
    const path = join(workspaceRoot, name); mkdirSync(dirname(path), { recursive: true });
    symlinkSync(target, path, process.platform === 'win32' ? 'junction' : 'dir');
  }
  writeFileSync(join(run.root, 'pi-local', 'demo-managed.json'), JSON.stringify({ format: 1, source: host.workspaceRoot, workspaceRoot, files: hashes, links, demoPatchPaths }, null, 2), { flag: 'wx' });
  const hostRoot = join(workspaceRoot, hostRelative);
  return { ...host, workspaceRoot, hostRoot, cliPath: join(workspaceRoot, relative(host.workspaceRoot, host.cliPath)), demoGuard: true };
}
