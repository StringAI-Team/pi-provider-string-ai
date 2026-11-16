import { randomUUID } from 'node:crypto';
import { lstat, open, unlink, mkdir, rmdir, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { normalizeBaseUrl } from './config.js';
import { assertSafePath, checkPrivate, privateDirectory, publishPrivateFile, PublicationUncertainError, readPrivateFile, secureNewPath, UUID_PATTERN, validateKey } from './secret-store.js';
import type { SecretStore } from './secret-store.js';

export type NameSyncStatus = 'verified' | 'pending' | 'unsupported' | 'failed';
export interface Profile {
  id: string;
  baseUrl: string;
  serverKeyId?: string;
  serverName?: string;
  localAlias?: string;
  nameSyncStatus: NameSyncStatus;
  defaultModelId?: string;
  lastVerifiedAt?: string;
  secretRef: string;
}
export interface ProfileIndex {
  schemaVersion: 1;
  revision: number;
  lastSelectedProfileId: string | null;
  profiles: Record<string, Profile>;
}
export interface AddProfile {
  baseUrl: string;
  key: string;
  serverKeyId?: string;
  serverName?: string;
  localAlias?: string;
  nameSyncStatus: NameSyncStatus;
  defaultModelId?: string;
}
export type ProfilePatch = { serverName?: string | null; localAlias?: string | null;
  nameSyncStatus?: NameSyncStatus; defaultModelId?: string | null; lastVerifiedAt?: string | null };

export class StoreBusyError extends Error {
  constructor() { super('资料库锁正被占用；请稍后重试。崩溃遗留锁须人工确认进程已退出后处理'); }
}

export class RevisionConflictError extends Error {
  constructor() { super('资料库版本冲突；请重新读取后重试'); }
}

/** 重命名已成功但回读失败：不能删除候选秘密记录。 */
export class CommitUncertainError extends Error {
  constructor() { super('资料库提交状态需核实；请重新读取后再修改'); }
}
const optionalFields = ['serverName','localAlias','defaultModelId','lastVerifiedAt'] as const;
const patchFields = [...optionalFields, 'nameSyncStatus'];
function invalid(): never { throw new Error('资料库元数据无效'); }
function record(raw: unknown, fields?: readonly string[]): Record<string,unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || ![Object.prototype,null].includes(Object.getPrototypeOf(raw))) invalid();
  for (const key of Reflect.ownKeys(raw)) {
    if (typeof key !== 'string' || (fields && !fields.includes(key)) || !('value' in (Object.getOwnPropertyDescriptor(raw,key) ?? {}))) invalid();
  }
  return raw as Record<string,unknown>;
}
function status(raw: unknown): NameSyncStatus {
  if (!['verified','pending','unsupported','failed'].includes(raw as string)) invalid();
  return raw as NameSyncStatus;
}
function identifier(raw: unknown): string {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 256 || raw !== raw.trim() || /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(raw)) invalid();
  return raw;
}
function displayName(raw: unknown): string {
  if (typeof raw !== 'string' || raw.length > 16384) invalid();
  return [...stripVTControlCharacters(raw).replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu,'').trim()].slice(0,120).join('');
}
function metadataValue(field: string, raw: unknown): string {
  if (field === 'nameSyncStatus') return status(raw);
  if (field === 'serverName' || field === 'localAlias') return displayName(raw);
  if (field === 'lastVerifiedAt') {
    if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(raw) || !Number.isFinite(Date.parse(raw)) || new Date(raw).toISOString() !== raw) invalid();
    return raw;
  }
  return identifier(raw);
}
function prepareAdd(raw: AddProfile): AddProfile {
  const value = record(raw,['baseUrl','key','serverKeyId','serverName','localAlias','nameSyncStatus','defaultModelId']);
  validateKey(value.key as string);
  const result: AddProfile = {baseUrl:normalizeBaseUrl(value.baseUrl as string),key:value.key as string,nameSyncStatus:status(value.nameSyncStatus)};
  if (value.serverKeyId !== undefined) {
    if (result.nameSyncStatus !== 'verified') invalid();
    result.serverKeyId = identifier(value.serverKeyId);
  }
  for (const field of ['serverName','localAlias','defaultModelId'] as const) {
    if (value[field] !== undefined) result[field] = metadataValue(field,value[field]);
  }
  return result;
}
function preparePatch(patch: ProfilePatch, fields: readonly string[]): Record<string,string|null> {
  let values: Record<string,unknown>;
  try { values = record(patch,fields); } catch { throw new Error('资料库更新字段无效'); }
  const safe: Record<string,string|null> = {};
  for (const [key,value] of Object.entries(values)) {
    if (value === undefined) continue;
    if (value === null && key !== 'nameSyncStatus') safe[key] = null;
    else safe[key] = metadataValue(key,value);
  }
  return safe;
}
function applyPatch(profile: Profile, safe: Record<string,string|null>): void {
  for (const [key,value] of Object.entries(safe)) {
    if (value === null) delete (profile as unknown as Record<string,unknown>)[key];
    else (profile as unknown as Record<string,unknown>)[key] = value;
  }
}
function parseIndex(raw: unknown): ProfileIndex {
  const value = record(raw,['schemaVersion','revision','lastSelectedProfileId','profiles']);
  if (value.schemaVersion !== 1 || !Number.isSafeInteger(value.revision) || (value.revision as number) < 0) invalid();
  const profiles = record(value.profiles);
  if (Object.keys(profiles).length > 1000) invalid();
  const refs = new Set<string>();
  const identities = new Set<string>();
  for (const [id,rawProfile] of Object.entries(profiles)) {
    const p = record(rawProfile,['id','baseUrl','serverKeyId','secretRef',...patchFields]);
    if (!UUID_PATTERN.test(id) || p.id !== id || typeof p.secretRef !== 'string' || !UUID_PATTERN.test(p.secretRef) || refs.has(p.secretRef)) invalid();
    refs.add(p.secretRef);
    if (typeof p.baseUrl !== 'string' || p.baseUrl.length > 2048 || normalizeBaseUrl(p.baseUrl) !== p.baseUrl) invalid();
    status(p.nameSyncStatus);
    if (p.serverKeyId !== undefined) {
      identifier(p.serverKeyId);
      const identity = JSON.stringify([new URL(p.baseUrl).origin,p.serverKeyId]);
      if (identities.has(identity)) invalid();
      identities.add(identity);
    }
    for (const field of optionalFields) {
      if (p[field] !== undefined && metadataValue(field,p[field]) !== p[field]) invalid();
    }
  }
  if (value.lastSelectedProfileId !== null && (typeof value.lastSelectedProfileId !== 'string' || !UUID_PATTERN.test(value.lastSelectedProfileId) || !Object.hasOwn(profiles,value.lastSelectedProfileId))) invalid();
  return value as unknown as ProfileIndex;
}
const empty = (): ProfileIndex => ({schemaVersion:1, revision:0, lastSelectedProfileId:null, profiles:{}});
const MAX_INDEX_BYTES = 4 * 1024 * 1024;

