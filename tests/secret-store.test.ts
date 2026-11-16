import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, link, symlink, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import childProcess from 'node:child_process';
import { promisify } from 'node:util';
import fsPromises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
const exec = promisify(execFile);

async function ps(code: string, target: string): Promise<string> {
  // Match the production bridge; PowerShell 7's PSModulePath breaks Windows PowerShell's Get-Acl.
  const env: NodeJS.ProcessEnv = { STORE_TEST_PATH: target };
  for (const name of ['SystemRoot', 'SystemDrive', 'WINDIR', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP']) {
    if (process.env[name]) env[name] = process.env[name];
  }
  const result = await exec(join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', "$ErrorActionPreference='Stop'; " + code],
    {env, windowsHide: true});
  assert.equal(result.stderr.trim(), '', 'ACL test probe must not hide PowerShell errors');
  return result.stdout.trim();
}

test('secret ACL is current-user-only and broadening it fails closed', async t => {
  const root = await fixture(t);
  const store = new WindowsSecretStore(root);
  const ref = await store.put('synthetic-acl-probe-key');
  const file = join(root, ref + '.dpapi');
  const privateAcl = await ps(
    '$a=Get-Acl -LiteralPath $env:STORE_TEST_PATH; $sid=[System.Security.Principal.WindowsIdentity]::GetCurrent().User; ' +
    '$rules=@($a.GetAccessRules($true,$true,[System.Security.Principal.SecurityIdentifier])); ' +
    '[pscustomobject]@{protected=$a.AreAccessRulesProtected;ownerMatches=($a.GetOwner([System.Security.Principal.SecurityIdentifier]).Value -eq $sid.Value);ruleCount=$rules.Count;foreignRules=@($rules | Where-Object {$_.IdentityReference.Value -ne $sid.Value}).Count;inheritedRules=@($rules | Where-Object {$_.IsInherited}).Count} | ConvertTo-Json -Compress', file);
  assert.deepEqual(JSON.parse(privateAcl), {protected:true, ownerMatches:true, ruleCount:1, foreignRules:0, inheritedRules:0});
  await ps('$p=$env:STORE_TEST_PATH; $a=Get-Acl -LiteralPath $p; $s=New-Object System.Security.Principal.SecurityIdentifier("S-1-1-0"); $r=New-Object System.Security.AccessControl.FileSystemAccessRule($s,"Read","Allow"); $a.AddAccessRule($r); Set-Acl -LiteralPath $p -AclObject $a', file);
  await assert.rejects(store.get(ref), /存储|权限|不安全/);
});
import { WindowsSecretStore, secureNewPath, privateDirectory } from '../src/secret-store.js';

test('L2 ACL setting rejects directory replacement without another bridge', async t => {
  const root = await fixture(t);
  const spawnOriginal = childProcess.spawn;
  let injected = false, launches = 0;
  childProcess.spawn = ((...args:Parameters<typeof childProcess.spawn>) => {
    const child = Reflect.apply(spawnOriginal,childProcess,args);
    if ((args[1] as string[]).includes('-Operation')) launches++;
    if ((args[1] as string[]).includes('acl-set')) {
      const emit = child.emit.bind(child);
      child.emit = ((event:string,...values:unknown[]) => {
        if (event === 'close' && values[0] === 0 && !injected) {
          injected = true;
          void (async () => {
            await fsPromises.rename(root,root+'.owned');
            await mkdir(root);
            emit(event,...values);
          })().catch(error=>child.emit('error',error));
          return true;
        }
        return emit(event,...values);
      }) as typeof child.emit;
    }
    return child;
  }) as typeof childProcess.spawn;
  syncBuiltinESMExports();
  try { await assert.rejects(privateDirectory(root),/存储|不安全/); }
  finally { childProcess.spawn = spawnOriginal; syncBuiltinESMExports(); }
  assert.equal(injected,true);
  assert.equal(launches,1,'identity checking must not add another ACL process');
  assert.deepEqual(await readdir(root),[]);
  assert.deepEqual(await readdir(root+'.owned'),[]);
});

test('S1 read rejects a ciphertext path replaced immediately after ACL verification', async t => {
  const root = await fixture(t);
  const store = new WindowsSecretStore(root);
  const ref = await store.put('synthetic-acl-race-key');
  const path = join(root,ref + '.dpapi');
  const bytes = await readFile(path);
  const spawnOriginal = childProcess.spawn;
  let injected = false;
  childProcess.spawn = ((...args: Parameters<typeof childProcess.spawn>) => {
    const child = Reflect.apply(spawnOriginal,childProcess,args);
    const argv = args[1] as string[];
    if (argv.includes('-Operation') && argv.some(v => v.startsWith('acl-check'))) {
      let input = '';
      const end = child.stdin!.end.bind(child.stdin);
      child.stdin!.end = ((value: string) => { input = Buffer.from(value,'base64').toString('utf8'); if (input.startsWith('[')) input = JSON.parse(input).join('\n'); return end(value); }) as NonNullable<typeof child.stdin>['end'];
      const emit = child.emit.bind(child);
      child.emit = ((event: string, ...values: unknown[]) => {
        if (event === 'close' && values[0] === 0 && input.includes(path) && !injected) {
          injected = true;
          void (async () => {
            await fsPromises.rename(path,path+'.owned');
            await writeFile(path,bytes,{flag:'wx',mode:0o600});
            emit(event,...values);
          })().catch(error => child.emit('error',error));
          return true;
        }
        return emit(event,...values);
      }) as typeof child.emit;
    }
    return child;
  }) as typeof childProcess.spawn;
  syncBuiltinESMExports();
  try { await assert.rejects(store.get(ref),/存储|不安全/); }
  finally { childProcess.spawn = spawnOriginal; syncBuiltinESMExports(); }
  assert.equal(injected,true,'real ACL completion must be reached');
  await assert.rejects(store.get(ref));
  assert.deepEqual(await readFile(path),bytes);
  assert.deepEqual(await readFile(path+'.owned'),bytes);
});

async function fixture(t: import('node:test').TestContext) {
  assert.ok(process.env.TMPDIR, 'Tests require explicit scratch TMPDIR');
  const dir = await mkdtemp(join(process.env.TMPDIR, 'string-secret-test-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  return join(dir, 'vault');
}

test('rejects invalid key bounds and unsafe references without writing', async t => {
  const root = await fixture(t);
  const store = new WindowsSecretStore(root);
  for (const key of ['', 'x'.repeat(8193), 'synthetic\nline', 'synthetic\u0000nul']) {
    await assert.rejects(store.put(key), /Key 格式或长度无效/);
  }
  for (const ref of ['../other', '', 'x:stream', 'not-a-uuid']) {
    await assert.rejects(store.get(ref), /秘密记录引用无效/);
    await assert.rejects(store.remove(ref), /秘密记录引用无效/);
  }
  await assert.rejects(readdir(root), {code:'ENOENT'});
});

test('linked paths and hard-linked records are refused without touching outside files', async t => {
  const root = await fixture(t);
  const store = new WindowsSecretStore(root);
  const ref = await store.put('synthetic-links-only');
  const path = join(root,ref + '.dpapi');
  const outside = root + '-outside';
  await mkdir(outside);
  await link(path,join(outside,'hardlink'));
  await assert.rejects(store.get(ref));
  await assert.rejects(store.remove(ref));
  const bytes = await readFile(path);
  assert.deepEqual(await readFile(join(outside,'hardlink')),bytes);
  await rm(join(outside,'hardlink'));
  const junction = root + '-junction';
  await symlink(root,junction,'junction');
  await assert.rejects(new WindowsSecretStore(junction).get(ref));
  await assert.rejects(new WindowsSecretStore(join(junction,'nested')).put('synthetic-no-follow'));
  assert.equal(await store.get(ref),'synthetic-links-only');
});

test('tampered DPAPI payload fails without plaintext fallback or child diagnostics', async t => {
  const root = await fixture(t);
  const store = new WindowsSecretStore(root);
  const key = 'synthetic-tamper-key';
  const ref = await store.put(key);
  const path = join(root,ref + '.dpapi');
  const encrypted = await readFile(path);
  encrypted[Math.floor(encrypted.length/2)] ^= 0x80;
  await writeFile(path,encrypted);
  await assert.rejects(store.get(ref), e => e instanceof Error && !e.message.includes(key) && !e.message.includes('CryptographicException'));
  assert.deepEqual(await readFile(path),encrypted);
});

test('S1 secret publication rejects a substituted temporary file before any record is published', async t => {
  const root = await fixture(t);
  const store = new WindowsSecretStore(root);
  const originalRef = await store.put('synthetic-existing-record');
  const original = await readFile(join(root,originalRef+'.dpapi'));
  const open = fsPromises.open;
  let replacement = '';
  fsPromises.open = async (...args: Parameters<typeof fsPromises.open>) => {
    const handle = await open(...args);
    if (args[1] === 'wx' && args[0].toString().endsWith('.tmp')) {
      const close = handle.close.bind(handle);
      handle.close = async () => {
        await close();
        replacement = args[0].toString();
        await fsPromises.rename(replacement,replacement+'.owned');
        await writeFile(replacement,'UNOWNED-SECRET',{flag:'wx',mode:0o600});
        await secureNewPath(replacement,'file');
      };
    }
    return handle;
  };
  syncBuiltinESMExports();
  try { await assert.rejects(store.put('synthetic-new-record')); }
  finally { fsPromises.open=open; syncBuiltinESMExports(); }
  assert.ok(replacement);
  assert.deepEqual((await readdir(root)).filter(f=>f.endsWith('.dpapi')),[originalRef+'.dpapi']);
  assert.equal(await readFile(replacement,'utf8'),'UNOWNED-SECRET');
  assert.ok((await readFile(replacement+'.owned')).length > 0);
  assert.deepEqual(await readFile(join(root,originalRef+'.dpapi')),original);
  assert.equal(await store.get(originalRef),'synthetic-existing-record');
});

test('failed secret publication leaves the old record and removes only its own temporary file', async t => {
  const root = await fixture(t);
  const store = new WindowsSecretStore(root);
  const ref = await store.put('synthetic-existing-record');
  const original = await readFile(join(root,ref + '.dpapi'));
  const spawnOriginal = childProcess.spawn;
  let injected = false;
  childProcess.spawn = ((...args:Parameters<typeof childProcess.spawn>) => {
    const child = Reflect.apply(spawnOriginal,childProcess,args);
    if ((args[1] as string[]).includes('publish')) {
      const stdin = child.stdin!;
      const end = stdin.end.bind(stdin);
      stdin.end = ((data:string) => {
        const request = JSON.parse(Buffer.from(data,'base64').toString('utf8'));
        // A real existing private target forces native no-replace publication to fail.
        request.destination = join(root,ref+'.dpapi'); injected = true;
        return end(Buffer.from(JSON.stringify(request)).toString('base64'));
      }) as typeof stdin.end;
    }
    return child;
  }) as typeof childProcess.spawn;
  syncBuiltinESMExports();
  try { await assert.rejects(store.put('synthetic-failing-record')); }
  finally { childProcess.spawn = spawnOriginal; syncBuiltinESMExports(); }
  assert.equal(injected,true,'real native publication must be reached');
  assert.deepEqual(await readdir(root),[ref + '.dpapi']);
  assert.deepEqual(await readFile(join(root,ref + '.dpapi')),original);
  assert.equal(await store.get(ref),'synthetic-existing-record');
});

test('real bridge passes secret only through stdin and creates files with mode 0600', async t => {
  const root = await fixture(t);
  const key = 'synthetic-argv-proof-中文-$()';
  const encoded = Buffer.from(key).toString('base64');
  const calls: unknown[] = [];
  const modes: unknown[] = [];
  const spawnOriginal = childProcess.spawn;
  const openOriginal = fsPromises.open;
  childProcess.spawn = ((...args: Parameters<typeof childProcess.spawn>) => {
    calls.push(args);
    return Reflect.apply(spawnOriginal,childProcess,args);
  }) as typeof childProcess.spawn;
  fsPromises.open = async (...args: Parameters<typeof fsPromises.open>) => {
    if (args[1] === 'wx') modes.push(args[2]);
    return openOriginal(...args);
  };
  syncBuiltinESMExports();
  try {
    const store = new WindowsSecretStore(root);
    const ref = await store.put(key);
    assert.equal(await store.get(ref),key);
  } finally {
    childProcess.spawn = spawnOriginal;
    fsPromises.open = openOriginal;
    syncBuiltinESMExports();
  }
  assert.ok(calls.length >= 2);
  const serialized = JSON.stringify(calls);
  assert.equal(serialized.includes(key),false);
  assert.equal(serialized.includes(encoded),false);
  assert.deepEqual(modes,[0o600]);
});

test('unsupported platforms reject protected storage instead of falling back', async () => {
  const descriptor = Object.getOwnPropertyDescriptor(process,'platform')!;
  try {
    Object.defineProperty(process,'platform',{value:'unknown',configurable:true});
    assert.throws(() => new WindowsSecretStore('unused'));
  } finally { Object.defineProperty(process,'platform',descriptor); }
});

test('bounded file reading handles short reads until EOF without truncating the secret', async t => {
  const root = await fixture(t);
  const store = new WindowsSecretStore(root);
  const ref = await store.put('synthetic-short-read-content');
  const openOriginal = fsPromises.open;
  fsPromises.open = async (...args: Parameters<typeof fsPromises.open>) => {
    const handle = await openOriginal(...args);
    if (args[0].toString().endsWith('.dpapi')) {
      const originalRead = handle.read.bind(handle);
      handle.read = ((buffer: Buffer, offset: number, length: number, position: number) => originalRead(buffer,offset,Math.min(length,7),position)) as typeof handle.read;
    }
    return handle;
  };
  syncBuiltinESMExports();
  try { assert.equal(await store.get(ref),'synthetic-short-read-content'); }
  finally { fsPromises.open = openOriginal; syncBuiltinESMExports(); }
});

test('real Windows DPAPI protects a synthetic key and restores it after reopening', async t => {
  const root = await fixture(t);
  const key = 'synthetic-only-quote-\"-$()-中文-123456789';
  const store = new WindowsSecretStore(root);
  const ref = await store.put(key);
  assert.match(ref, /^[0-9a-f-]{36}$/);
  const entries = await readdir(root);
  assert.deepEqual(entries, [ref + '.dpapi']);
  const bytes = await readFile(join(root, entries[0]));
  assert.equal(bytes.includes(Buffer.from(key)), false);
  assert.equal(await new WindowsSecretStore(root).get(ref), key);
  await store.remove(ref);
  assert.deepEqual(await readdir(root), []);
});
