import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile, mkdir, utimes, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import childProcess from 'node:child_process';

test('S1 publication refuses a private replacement temporary entity and preserves old index', async t => {
  const {root,store,secrets} = await fixture(t);
  const original = await store.add(input);
  const target = join(root,'profiles.json');
  const before = await readFile(target);
  const rename = fsPromises.rename, spawn = childProcess.spawn;
  let replacement = '', owned = '';
  const substitute = async (source: string) => {
    replacement = source; owned = source + '.owned';
    await rename(source,owned);
    await writeFile(source,'UNOWNED-REPLACEMENT',{flag:'wx',mode:0o600});
    await secureNewPath(source,'file');
  };
  fsPromises.rename = async (source,destination) => {
    if (destination.toString() === target) await substitute(source.toString());
    return rename(source,destination);
  };
  childProcess.spawn = ((...args: Parameters<typeof childProcess.spawn>) => {
    const child = Reflect.apply(spawn,childProcess,args);
    if ((args[1] as string[]).includes('publish')) {
      const end = child.stdin!.end.bind(child.stdin);
      child.stdin!.end = ((data: string) => {
        const request = JSON.parse(Buffer.from(data,'base64').toString('utf8'));
        void substitute(request.source).then(() => end(data)).catch(error => child.emit('error',error));
        return child.stdin;
      }) as NonNullable<typeof child.stdin>['end'];
    }
    return child;
  }) as typeof childProcess.spawn;
  syncBuiltinESMExports();
  try { await assert.rejects(store.add({...input,serverKeyId:'replacement-candidate'}),
    error => error instanceof Error && error.constructor.name !== 'CommitUncertainError'); }
  finally { fsPromises.rename=rename; childProcess.spawn=spawn; syncBuiltinESMExports(); }
  assert.ok(replacement,'the final publication seam must be injected');
  assert.equal(await readFile(replacement,'utf8'),'UNOWNED-REPLACEMENT');
  assert.ok((await readFile(owned)).length > 0);
  assert.deepEqual(await readFile(target),before);
  assert.deepEqual(await store.read(),original);
  assert.equal(secrets.entries.size,1);
});
import { once } from 'node:events';
import fsPromises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { ProfileStore } from '../src/profiles.js';
import type { SecretStore } from '../src/secret-store.js';
import { privateDirectory, secureNewPath, WindowsSecretStore } from '../src/secret-store.js';

test('L2 bounded bridge counts preserve per-operation ACL verification', async t => {
  const {root} = await fixture(t);
  const store = new ProfileStore(root,new WindowsSecretStore(join(root,'secrets')));
  const spawn = childProcess.spawn;
  const measurements: {phase:string;count:number;ms:number;calls:{op:string;ms?:number;code?:number|null}[]}[] = [];
  let calls: {op:string;ms?:number;code?:number|null}[] = [];
  childProcess.spawn = ((...args: Parameters<typeof childProcess.spawn>) => {
    const argv = args[1] as string[], at = argv.indexOf('-Operation');
    const started = performance.now(), entry = {op:at < 0 ? 'other' : argv[at+1]} as typeof calls[number];
    calls.push(entry);
    const child = Reflect.apply(spawn,childProcess,args);
    child.on('close',code => { entry.code=code; entry.ms=performance.now()-started; });
    return child;
  }) as typeof childProcess.spawn;
  syncBuiltinESMExports();
  const measure = async <T>(phase:string, action:()=>Promise<T>):Promise<T> => {
    calls=[]; const started=performance.now();
    try { return await action(); }
    finally { measurements.push({phase,count:calls.length,ms:performance.now()-started,calls}); }
  };
  try {
    const first=await measure('firstAdd',()=>store.add(input));
    const id=Object.keys(first.profiles)[0];
    assert.deepEqual(await measure('read',()=>store.read()),first);
    const second=await measure('existingAdd',()=>store.add({...input,serverKeyId:'perf-second'}));
    const activated=await measure('activate',()=>store.activate(id,second.revision));
    assert.equal(await measure('credential',()=>store.credential(id)),input.key);
    assert.deepEqual(await measure('readRepeat',()=>store.read()),activated);
    const again=await measure('activateRepeat',()=>store.activate(id,activated.revision));
    assert.equal(again.revision,activated.revision+1);
    assert.equal(await measure('credentialRepeat',()=>store.credential(id)),input.key);
  } finally { childProcess.spawn=spawn; syncBuiltinESMExports(); for (const measurement of measurements) t.diagnostic(JSON.stringify({measurement})); }
  const budgets: Record<string,number>={firstAdd:11,read:1,existingAdd:11,activate:6,credential:3,readRepeat:1,activateRepeat:6,credentialRepeat:3};
  for (const m of measurements) {
    assert.ok(m.calls.every(c=>c.code===0));
    assert.ok(m.count<=budgets[m.phase],`${m.phase}: ${m.count} launches exceeds ${budgets[m.phase]}`);
    assert.ok(m.count>0,'permissions must not be cached across operations');
  }
});

