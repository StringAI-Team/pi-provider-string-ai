import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createModels, InMemoryCredentialStore, InMemoryModelsStore, type ProviderAuthInteraction } from '@earendil-works/pi-ai';
import { createSavedKeyLogin } from '../src/saved-key-login.js';
import { createStringAiProvider } from '../src/provider.js';
import type { AddProfile, ProfileIndex, ProfilePatch } from '../src/profiles.js';
import { config, profile } from './helpers/provider-fixture.js';

const baseUrl = 'https://saved-key.invalid/proxy/v1';
const A = '11111111-1111-4111-8111-111111111111';
const B = '11111111-2222-4222-8222-222222222222';
const keyA = 'synthetic-key-a', keyB = 'synthetic-key-b';

function fixture(t: import('node:test').TestContext) {
  const previousFetch = globalThis.fetch, previousOffline = process.env.PI_OFFLINE;
  delete process.env.PI_OFFLINE;
  t.after(() => { globalThis.fetch = previousFetch; if (previousOffline === undefined) delete process.env.PI_OFFLINE; else process.env.PI_OFFLINE = previousOffline; });
  const index: ProfileIndex = { schemaVersion: 1, revision: 0, lastSelectedProfileId: null, profiles: {} };
  const keys = new Map<string, string>();
  const events: string[] = [], notices: string[] = [], prompts: Parameters<ProviderAuthInteraction['prompt']>[0][] = [];
  const answers: string[] = [];
  const controller = new AbortController();
  const state = { status: 200, data: [{ id: profile.id }], onFetch: async () => {} };
  globalThis.fetch = async (url, options) => {
    assert.equal(url, `${baseUrl}/models`);
    assert.equal(options?.method, 'GET');
    assert.equal(options?.redirect, 'error');
    assert.ok([keyA, keyB].some(key => new Headers(options?.headers).get('authorization') === `Bearer ${key}`));
    events.push('catalog'); await state.onFetch();
    return new Response(JSON.stringify(state.status === 200 ? { data: state.data } : { error: keyA }), { status: state.status });
  };
  function revise(expected: number) { if (index.revision !== expected) throw new Error(keyA); index.revision++; }
  const store = {
    async read() { events.push('read'); return structuredClone(index); },
    async credential(id: string) { events.push('credential'); return keys.get(id)!; },
    async add(input: AddProfile, revision?: number) {
      events.push('add'); if (revision !== undefined) revise(revision); else index.revision++;
      const id = randomUUID(); const { key, ...metadata } = input;
      index.profiles[id] = { ...metadata, id, secretRef: randomUUID() }; keys.set(id, key);
      return structuredClone(index);
    },
    async update(id: string, patch: ProfilePatch, revision: number) {
      events.push('update'); revise(revision); Object.assign(index.profiles[id], patch); return structuredClone(index);
    },
    async remove(id: string, revision: number) {
      events.push('remove'); revise(revision); delete index.profiles[id]; return structuredClone(index);
    },
  };
  const nativeLogin = async (interaction: ProviderAuthInteraction) => {
    events.push('native');
    return { type: 'api_key' as const, key: await interaction.prompt({ type: 'secret', message: 'API Key' }) };
  };
  const interaction: ProviderAuthInteraction = { signal: controller.signal,
    prompt: async prompt => { prompts.push(prompt); const next = answers.shift(); assert.notEqual(next, undefined, 'unexpected prompt'); return next!; },
    notify: event => { assert.equal(event.type, 'info'); notices.push(event.message); },
  };
  const settings = config(baseUrl);
  const login = createSavedKeyLogin(settings, () => store, nativeLogin);
  function seed(id = A, key = keyA, url = baseUrl) {
    index.profiles[id] = { id, baseUrl: url, localAlias: '工作组', nameSyncStatus: 'unsupported', secretRef: randomUUID() };
    keys.set(id, key);
  }
  return { login, store, index, keys, events, notices, prompts, answers, controller, state, interaction, seed, settings, nativeLogin };
}

test('native named login validates catalog before saving; credential never appears in metadata or notices', async t => {
  const f = fixture(t); f.answers.push('add', 'confirm', keyA, '工作组');
  assert.deepEqual(await f.login(f.interaction), { type: 'api_key', key: keyA });
  assert.ok(f.events.indexOf('catalog') < f.events.indexOf('add'));
  const saved = Object.values(f.index.profiles)[0];
  assert.equal(saved.localAlias, '工作组'); assert.equal(saved.nameSyncStatus, 'unsupported');
  assert.equal(f.index.lastSelectedProfileId, null, 'ordinary login must not change launcher selection');
  assert.equal(f.prompts.filter(p => p.type === 'secret').length, 1);
  assert.doesNotMatch(JSON.stringify(f.index) + f.notices.join(''), /synthetic-key-/);
});

