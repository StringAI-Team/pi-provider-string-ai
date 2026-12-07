import assert from 'node:assert/strict';
import test from 'node:test';
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { childEnvironment, createSandbox, repository } from './sandbox.js';
import { getBundledModelProfiles } from '../../src/model-profiles.js';

for (const { source, modelId, api } of [
  { source: 'openai' }, { source: 'anthropic' }, { source: 'xai' },
  ...['future-catalog-chat', 'grok-4.7-fast', 'grok-4.7-build-fast'].map(modelId => ({ source: 'catalog', modelId, api: 'openai-completions' })),
  ...getBundledModelProfiles().filter(entry => entry.source === 'plugin-reference')
    .map(entry => ({ source: entry.referenceProvider, modelId: entry.profile.id, api: entry.profile.api })),
]) {
  test(`真实 manifest 多协议目录、显式选模和文件工具闭环：${modelId ?? source}`, { timeout: 60000 }, () => {
    const sandbox = createSandbox(`multi-${source}`);
    const packageRoot = process.env.STRING_AI_TEST_PACKAGE_ROOT ?? join(sandbox.root, 'package');
    if (!process.env.STRING_AI_TEST_PACKAGE_ROOT) {
      mkdirSync(packageRoot); cpSync(join(repository, 'src'), join(packageRoot, 'src'), { recursive: true }); cpSync(join(repository, 'package.json'), join(packageRoot, 'package.json'));
    }
    const input = join(sandbox.root, 'input.json');
    writeFileSync(input, JSON.stringify({ ...sandbox, packageRoot, source, modelId, api }));
    const child = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), fileURLToPath(new URL('./multi-protocol-runner.ts', import.meta.url)), input], { cwd: sandbox.cwd, env: childEnvironment(sandbox), encoding: 'utf8', timeout: 45000, windowsHide: true });
    writeFileSync(join(sandbox.root, 'result.log'), child.stdout + child.stderr);
    assert.equal(child.status, 0, child.stderr + child.stdout);
    const result = JSON.parse(child.stdout.trim()); assert.equal(result.success, true); assert.equal(result.toolResults, 1);
    console.log(JSON.stringify(result));
  });
}
