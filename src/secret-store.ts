import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, rename, unlink } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export function validateKey(key: string): void {
  if (typeof key !== 'string' || key.length === 0 || Buffer.byteLength(key, 'utf8') > 8192 || Buffer.from(key, 'utf8').toString('utf8') !== key || [...key].some(c => (c.codePointAt(0) ?? 0) < 32 || c.codePointAt(0) === 127)) {
    throw new Error('Key 格式或长度无效');
  }
}
function validateRef(ref: string): void {
  if (typeof ref !== 'string' || !UUID_PATTERN.test(ref)) throw new Error('秘密记录引用无效');
}

export interface SecretStore {
  put(key: string): Promise<string>;
  get(ref: string): Promise<string>;
  remove(ref: string): Promise<void>;
}

function requireWindows(): void {
  if (process.platform !== 'win32') throw new Error('受保护秘密存储仅支持 Windows');
}

async function bridge(operation: string, input: Buffer): Promise<Buffer> {
  requireWindows();
  const systemRoot = process.env.SystemRoot;
  if (!systemRoot) throw new Error('受保护秘密存储不可用');
  const env: NodeJS.ProcessEnv = {};
  for (const name of ['SystemRoot', 'SystemDrive', 'WINDIR', 'HOMEDRIVE', 'HOMEPATH', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'ProgramData', 'ALLUSERSPROFILE', 'TEMP', 'TMP', 'TMPDIR']) {
    if (process.env[name]) env[name] = process.env[name];
  }
  return new Promise((resolveResult, reject) => {
    const child = spawn(join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File',
        fileURLToPath(new URL('./secret-store.ps1', import.meta.url)), '-Operation', operation],
      { shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env });
    let output = '';
    let failed = false;
    const fail = () => { failed = true; child.kill(); reject(new Error('受保护秘密存储操作失败')); };
    const timer = setTimeout(fail, 15000);
    child.on('error', fail);
    child.stdin.on('error', fail);
    child.stderr.on('data', () => { /* 不传播子进程诊断或可能含秘密的错误。 */ });
    child.stdout.on('data', chunk => { output += chunk.toString('ascii'); if (output.length > 131072) fail(); });
    child.on('close', code => {
      clearTimeout(timer);
      if (failed) return;
      if (code !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(output)) {
        reject(new Error('受保护秘密存储操作失败'));
      } else resolveResult(Buffer.from(output, 'base64'));
    });
    child.stdin.end(input.toString('base64'));
  });
}

/** 供非秘密资料库索引复用的内部文件系统操作。 */
export async function assertSafePath(path: string, kind: 'file' | 'directory'): Promise<void> {
  if (!['win32', 'linux', 'darwin'].includes(process.platform)) throw new Error('不支持此平台的存储');
  const full = resolve(path);
  let cursor = full;
  while (true) {
    const info = await lstat(cursor);
    const leafFile = cursor === full && kind === 'file';
    if (info.isSymbolicLink() || (leafFile ? !info.isFile() || info.nlink !== 1 : !info.isDirectory())) {
      throw new Error('存储路径不安全');
    }
    const parent = dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
}

type FileIdentity = Awaited<ReturnType<typeof lstat>>;
function sameIdentity(actual: FileIdentity, expected: FileIdentity): boolean {
  return actual.dev === expected.dev && actual.ino === expected.ino && actual.nlink === expected.nlink &&
    !actual.isSymbolicLink() && actual.isFile() === expected.isFile() && actual.isDirectory() === expected.isDirectory();
}

export async function checkPrivatePaths(entries: {path:string;kind:'file'|'directory'}[]): Promise<FileIdentity[]> {
  if (entries.length === 0 || entries.length > 32) throw new Error('存储检查范围无效');
  const identities: FileIdentity[] = [];
  for (const {path,kind} of entries) {
    const before = await lstat(path);
    await assertSafePath(path,kind);
    if (process.platform !== 'win32' && (before.uid !== process.getuid?.() ||
      (Number(before.mode) & 0o777) !== (kind === 'file' ? 0o600 : 0o700))) throw new Error('存储权限不安全');
    identities.push(before);
  }
  if (process.platform === 'win32') await bridge('acl-check-batch',Buffer.from(JSON.stringify(entries.map(e=>e.path))));
  for (let i=0;i<entries.length;i++) {
    if (!sameIdentity(await lstat(entries[i].path),identities[i])) throw new Error('存储文件身份已改变');
  }
  return identities;
}

export async function checkPrivate(path: string, kind: 'file' | 'directory'): Promise<FileIdentity> {
  return (await checkPrivatePaths([{path,kind}]))[0];
}

export async function secureNewPath(path: string, kind: 'file' | 'directory'): Promise<void> {
  const before = await lstat(path);
  await assertSafePath(path, kind);
  if (process.platform === 'win32') await bridge('acl-set', Buffer.from(path));
  else await checkPrivate(path, kind);
  await assertSafePath(path, kind);
  if (!sameIdentity(await lstat(path),before)) throw new Error('存储文件身份已改变');
}

export async function privateDirectory(path: string): Promise<void> {
  const full = resolve(path);
  if (process.platform === 'win32' && (!/^[A-Za-z]:[\\/]/.test(full) || full.slice(2).includes(':'))) {
    throw new Error('存储路径不安全');
  }
  const parts: string[] = [];
  let cursor = full;
  while (true) {
    try { await assertSafePath(cursor, 'directory'); break; } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      parts.push(cursor);
      const parent = dirname(cursor);
      if (parent === cursor) throw new Error('存储路径不安全');
      cursor = parent;
    }
  }
  for (const part of parts.reverse()) {
    try { await mkdir(part, {mode:0o700}); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      await checkPrivate(part,'directory');
      continue;
    }
    // acl-set includes immediate ACL verification in the same child process.
    await secureNewPath(part,'directory');
  }
  if (parts.length === 0) await checkPrivate(full, 'directory');
}