test('L1 multibyte index overflow is rejected before publication and preserves readable state', async t => {
  const {root,store,secrets} = await fixture(t);
  await privateDirectory(root);
  const candidate = {baseUrl:'https://example.invalid/' + 'a'.repeat(2000) + '/v1',
    key:'synthetic-capacity', serverName:'𠀀'.repeat(120), localAlias:'𠀀'.repeat(120),
    defaultModelId:'中'.repeat(256), nameSyncStatus:'verified' as const};
  const index: import('../src/profiles.js').ProfileIndex = {schemaVersion:1,revision:1,lastSelectedProfileId:null,profiles:{}};
  const limit = 4 * 1024 * 1024;
  for (let n = 0; ; n++) {
    const id = randomUUID(), secretRef = randomUUID();
    const {key, ...metadata} = candidate;
    index.profiles[id] = {...metadata,serverKeyId:('id'+n).padEnd(256,'中'),id,secretRef};
    if (Buffer.byteLength(JSON.stringify(index),'utf8') > limit) { delete index.profiles[id]; break; }
    secrets.entries.set(secretRef,key);
  }
  const path = join(root,'profiles.json');
  const before = Buffer.from(JSON.stringify(index),'utf8');
  assert.ok(before.length <= limit && before.length > limit - 5000);
  assert.ok(before.length > before.toString('utf8').length, 'fixture must exercise bytes, not characters');
  await writeFile(path,before,{flag:'wx',mode:0o600});
  await secureNewPath(path,'file');
  assert.deepEqual(await store.read(),index);
  const count = secrets.entries.size;
  const originalRename = fsPromises.rename;
  let publications = 0;
  fsPromises.rename = async (...args) => { publications++; return originalRename(...args); };
  syncBuiltinESMExports();
  try {
    await assert.rejects(store.add({...candidate,serverKeyId:'new'.padEnd(256,'中')}),
      error => error instanceof Error && error.constructor.name !== 'CommitUncertainError');
  } finally { fsPromises.rename = originalRename; syncBuiltinESMExports(); }
  assert.equal(publications,0,'oversized serialization must never reach rename');
  assert.deepEqual(await readFile(path),before);
  assert.deepEqual(await store.read(),index);
  assert.equal(secrets.entries.size,count,'uncommitted candidate must be cleaned');
  assert.deepEqual(await readdir(root),['profiles.json']);
});