test('named Key activation accepts previously unknown catalog models in automatic mode', async t => {
  const f = fixture(t); f.state.data = [{ id: 'future-key-model' }];
  const login = createSavedKeyLogin({ ...f.settings, models: [], autoDiscoverModels: true }, () => f.store, f.nativeLogin);
  f.answers.push('add', 'confirm', keyA, 'New group');
  assert.deepEqual(await login(f.interaction), { type: 'api_key', key: keyA });
  assert.equal(Object.keys(f.index.profiles).length, 1);
  assert.ok(f.notices.some(message => message.includes('1 个可用模型')));
});

test('selecting saved key uses full UUID, rechecks directory, does not ask for secret or mutate library', async t => {
  const f = fixture(t); f.seed(); f.seed(B, keyB); f.answers.push(B, 'confirm');
  const before = structuredClone(f.index);
  assert.deepEqual(await f.login(f.interaction), { type: 'api_key', key: keyB });
  const menu = f.prompts[0]; assert.equal(menu.type, 'select');
  assert.ok(menu.options.some(p => p.id === A && p.label.includes(A)));
  assert.ok(menu.options.some(p => p.id === B && p.label.includes(B)));
  assert.equal(f.prompts.some(p => p.type === 'secret'), false);
  assert.deepEqual(f.index, before);
  assert.equal(f.events.filter(e => e === 'catalog').length, 1);
});

test('ordinary login remains available without persisting to named library or sending directory request', async t => {
  const f = fixture(t); f.answers.push('once', keyA);
  assert.deepEqual(await f.login(f.interaction), { type: 'api_key', key: keyA });
  assert.deepEqual(f.index.profiles, {}); assert.equal(f.events.includes('catalog'), false);
});

test('unreadable library requires explicit fallback and does not disable ordinary login', async t => {
  const f = fixture(t); f.store.read = async () => { throw new Error(keyA); };
  f.answers.push('once', keyB);
  assert.deepEqual(await f.login(f.interaction), { type: 'api_key', key: keyB });
  assert.equal(f.events.includes('add'), false); assert.equal(f.events.includes('catalog'), false);
  assert.doesNotMatch(JSON.stringify(f.prompts) + f.notices.join(''), /synthetic/);
});

test('saved keys are scoped to the entire normalized endpoint, not just origin', async t => {
  const f = fixture(t); f.seed(A, keyA, 'https://saved-key.invalid/other/v1'); f.seed(B, keyB, 'https://other.invalid/v1');
  f.answers.push(A);
  await assert.rejects(f.login(f.interaction));
  const menu = f.prompts[0]; assert.equal(menu.type, 'select');
  assert.equal(menu.options.some(p => p.id === A || p.id === B), false);
  assert.equal(f.events.includes('credential'), false); assert.equal(f.events.includes('catalog'), false);
});

for (const status of [401, 403, 429, 503]) {
  test(`directory ${status} preserves saved key and does not return credentials for activation`, async t => {
    const f = fixture(t); f.seed(); f.state.status = status; f.answers.push(A, 'confirm');
    const before = structuredClone(f.index);
    await assert.rejects(f.login(f.interaction), error => {
      assert.ok(error instanceof Error); assert.doesNotMatch(error.message, /synthetic/); return true;
    });
    assert.deepEqual(f.index, before); assert.equal(f.keys.get(A), keyA);
  });
}

for (const data of [[], [{ id: 'unknown-model' }]]) {
  test(`empty or unsupported catalog (${data.length}) does not save candidate`, async t => {
    const f = fixture(t); f.state.data = data; f.answers.push('add', 'confirm', keyA, '工作组');
    await assert.rejects(f.login(f.interaction), data.length ? /没有匹配的可用能力档案/ : /模型目录为空/);
    assert.equal(f.events.includes('add'), false); assert.deepEqual(f.index.profiles, {});
  });
}

for (const offline of ['', '0', '1']) {
  test(`PI_OFFLINE=${JSON.stringify(offline)} forbids catalog verification and secret access`, async t => {
    const f = fixture(t); f.seed(); process.env.PI_OFFLINE = offline; f.answers.push(A);
    await assert.rejects(f.login(f.interaction), /离线模式/);
    assert.equal(f.events.includes('catalog'), false); assert.equal(f.events.includes('credential'), false);
  });
}