export async function readPrivateFile(path: string, maxBytes: number, directory?: string): Promise<Buffer> {
  const entries: {path:string;kind:'file'|'directory'}[] = directory ? [{path:directory,kind:'directory'},{path,kind:'file'}] : [{path,kind:'file'}];
  const identities = await checkPrivatePaths(entries);
  const before = identities[identities.length-1];
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || !sameIdentity(stat,before) || stat.size > maxBytes) throw new Error('存储文件不安全');
    const buffer = Buffer.alloc(maxBytes + 1);
    let total = 0;
    while (total < buffer.length) {
      const {bytesRead} = await handle.read(buffer,total,buffer.length-total,total);
      if (bytesRead === 0) break;
      total += bytesRead;
    }
    if (total > maxBytes) throw new Error('存储文件过大');
    const after = await handle.stat();
    if (!sameIdentity(after,stat) || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || after.ctimeMs !== stat.ctimeMs ||
      !sameIdentity(await lstat(path),before)) throw new Error('存储文件身份已改变');
    return buffer.subarray(0, total);
  } finally { await handle.close(); }
}

/** A lost bridge reply cannot prove that the rename did not happen. */
export class PublicationUncertainError extends Error {
  constructor() { super('存储发布状态需核实'); }
}

export async function publishPrivateFile(source: string, destination: string,
  identity: {dev: bigint; ino: bigint; nlink: bigint}, replace: boolean): Promise<void> {
  if (process.platform === 'win32') {
    let result: Buffer;
    try {
      result = await bridge('publish', Buffer.from(JSON.stringify({source, destination, replace,
        dev:identity.dev.toString(), ino:identity.ino.toString(), nlink:identity.nlink.toString()})));
    } catch { throw new PublicationUncertainError(); }
    if (result.toString('ascii') === 'REJECTED') throw new Error('存储发布被拒绝');
    if (result.toString('ascii') !== 'OK') throw new PublicationUncertainError();
    return;
  }
  // POSIX fallback detects replacement but is not a handle-atomic rename.
  await checkPrivate(dirname(source),'directory');
  await checkPrivate(source,'file');
  const current = await lstat(source,{bigint:true});
  if (current.dev !== identity.dev || current.ino !== identity.ino || current.nlink !== 1n) throw new Error('存储文件身份已改变');
  try { await checkPrivate(destination,'file'); if (!replace) throw new Error('存储目标已存在'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  await rename(source,destination);
}

export class WindowsSecretStore implements SecretStore {
  private readonly root: string;
  constructor(root: string) { requireWindows(); this.root = resolve(root); }
  async put(key: string): Promise<string> {
    validateKey(key);
    const bytes = Buffer.from(key, 'utf8');
    let encrypted: Buffer;
    try { encrypted = await bridge('protect', bytes); } finally { bytes.fill(0); }
    await privateDirectory(this.root);
    const ref = randomUUID();
    const temp = join(this.root, `${ref}.tmp`);
    const file = await open(temp, 'wx', 0o600);
    const identity = await file.stat({bigint:true});
    let published = false;
    try {
      try { await secureNewPath(temp, 'file'); await file.writeFile(encrypted); await file.sync(); }
      finally { await file.close(); }
      const destination = join(this.root, `${ref}.dpapi`);
      await publishPrivateFile(temp,destination,identity,false);
      published = true;
      const stored = await readPrivateFile(destination,65536);
      if (!stored.equals(encrypted)) throw new Error('秘密记录回读失败');
      return ref;
    } catch { throw new Error('秘密存储写入失败'); }
    finally {
      if (!published && process.platform !== 'win32') {
        try {
          await assertSafePath(temp,'file');
          const current = await lstat(temp,{bigint:true});
          if (current.ino === identity.ino && current.dev === identity.dev) await unlink(temp);
        } catch { /* 无法确认归属时保留临时密文，绝不扫描删除其他记录。 */ }
      }
    }
  }
  async get(ref: string): Promise<string> {
    validateRef(ref);
    const bytes = await bridge('unprotect', await readPrivateFile(join(this.root, `${ref}.dpapi`), 65536, this.root));
    try { return bytes.toString('utf8'); } finally { bytes.fill(0); }
  }
  async remove(ref: string): Promise<void> {
    validateRef(ref);
    const path = join(this.root, `${ref}.dpapi`);
    await checkPrivatePaths([{path:this.root,kind:'directory'},{path,kind:'file'}]);
    await unlink(path);
  }
}