class FakeSecrets implements SecretStore {
  entries = new Map<string,string>();
  async put(key: string) { const ref = randomUUID(); this.entries.set(ref, key); return ref; }
  async get(ref: string) { const key = this.entries.get(ref); if (!key) throw new Error('Missing fake secret'); return key; }
  async remove(ref: string) { this.entries.delete(ref); }
}
async function fixture(t: import('node:test').TestContext) {
  assert.ok(process.env.TMPDIR, 'Tests require explicit scratch TMPDIR');
  const dir = await mkdtemp(join(process.env.TMPDIR, 'string-profile-test-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const root = join(dir, 'profiles');
  const secrets = new FakeSecrets();
  return { root, secrets, store:new ProfileStore(root,secrets) };
}
const input = {baseUrl:'https://EXAMPLE.invalid:443/proxy/v1///', key:'synthetic-profile-key', serverKeyId:'server-1', serverName:'Shared name', nameSyncStatus:'verified' as const};

test('add with expected revision rejects stale or invalid state before writing a secret', async t => {
  const {store, secrets} = await fixture(t);
  const first = await store.add(input, 0);
  for (const revision of [0, -1, 1.5, Number.NaN]) {
    await assert.rejects(store.add({...input, serverKeyId:'new'}, revision), /版本冲突/);
    assert.equal(secrets.entries.size, 1);
    assert.deepEqual(await store.read(), first);
  }
  const next = await store.add({...input, serverKeyId:'new'}, first.revision);
  assert.equal(next.revision, 2); assert.equal(secrets.entries.size, 2);
});

test('identity dedup is verified origin plus server ID; duplicate names are independent', async t => {
  const {store, secrets} = await fixture(t);
  const first = await store.add(input);
  const duplicate = await store.add({...input, baseUrl:'https://example.invalid/other/v1', key:'synthetic-new-candidate'});
  assert.deepEqual(duplicate, first);
  assert.equal(secrets.entries.size, 1);
  const sameName = await store.add({...input, serverKeyId:'server-2'});
  assert.equal(Object.keys(sameName.profiles).length, 2);
  const otherOrigin = await store.add({...input, baseUrl:'https://other.invalid/v1'});
  assert.equal(Object.keys(otherOrigin.profiles).length, 3);
  const noIdentity = await store.add({...input, serverKeyId:undefined, nameSyncStatus:'pending'});
  assert.equal(Object.keys(noIdentity.profiles).length, 4);
});

test('explicit activation and metadata patches use revision CAS without changing credential identity', async t => {
  const {store} = await fixture(t);
  const first = await store.add(input);
  const [id] = Object.keys(first.profiles);
  const changed = await store.update(id, {localAlias:'Local', defaultModelId:'model-1'}, 1);
  assert.equal(changed.revision, 2);
  assert.equal(changed.lastSelectedProfileId, null);
  await assert.rejects(store.activate(id, 1), /版本/);
  const selected = await store.activate(id, 2);
  assert.equal(selected.lastSelectedProfileId, id);
  assert.equal(selected.revision, 3);
  assert.equal((await store.read()).revision, 3);
  const cleared = await store.update(id, {defaultModelId:null}, 3);
  assert.equal(cleared.profiles[id].defaultModelId, undefined);
  for (const field of ['key','secretRef','serverKeyId','baseUrl','id','profiles','unknown']) {
    await assert.rejects(store.update(id, {[field]:'forbidden'} as never, 4), /更新字段/);
  }
  assert.equal(await store.credential(id), input.key);
  await assert.rejects(store.remove(id, 3), /版本/);
  const removed = await store.remove(id, 4);
  assert.equal(removed.revision, 5);
  assert.deepEqual(removed.profiles, {});
  assert.equal(removed.lastSelectedProfileId, null);
});

test('metadata is sanitized and unrecognized input is rejected before storing secrets', async t => {
  const {store, secrets} = await fixture(t);
  const index = await store.add({...input, serverName:'\x1b[31mRed\x1b[0m\u202eevil\nname', localAlias:'\x1b]0;evil\x07' + '中'.repeat(200)});
  const profile = Object.values(index.profiles)[0];
  assert.equal(profile.serverName, 'Redevilname');
  assert.equal(profile.localAlias, '中'.repeat(120));
  for (const bad of [
    {...input, password:'synthetic-hidden'}, {...input, nameSyncStatus:'bogus'},
    {...input, serverKeyId:'bad\nidentity'}, {...input, nameSyncStatus:'pending'},
    {...input, baseUrl:'https://user:pass@example.invalid'},
    {...input, defaultModelId:'bad\nmodel'}, {...input, key:''},
  ]) await assert.rejects(store.add(bad as never));
  assert.equal(secrets.entries.size, 1);
  const id = profile.id;
  for (const bad of [{nameSyncStatus:null},{lastVerifiedAt:'yesterday'},{defaultModelId:9},{serverName:42}]) {
    await assert.rejects(store.update(id,bad as never,1));
  }
  const patched = await store.update(id,{localAlias:'x\u2066y\u2069\x1b[2J'},1);
  assert.equal(patched.profiles[id].localAlias,'xy');
});

test('activation commits prepared metadata and lastSelected in one revision', async t => {
  const {store} = await fixture(t);
  const first = await store.add(input);
  const id = Object.keys(first.profiles)[0];
  const selected = await store.activate(id,1,{defaultModelId:'prepared-model',serverName:'Fresh',nameSyncStatus:'verified',lastVerifiedAt:'2026-10-27T00:00:00.000Z'});
  assert.equal(selected.revision,2);
  assert.equal(selected.lastSelectedProfileId,id);
  assert.equal(selected.profiles[id].defaultModelId,'prepared-model');
  assert.equal(selected.profiles[id].serverName,'Fresh');
  const cleared = await store.activate(id,2,{defaultModelId:null});
  assert.equal(cleared.profiles[id].defaultModelId,undefined);
  await assert.rejects(store.activate(id,3,{localAlias:'not-allowed'} as never));
});

test('live aged lock is never stolen and failed contenders do not write secrets', async t => {
  const {root,store,secrets} = await fixture(t);
  const original = await store.add(input);
  const lock = join(root,'.profiles.lock');
  await mkdir(lock);
  await writeFile(join(lock,'owner.json'),JSON.stringify({pid:process.pid,token:randomUUID()}));
  await utimes(lock,new Date(0),new Date(0));
  const bytes = await readFile(join(root,'profiles.json'));
  await assert.rejects(store.add({...input,serverKeyId:'second'}),/busy|锁/i);
  assert.deepEqual(await readFile(join(root,'profiles.json')),bytes);
  assert.equal(secrets.entries.size,1);
  assert.equal((await store.read()).revision,original.revision);
  assert.equal((await readdir(lock)).includes('owner.json'),true);
});

test('read rejects invalid schema and never rewrites damaged metadata', async t => {
  const {root,store} = await fixture(t);
  const original = await store.add(input);
  const id = Object.keys(original.profiles)[0];
  const p = original.profiles[id];
  const path = join(root,'profiles.json');
  const badValues: unknown[] = [
    {...original,schemaVersion:2}, {...original,revision:-1}, {...original,revision:1.2},
    {...original,revision:Number.MAX_SAFE_INTEGER+1}, {...original,lastSelectedProfileId:randomUUID()},
    {...original,extra:'unrecognized'}, {...original,profiles:[]},
    {...original,profiles:{[id]:{...p,id:randomUUID()}}},
    {...original,profiles:{[id]:{...p,secretRef:'../elsewhere'}}},
    {...original,profiles:{[id]:{...p,key:'synthetic-leak'}}},
    {...original,profiles:{[id]:{...p,serverName:'\u202eunsafe'}}},
    {...original,profiles:{[id]:{...p,baseUrl:'https://example.invalid/proxy/v1/'}}},
    {...original,profiles:{[id]:{...p,lastVerifiedAt:'2026-02-31T00:00:00.000Z'}}},
    {...original,profiles:{[id]:{...p,nameSyncStatus:'unknown'}}},
  ];
  for (const value of badValues) {
    const bytes = JSON.stringify(value);
    await writeFile(path,bytes);
    await assert.rejects(store.read(),/index|索引/);
    assert.equal(await readFile(path,'utf8'),bytes);
  }
});

test('secret-store failures are redacted and leave committed state unchanged', async t => {
  const {root,store,secrets} = await fixture(t);
  const before = await store.add(input);
  const bytes = await readFile(join(root,'profiles.json'));
  secrets.put = async key => { throw new Error('failure including ' + key); };
  const candidate = 'synthetic-never-display-this-key';
  await assert.rejects(store.add({...input,serverKeyId:'candidate',key:candidate}),e => e instanceof Error && !e.message.includes(candidate));
  assert.deepEqual(await readFile(join(root,'profiles.json')),bytes);
  assert.deepEqual(await store.read(),before);
  assert.equal(secrets.entries.size,1);
});

async function holdIndex(path: string) {
  const child = spawn(join(process.env.SystemRoot!,'System32/WindowsPowerShell/v1.0/powershell.exe'),[
    '-NoProfile','-NonInteractive','-Command',
    '$ErrorActionPreference="Stop"; $h=[IO.File]::Open($env:STORE_LOCK_PATH,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::ReadWrite); [Console]::WriteLine("READY"); [Console]::In.ReadLine() | Out-Null; $h.Dispose()'
  ],{env:{...process.env, STORE_LOCK_PATH:path},stdio:['pipe','pipe','pipe'],windowsHide:true});
  const closed = once(child,'close');
  const [data] = await once(child.stdout,'data');
  assert.equal(data.toString().trim(),'READY');
  return async () => { child.stdin.end('\n'); await closed; };
}

test('failed rename preserves selection, model and secret; cleans only new candidate', async t => {
  const {root,store,secrets} = await fixture(t);
  const original = await store.add({...input,defaultModelId:'old-model'});
  const id = Object.keys(original.profiles)[0];
  const path = join(root,'profiles.json');
  const bytes = await readFile(path);
  const release = await holdIndex(path);
  try {
    await assert.rejects(store.activate(id,1,{defaultModelId:'new-model',serverName:'new-name'}));
    assert.deepEqual(await readFile(path),bytes);
    await assert.rejects(store.add({...input,serverKeyId:'candidate',key:'synthetic-candidate'}));
    assert.deepEqual(await readFile(path),bytes);
    assert.equal(secrets.entries.size,1);
    assert.equal(await store.credential(id),input.key);
    assert.deepEqual((await readdir(root)).sort(),['profiles.json']);
  } finally { await release(); }
  const recovered = await store.activate(id,1,{defaultModelId:'ready-model'});
  assert.equal(recovered.revision,2);
  assert.equal(recovered.lastSelectedProfileId,id);
});

test('independent processes serialize mutations and stale revision cannot overwrite winner', async t => {
  const {root,store} = await fixture(t);
  const original = await store.add(input);
  const id = Object.keys(original.profiles)[0];
  const module = new URL('../src/profiles.ts',import.meta.url).href;
  const script = `import {ProfileStore} from ${JSON.stringify(module)};
    const s=new ProfileStore(process.argv[1],{put:async()=>{throw Error('unused')},get:async()=>{throw Error('unused')},remove:async()=>{}});
    const reply=x=>process.stdout.write(JSON.stringify(x));
    try { const i=await s.update(process.argv[2],{localAlias:process.argv[3]},1); reply({ok:true,revision:i.revision}); }
    catch(e) {reply({ok:false,kind:e.constructor.name});}`;
  const run = (label: string) => new Promise<{ok:boolean;revision?:number;kind?:string}>((resolveResult,reject) => {
    const child = spawn(process.execPath,['--import','tsx','--input-type=module','-e',script,root,id,label],{stdio:['ignore','pipe','pipe'],env:process.env,windowsHide:true});
    let output = ''; let error = '';
    child.stdout.on('data',data => { output+=data; });
    child.stderr.on('data',data => { error+=data; });
    child.on('error',reject);
    child.on('close',code => { if(code !== 0) reject(new Error(error)); else resolveResult(JSON.parse(output)); });
  });
  const results = await Promise.all([run('first'),run('second')]);
  assert.equal(results.filter(r => r.ok).length,1);
  assert.equal(results.filter(r => r.kind === 'StoreBusyError' || r.kind === 'RevisionConflictError').length,1);
  assert.equal((await store.read()).revision,2);
  assert.equal((await run('stale')).kind,'RevisionConflictError');
  assert.equal((await store.read()).revision,2);
});

test('killed writer preserves the committed index and never auto-reclaims its dead lock', async t => {
  const {root,store} = await fixture(t);
  const original = await store.add(input);
  const bytes = await readFile(join(root,'profiles.json'));
  const module = new URL('../src/profiles.ts',import.meta.url).href;
  const script = `import {ProfileStore} from ${JSON.stringify(module)};
    const s=new ProfileStore(process.argv[1],{put:async()=>{process.stdout.write('LOCKED'); await new Promise(()=>{setInterval(()=>{},1000)});},get:async()=>'',remove:async()=>{}});
    await s.add({baseUrl:'https://crash.invalid/v1',key:'synthetic-crash-key',nameSyncStatus:'pending'});`;
  const child = spawn(process.execPath,['--import','tsx','--input-type=module','-e',script,root],{stdio:['ignore','pipe','pipe'],env:process.env,windowsHide:true});
  const closed = once(child,'close');
  const [data] = await once(child.stdout,'data');
  assert.equal(data.toString(),'LOCKED');
  child.kill();
  await closed;
  assert.deepEqual(await readFile(join(root,'profiles.json')),bytes);
  assert.deepEqual(await store.read(),original);
  await assert.rejects(store.activate(Object.keys(original.profiles)[0],1),/锁/);
  assert.deepEqual(await readFile(join(root,'profiles.json')),bytes);
});

test('unknown profile platforms fail closed even when no index exists', async t => {
  const {root,secrets} = await fixture(t);
  const descriptor = Object.getOwnPropertyDescriptor(process,'platform')!;
  try {
    Object.defineProperty(process,'platform',{value:'unknown',configurable:true});
    await assert.rejects(async () => new ProfileStore(root,secrets).read());
  } finally { Object.defineProperty(process,'platform',descriptor); }
});

test('read rejects an absent root below a junction without creating files', async t => {
  const {root,secrets} = await fixture(t);
  const outside = root + '-outside';
  await mkdir(outside);
  await symlink(outside,root,'junction');
  await assert.rejects(new ProfileStore(join(root,'absent'),secrets).read());
  assert.deepEqual(await readdir(outside),[]);
});

test('failed write never unlinks an unowned replacement temporary file', async t => {
  const {root,store} = await fixture(t);
  const original = await store.add(input);
  const id = Object.keys(original.profiles)[0];
  const renameOriginal = fsPromises.rename, spawnOriginal = childProcess.spawn;
  let replacement = '';
  let owned = '';
  const substitute = async (source:string) => {
    replacement = source;
    owned = replacement + '.owned';
    await renameOriginal(source,owned);
    await writeFile(replacement,'unowned-marker');
  };
  fsPromises.rename = async source => { await substitute(source.toString()); throw new Error('synthetic failure'); };
  childProcess.spawn = ((...args:Parameters<typeof childProcess.spawn>) => {
    const child = Reflect.apply(spawnOriginal,childProcess,args);
    if ((args[1] as string[]).includes('publish')) {
      const stdin = child.stdin!;
      const end = stdin.end.bind(stdin);
      stdin.end = ((data:string) => {
        const request = JSON.parse(Buffer.from(data,'base64').toString('utf8'));
        void substitute(request.source).then(()=>end(data)).catch(error=>child.emit('error',error));
        return stdin;
      }) as typeof stdin.end;
    }
    return child;
  }) as typeof childProcess.spawn;
  syncBuiltinESMExports();
  try { await assert.rejects(store.activate(id,1,{defaultModelId:'new'})); }
  finally { fsPromises.rename=renameOriginal; childProcess.spawn=spawnOriginal; syncBuiltinESMExports(); }
  assert.ok(replacement,'the current publication boundary must be reached');
  assert.equal(await readFile(replacement,'utf8'),'unowned-marker');
  assert.ok((await readFile(owned)).length > 0);
  assert.deepEqual(await store.read(),original);
});

test('invalid UTF8 index is refused rather than silently changing a persisted name', async t => {
  const {root,store} = await fixture(t);
  const original = await store.add({...input,serverName:'Utf8Marker'});
  const path = join(root,'profiles.json');
  const bytes = await readFile(path);
  const offset = bytes.indexOf(Buffer.from('Utf8Marker'));
  assert.ok(offset >= 0);
  bytes[offset] = 0xff;
  await writeFile(path,bytes);
  await assert.rejects(store.read(),/索引/);
  assert.deepEqual(await readFile(path),bytes);
  assert.equal(original.revision,1);
});

test('add persists a non-secret UUID index without selecting a profile', async t => {
  const {root, store, secrets} = await fixture(t);
  assert.deepEqual(await store.read(), {schemaVersion:1, revision:0, lastSelectedProfileId:null, profiles:{}});
  await assert.rejects(readdir(root), {code:'ENOENT'});
  const index = await store.add(input);
  assert.equal(index.revision, 1);
  assert.equal(index.lastSelectedProfileId, null);
  const [id] = Object.keys(index.profiles);
  assert.match(id, /^[0-9a-f-]{36}$/);
  assert.equal(index.profiles[id].id, id);
  assert.equal(index.profiles[id].baseUrl, 'https://example.invalid/proxy/v1');
  assert.equal(await store.credential(id), input.key);
  const disk = await readFile(join(root,'profiles.json'),'utf8');
  assert.equal(disk.includes(input.key),false);
  assert.deepEqual(await new ProfileStore(root,secrets).read(), index);
});
