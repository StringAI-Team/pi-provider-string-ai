import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { gunzipSync } from 'node:zlib';

// 父进程不加载用户配置；只有隔离子进程导入 Pi 宿主。
const { register } = await import('tsx/esm/api');
register();
const { createSandbox, childEnvironment, runHostScenario, repository } = await import('../tests/integration/sandbox.ts');
const sandbox = createSandbox('package');
const env = childEnvironment(sandbox);
const npmCandidates = [process.env.npm_execpath, join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js')].filter(Boolean);
const npmCli = npmCandidates.find((candidate) => existsSync(candidate));
assert.ok(npmCli, 'Cannot locate npm-cli.js beside Node; invoke with npm run or set npm_execpath to the local npm CLI');
const packed = spawnSync(process.execPath, [npmCli, 'pack', '--ignore-scripts', '--offline', '--json',
  '--pack-destination', sandbox.root, repository], {
  cwd: sandbox.cwd, env, encoding: 'utf8', windowsHide: true, timeout: 60_000,
});
writeFileSync(join(sandbox.root, 'npm-pack.stdout.json'), packed.stdout ?? '');
writeFileSync(join(sandbox.root, 'npm-pack.stderr.txt'), packed.stderr ?? '');
assert.equal(packed.status, 0, `npm pack failed: ${packed.stderr}\nEvidence: ${sandbox.root}`);
const metadata = JSON.parse(packed.stdout);
assert.equal(metadata.length, 1);
const files = metadata[0].files.map((entry) => entry.path).sort();
const allowed = (path) => path.startsWith('src/') || ['package.json', 'README.md', 'CHANGELOG.md', 'LICENSE', 'LICENSE.md', 'LICENSE.txt', 'NOTICE'].includes(path);
for (const path of files) {
  assert.ok(allowed(path), `Non-allowlisted package entry: ${path}`);
  assert.ok(!path.split('/').some((part) => ['node_modules', '..', '.', '.git'].includes(part)), `Unsafe package path: ${path}`);
}
for (const required of ['package.json', 'README.md', 'CHANGELOG.md', 'src/index.ts']) assert.ok(files.includes(required), `Required package entry missing: ${required}`);
// Honor the release allowlist; only the reviewed key-library bridge joins the plugin.
const releaseManifest = JSON.parse(readFileSync(join(repository, 'package.json'), 'utf8'));
const sourceFiles = releaseManifest.files.filter((path) => path.startsWith('src/'));
for (const path of sourceFiles) {
  assert.ok(/^src\/[a-z0-9-]+\.ts$/.test(path) || path === 'src/secret-store.ps1', `Unexpected source allowlist entry: ${path}`);
  assert.ok(lstatSync(join(repository, path)).isFile(), `Source must be a regular file: ${path}`);
}
assert.deepEqual(files.filter((path) => path.startsWith('src/')), sourceFiles.sort(), 'All release source files must be included');
const archiveName = metadata[0].filename;
assert.equal(archiveName, archiveName.split(/[\\/]/).at(-1));
const archivePath = join(sandbox.root, archiveName);
const compressed = readFileSync(archivePath);
const archive = gunzipSync(compressed);
const destination = join(sandbox.root, 'unpacked');
mkdirSync(destination);
const extracted = [];
// npm 输出 ustar 普通文件。拒绝链接和不支持的元数据，
// 不使用外部 tar 命令盲目解包不可信条目。
for (let offset = 0; offset + 512 <= archive.length;) {
  const header = archive.subarray(offset, offset + 512); offset += 512;
  if (header.every((byte) => byte === 0)) break;
  const text = (start, end) => header.subarray(start, end).toString('utf8').replace(/\0.*$/s, '');
  const size = Number.parseInt(text(124, 136).trim() || '0', 8);
  assert.ok(Number.isSafeInteger(size) && size >= 0 && offset + size <= archive.length);
  const expectedChecksum = Number.parseInt(text(148, 156).trim(), 8);
  let checksum = 0;
  for (let i = 0; i < 512; i++) checksum += i >= 148 && i < 156 ? 32 : header[i];
  assert.equal(checksum, expectedChecksum, 'Invalid tar header checksum');
  const prefix = text(345, 500); const name = `${prefix ? `${prefix}/` : ''}${text(0, 100)}`;
  const kind = text(156, 157);
  assert.ok(kind === '0' || kind === '', `Unsupported archive entry type ${kind}: ${name}`);
  assert.ok(name.startsWith('package/'));
  const path = name.slice('package/'.length);
  assert.ok(files.includes(path) && allowed(path), `Unexpected archive entry: ${path}`);
  assert.ok(!extracted.includes(path), `Duplicate archive entry: ${path}`);
  const target = resolve(destination, 'package', path);
  assert.ok(target.startsWith(resolve(destination, 'package') + sep), 'Archive path escaped package');
  const content = archive.subarray(offset, offset + size);
  assert.ok(content.equals(readFileSync(join(repository, path))), `Packed bytes differ from source: ${path}`);
  mkdirSync(dirname(target), { recursive: true }); writeFileSync(target, content); extracted.push(path);
  offset += Math.ceil(size / 512) * 512;
}
assert.deepEqual(extracted.sort(), files);
const packageRoot = join(destination, 'package');
assert.equal(existsSync(join(packageRoot, 'node_modules')), false);
const manifest = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
assert.deepEqual(manifest.pi.extensions, ['./src/index.ts']);
const packageReport = { archivePath, sha256: createHash('sha256').update(compressed).digest('hex'), fileCount: files.length,
  files, byteForByteSourceMatch: true, unpackedHasNodeModules: false, npmLifecycleScripts: false, npmRegistryAccess: false };
writeFileSync(join(sandbox.root, 'package-report.json'), JSON.stringify(packageReport, null, 2));
console.log(JSON.stringify({ packageEvidence: sandbox.root, ...packageReport }));
// 同时验证完整显式档案和普通用户原生参考模板，产物中不含宿主补丁。
for (const profileMode of ['explicit', 'builtin']) {
  for (const authMode of ['env', 'login']) {
    const host = await runHostScenario({ packageRoot, authMode, profileMode });
    assert.equal(host.report.responseRequests, 5);
    assert.equal(host.report.transport, 'auto');
    assert.equal(host.report.profileMode, profileMode);
    console.log(JSON.stringify({ result: 'PASS: actual Pi host completed packed-package mock tool loop',
      hostEvidence: host.evidenceDir, report: host.report }));
  }
}

// 使用实际解包产物执行多协议 manifest + 文件工具闭环，不以源码加载代替。
const multiProtocol = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), '--test', '--test-reporter=tap',
  join(repository, 'tests/integration/multi-protocol.test.ts')], {
  cwd: repository, env: { ...env, STRING_AI_TEST_PACKAGE_ROOT: packageRoot }, encoding: 'utf8', windowsHide: true, timeout: 180_000,
});
writeFileSync(join(sandbox.root, 'multi-protocol.log'), (multiProtocol.stdout ?? '') + (multiProtocol.stderr ?? ''));
assert.equal(multiProtocol.status, 0, `Packed multi-protocol integration failed: ${multiProtocol.stderr}\n${multiProtocol.stdout}`);
const { getBundledModelProfiles } = await import('../src/model-profiles.ts');
const cases = 6 + getBundledModelProfiles().filter(entry => entry.source === 'plugin-reference').length;
assert.match(multiProtocol.stdout, new RegExp(`^# tests ${cases}$`, 'm'));
assert.match(multiProtocol.stdout, new RegExp(`^# pass ${cases}$`, 'm'));
assert.match(multiProtocol.stdout, /^# fail 0$/m);
console.log(JSON.stringify({ result: 'PASS: packed multi-protocol manifest + file tool loop', cases }));

const autoCatalog = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), '--test', '--test-reporter=tap',
  join(repository, 'tests/integration/catalog-auto.test.ts')], {
  cwd: repository, env: { ...env, STRING_AI_TEST_PACKAGE_ROOT: packageRoot }, encoding: 'utf8', windowsHide: true, timeout: 120_000,
});
writeFileSync(join(sandbox.root, 'catalog-auto.log'), (autoCatalog.stdout ?? '') + (autoCatalog.stderr ?? ''));
assert.equal(autoCatalog.status, 0, `Packed automatic catalog failed: ${autoCatalog.stdout} ${autoCatalog.stderr}`);
assert.match(autoCatalog.stdout, /^# pass 2$/m);
console.log(JSON.stringify({ result: 'PASS: packed startup catalog discovery, native Key rotation and revocation', cases: 2 }));

// Verify the named-key path from the same tarball, including the static DPAPI bridge.
if (process.platform === 'win32') {
  const savedKeys = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), '--test', '--test-reporter=tap',
    join(repository, 'tests/integration/saved-key-login.test.ts')], {
    cwd: repository, env: { ...env, STRING_AI_TEST_PACKAGE_ROOT: packageRoot }, encoding: 'utf8', windowsHide: true, timeout: 180_000,
  });
  writeFileSync(join(sandbox.root, 'saved-key-login.log'), (savedKeys.stdout ?? '') + (savedKeys.stderr ?? ''));
  assert.equal(savedKeys.status, 0, `Packed saved-key integration failed: ${savedKeys.stderr}\n${savedKeys.stdout}`);
  assert.match(savedKeys.stdout, /^# pass 1$/m);
  assert.match(savedKeys.stdout, /^# fail 0$/m);
  console.log(JSON.stringify({ result: 'PASS: packed manifest named-key login + real DPAPI + group isolation' }));
}