export class ProfileStore {
  private readonly root: string;
  private readonly secrets: SecretStore;
  constructor(root: string, secrets: SecretStore) {
    if (!['win32','linux','darwin'].includes(process.platform)) throw new Error('不支持此平台的资料库存储');
    this.root = resolve(root); this.secrets = secrets;
  }
  async read(): Promise<ProfileIndex> {
    try { await lstat(this.root); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        let parent = dirname(this.root);
        while (true) {
          try { await assertSafePath(parent,'directory'); break; }
          catch (parentError) {
            if ((parentError as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('存储路径不安全');
            const next = dirname(parent);
            if (next === parent) throw new Error('存储路径不安全');
            parent = next;
          }
        }
        return empty();
      }
      throw new Error('资料库读取失败');
    }
    const path = join(this.root, 'profiles.json');
    try { await lstat(path); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        await checkPrivate(this.root,'directory');
        return empty();
      }
      throw new Error('资料库读取失败');
    }
    try {
      const bytes = await readPrivateFile(path,MAX_INDEX_BYTES,this.root);
      const text = bytes.toString('utf8');
      if (!Buffer.from(text,'utf8').equals(bytes)) throw new Error('索引编码无效');
      return parseIndex(JSON.parse(text));
    }
    catch { throw new Error('资料库索引无效'); }
  }
  private async commit(index: ProfileIndex): Promise<ProfileIndex> {
    parseIndex(index);
    const serialized = JSON.stringify(index);
    if (Buffer.byteLength(serialized,'utf8') > MAX_INDEX_BYTES) throw new Error('资料库索引过大');
    const temp = join(this.root, `.profiles-${randomUUID()}.tmp`);
    const target = join(this.root, 'profiles.json');
    const file = await open(temp, 'wx', 0o600);
    const identity = await file.stat({bigint:true});
    let committed = false;
    try {
      try { await secureNewPath(temp, 'file'); await file.writeFile(serialized); await file.sync(); }
      finally { await file.close(); }
      await publishPrivateFile(temp,target,identity,true);
      committed = true;
      const actual = await this.read();
      if (JSON.stringify(actual) !== serialized) throw new CommitUncertainError();
      return actual;
    } catch (error) {
      if (committed || error instanceof PublicationUncertainError) throw new CommitUncertainError();
      throw new Error('资料库写入失败');
    } finally {
      if (!committed && process.platform !== 'win32') {
        try {
          await assertSafePath(temp,'file');
          const current = await lstat(temp,{bigint:true});
          if (current.ino === identity.ino && current.dev === identity.dev) await unlink(temp);
        } catch { /* 归属无法核实则保留，不清理未知文件。 */ }
      }
    }
  }
  private async locked<T>(action: () => Promise<T>): Promise<T> {
    await privateDirectory(this.root);
    const path = join(this.root,'.profiles.lock');
    try { await mkdir(path,{mode:0o700}); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new StoreBusyError();
      throw new Error('无法取得资料库锁');
    }
    const identity = await lstat(path);
    const token = JSON.stringify({pid:process.pid,token:randomUUID()});
    const owner = join(path,'owner.json');
    let ownerWritten = false;
    try {
      await secureNewPath(path,'directory');
      const handle = await open(owner,'wx',0o600);
      try { await handle.writeFile(token); await handle.sync(); ownerWritten = true; }
      finally { await handle.close(); }
      return await action();
    } finally {
      // 不因锁龄或 PID 重用猜测锁已失效，只释放本次独占创建的锁。
      try {
        const current = await lstat(path);
        if (!current.isSymbolicLink() && current.ino === identity.ino && current.dev === identity.dev) {
          if (ownerWritten && (await readFile(owner,'utf8')) === token) await unlink(owner);
          await rmdir(path);
        }
      } catch { /* 释放失败保留锁，不把已经提交的操作误报为未提交。 */ }
    }
  }
  async add(input: AddProfile, expectedRevision?: number): Promise<ProfileIndex> {
    const safe = prepareAdd(input);
    return this.locked(() => this.addLocked(safe, expectedRevision));
  }
  private async addLocked(input: AddProfile, expectedRevision?: number): Promise<ProfileIndex> {
    const baseUrl = input.baseUrl;
    const index = await this.read();
    if (expectedRevision !== undefined && (!Number.isSafeInteger(expectedRevision) || expectedRevision !== index.revision)) throw new RevisionConflictError();
    if (input.nameSyncStatus === 'verified' && input.serverKeyId !== undefined && Object.values(index.profiles).some(p =>
      p.serverKeyId === input.serverKeyId && new URL(p.baseUrl).origin === new URL(baseUrl).origin)) return index;
    let ref: string;
    try { ref = await this.secrets.put(input.key); } catch { throw new Error('秘密存储写入失败'); }
    if (!UUID_PATTERN.test(ref) || Object.values(index.profiles).some(p => p.secretRef === ref)) throw new Error('新秘密记录引用无效');
    try {
      const id = randomUUID();
      const {key: _key, ...metadata} = input;
      index.profiles[id] = {...metadata, baseUrl, id, secretRef:ref};
      index.revision++;
      return await this.commit(index);
    } catch (error) {
      if (!(error instanceof CommitUncertainError)) await this.secrets.remove(ref).catch(() => {});
      throw error;
    }
  }
  private async mutate(id: string, expectedRevision: number, change: (index: ProfileIndex, profile: Profile) => void): Promise<ProfileIndex> {
    if (!UUID_PATTERN.test(id)) throw new Error('本地资料 ID 无效');
    return this.locked(async () => {
    const index = await this.read();
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision !== index.revision) throw new RevisionConflictError();
    const profile = index.profiles[id];
    if (!profile) throw new Error('未找到本地资料');
    change(index, profile);
    index.revision++;
    return this.commit(index);
    });
  }
  async update(id: string, patch: ProfilePatch, expectedRevision: number): Promise<ProfileIndex> {
    const safe = preparePatch(patch,patchFields);
    return this.mutate(id, expectedRevision, (_index, profile) => applyPatch(profile,safe));
  }
  /** 仅在目标会话的固定凭据与界面准备成功后调用；元数据与选择一次提交。 */
  async activate(id: string, expectedRevision: number, patch: Pick<ProfilePatch,'defaultModelId'|'serverName'|'nameSyncStatus'|'lastVerifiedAt'> = {}): Promise<ProfileIndex> {
    const safe = preparePatch(patch,['defaultModelId','serverName','nameSyncStatus','lastVerifiedAt']);
    return this.mutate(id, expectedRevision, (index,profile) => {
      applyPatch(profile,safe);
      index.lastSelectedProfileId = id;
    });
  }
  /** 保留孤立密文：秘密删除与索引提交不是跨文件事务，不自动清理。 */
  async remove(id: string, expectedRevision: number): Promise<ProfileIndex> {
    return this.mutate(id, expectedRevision, index => {
      delete index.profiles[id];
      if (index.lastSelectedProfileId === id) index.lastSelectedProfileId = null;
    });
  }
  async credential(id: string): Promise<string> {
    const profile = (await this.read()).profiles[id];
    if (!profile) throw new Error('未找到本地资料');
    try { return await this.secrets.get(profile.secretRef); } catch { throw new Error('无法读取本地资料的凭据'); }
  }
}