test('cancel before origin confirmation does not read or submit saved credentials', async t => {
  const f = fixture(t); f.seed(); f.answers.push(A, 'cancel');
  await assert.rejects(f.login(f.interaction), { name: 'AbortError', message: 'Login cancelled' });
  assert.equal(f.events.includes('credential'), false); assert.equal(f.events.includes('catalog'), false);
});

test('native dialog Escape retains cancellation semantics without exposing arbitrary errors', async t => {
  const f = fixture(t);
  f.interaction.prompt = async () => { throw new Error('Login cancelled'); };
  await assert.rejects(f.login(f.interaction), { name: 'AbortError' });
  assert.equal(f.events.includes('catalog'), false);
  assert.equal(f.events.includes('add'), false);
});

test('late catalog and concurrent changes cannot activate or persist a stale selection', async t => {
  const f = fixture(t); f.seed(); f.answers.push(A, 'confirm'); f.state.onFetch = async () => { f.index.revision++; };
  await assert.rejects(f.login(f.interaction));
  f.answers.push('add', 'confirm', keyA, '新组'); f.state.onFetch = async () => { f.controller.abort(); };
  await assert.rejects(f.login(f.interaction), { name: 'AbortError' });
  assert.equal(f.events.includes('add'), false);
});

test('rename and remove never activate or send requests; display names cannot inject terminal controls', async t => {
  const f = fixture(t); f.seed(); f.answers.push('rename', A, '\x1b[31m新组\x1b[0m\u202e', 'remove', A, 'confirm', 'cancel');
  await assert.rejects(f.login(f.interaction), { name: 'AbortError' });
  const renamedMenu = f.prompts[3]; assert.equal(renamedMenu.type, 'select');
  assert.match(renamedMenu.options[0].label, /^新组 /);
  assert.deepEqual(f.index.profiles, {});
  assert.equal(f.events.includes('catalog'), false); assert.equal(f.events.includes('credential'), false);
  assert.equal(f.keys.get(A), keyA);
});

for (const name of ['', keyA, `my ${keyA}`]) {
  test(`invalid local name (${name.length} characters) is never persisted`, async t => {
    const f = fixture(t); f.answers.push('add', 'confirm', keyA, name);
    await assert.rejects(f.login(f.interaction), /名称不能为空/);
    assert.equal(f.events.includes('add'), false); assert.equal(f.events.includes('catalog'), false);
    assert.doesNotMatch(f.notices.join(''), /synthetic/);
  });
}

test('storage failure reports fixed text, never leaks secret or claims activation succeeded', async t => {
  const f = fixture(t); f.answers.push('add', 'confirm', keyA, '工作组');
  f.store.add = async () => { throw new Error(keyA); };
  await assert.rejects(f.login(f.interaction), error => {
    assert.ok(error instanceof Error); assert.doesNotMatch(error.message, /synthetic/); assert.match(error.message, /保存状态可能需核实/); return true;
  });
  assert.equal(f.notices.some(n => n.includes('已确认')), false);
});

test('real Models login keeps groups disjoint; failed new-key confirmation preserves current identity', async t => {
  const f = fixture(t); f.seed(); f.seed(B, keyB);
  const settings = { ...f.settings, models: [profile, { ...profile, id: 'group-b-model' }] };
  const provider = createStringAiProvider(settings);
  provider.auth.apiKey!.login = createSavedKeyLogin(settings, () => f.store, f.nativeLogin);
  const credentials = new InMemoryCredentialStore();
  await credentials.modify('other-provider', async () => ({ type: 'api_key', key: 'other-secret' }));
  const models = createModels({ credentials, modelsStore: new InMemoryModelsStore(), authContext: { env: async () => undefined, fileExists: async () => false } });
  models.setProvider(provider);
  f.answers.push(A, 'confirm');
  await models.login('string-ai', 'api_key', f.interaction);
  await models.refresh({ allowNetwork: true, force: true });
  assert.deepEqual((await models.getAvailable('string-ai')).map(m => m.id), [profile.id]);
  f.answers.push(B, 'confirm'); f.state.data = [{ id: 'group-b-model' }];
  await models.login('string-ai', 'api_key', f.interaction);
  assert.deepEqual(await models.getAvailable('string-ai'), [], 'old group must disappear before new catalog publication');
  await models.refresh({ allowNetwork: true, force: true });
  assert.deepEqual((await models.getAvailable('string-ai')).map(m => m.id), ['group-b-model']);
  f.answers.push(A, 'confirm'); f.state.status = 401;
  await assert.rejects(models.login('string-ai', 'api_key', f.interaction));
  assert.deepEqual(await credentials.read('string-ai'), { type: 'api_key', key: keyB });
  assert.deepEqual(await credentials.read('other-provider'), { type: 'api_key', key: 'other-secret' });
});
