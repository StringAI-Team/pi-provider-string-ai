import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as guard from './network-guard.mjs';
import { fixture, config, profile } from '../helpers/provider-fixture.ts';
const { PiBackend } = await import(pathToFileURL(join(process.env.TEST_PERCHO, 'packages/backend/src/pi-backend.ts')).href);
const f = await fixture(); guard.allowFixturePort(new URL(f.baseUrl).port);
const agent = process.env.PI_CODING_AGENT_DIR, cwd = process.env.TEST_WORK;
writeFileSync(join(agent, 'string-ai.json'), JSON.stringify(config(f.baseUrl)));
writeFileSync(join(agent, 'auth.json'), JSON.stringify({'string-ai': {type:'api_key',key:'fixture-key-a'}}));
writeFileSync(join(agent, 'settings.json'), JSON.stringify({packages:[process.env.TEST_PACKAGE], enableInstallTelemetry:false, enableAnalytics:false, cacheWarming:'off', retry:{enabled:false}, providerRetry:{maxRetries:0}, compaction:{enabled:false}}));
mkdirSync(join(cwd,'.pi','extensions'),{recursive:true});
const marker=join(cwd,'UNTRUSTED-EXECUTED');
writeFileSync(join(cwd,'.pi','extensions','untrusted.ts'), `import {writeFileSync} from 'node:fs'; export default () => {writeFileSync(${JSON.stringify(marker)},'BAD');};`);
writeFileSync(join(cwd,'.pi','settings.json'),JSON.stringify({packages:[process.env.TEST_PACKAGE],defaultModel:'untrusted-model'}));
const useInferenceFixture = () => {
  f.state.handler = (req, res) => {
    if (req.method === 'GET' && req.url === '/v1/models') { res.end(JSON.stringify({ data: [{ id: profile.id }] })); return; }
    if (req.method === 'GET' && ['/v1/sub2api/balance', '/v1/sub2api/billing', '/v1/sub2api/pricing'].some(p => req.url.startsWith(p))) { res.writeHead(404); res.end('{}'); return; }
    assert.equal(req.method, 'POST'); assert.equal(req.url, '/v1/responses');
    const body = JSON.parse(f.requests.at(-1).body); assert.equal(body.model, profile.id); assert.equal(body.stream, true);
    assert.equal(req.headers.authorization, 'Bearer fixture-key-a');
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const item = { id: 'msg_fixture', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: '隔离回环成功', annotations: [] }] };
    const events = [
      { type: 'response.created', response: { id: 'resp_fixture', status: 'in_progress', output: [] } },
      { type: 'response.output_item.added', output_index: 0, item: { ...item, content: [], status: 'in_progress' } },
      { type: 'response.content_part.added', output_index: 0, content_index: 0, item_id: item.id, part: { type: 'output_text', text: '', annotations: [] } },
      { type: 'response.output_text.delta', output_index: 0, content_index: 0, item_id: item.id, delta: '隔离回环成功' },
      { type: 'response.output_item.done', output_index: 0, item },
      { type: 'response.completed', response: { id: 'resp_fixture', status: 'completed', output: [item], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } },
    ];
    for (const event of events) res.write(`data: ${JSON.stringify(event)}\n\n`); res.end();
  };
};
const prompt = async (target, id) => {
   const before = f.requests.filter(r=>r.method==='POST').length;
   let off; let timer;
   const done = new Promise((resolve,reject)=>{
    timer=setTimeout(()=>reject(new Error('agent terminal timeout')),10000);
    const ends=[];
    off=target.onEvent((sid,e)=>{
     if(sid!==id)return;
     if(e.type==='message_end' && e.message.role==='assistant') ends.push(e.message);
     if(e.type==='agent_end') { clearTimeout(timer); resolve(ends); }
    });
   });
   try {
    await target.prompt(id,'仅本地回环的合成首次请求');
    const ends=await done;
    assert.equal(ends.length,1); assert.equal(ends[0].stopReason,'stop',ends[0].errorMessage);
    assert.equal(ends[0].content.filter(c=>c.type==='text').map(c=>c.text).join(''),'隔离回环成功');
    assert.equal(f.requests.filter(r=>r.method==='POST').length-before,1);
    for(let n=0;n<100 && target.getLoadedSessions().find(s=>s.meta.sessionId===id)?.streaming;n++) await new Promise(r=>setTimeout(r,5));
    assert.equal(target.getLoadedSessions().find(s=>s.meta.sessionId===id)?.streaming,false);
   } finally {clearTimeout(timer);off?.();}
  };

const backend = new PiBackend({defaultCwd:cwd, tools:[], webFetch:false});
try {
 await assert.rejects(fetch('https://example.invalid/guard'), /INTEGRATION_NETWORK_DENIED/);
 await backend.init();
 assert.equal(backend.getLoadedSessions().length, 0);
 assert.equal(existsSync(marker),false,'global activation must not execute project factories');
 const listed = (await backend.listModels()).filter(m=>m.provider==='string-ai');
 assert.deepEqual(listed.map(m=>m.id), [profile.id], 'zero-session cold startup must expose String AI before opening settings');
 assert.equal(f.requests.filter(r=>r.url==='/v1/models').length,1);
 useInferenceFixture();
 const coldFirst=await backend.createSession({cwd,provider:'string-ai',modelId:profile.id});
 await prompt(backend,coldFirst.sessionId);
 assert.equal(f.requests.filter(r=>r.url==='/v1/models').length,1,'cold first request must use ready startup catalog without warmup');
 await backend.closeSession(coldFirst.sessionId);
 assert.equal(backend.getLoadedSessions().length,0);
 // A normal picker read must not supersede an online publication.
 let release; let entered;
 const started = new Promise(r=>entered=r);
 f.state.handler = (req,res) => { assert.equal(req.url,'/v1/models'); entered(); release=()=>res.end(JSON.stringify({data:[]})); };
 const refreshing = backend.settings.listProviders({forceNetwork:true});
 await started;
 const reading = backend.listModels();
 await new Promise(r=>setTimeout(r,50));
 release(); await refreshing; await reading;
 assert.equal((await backend.listModels()).filter(m=>m.provider==='string-ai').length,0, 'accepted online empty catalog must replace the old model');
 assert.equal(backend.modelRuntime.getRegisteredNativeProvider('string-ai').getStatus().lastError,undefined, 'read-only listing cannot reject publication');
 f.state.handler = undefined;
 const stoppedProvider=backend.modelRuntime.getRegisteredNativeProvider('string-ai');
 await backend.shutdown();
 assert.equal(stoppedProvider.canReuse(config(f.baseUrl),false,stoppedProvider.toString()),false);
 const stoppedRequests=f.requests.length;
 await backend.modelRuntime.refresh({providers:['string-ai'],allowNetwork:true});
 assert.equal(f.requests.length,stoppedRequests,'shutdown must revoke its provider and prevent new requests');
 // Install through the real backend and real SDK persistence, redirecting only
 // the external npm source to our local package (no registry or real credentials).
 const settings = JSON.parse(readFileSync(join(agent,'settings.json'),'utf8'));
 settings.packages=[]; writeFileSync(join(agent,'settings.json'),JSON.stringify(settings));
 const installed = new PiBackend({defaultCwd:cwd,tools:[],webFetch:false});
 try {
  await installed.init(); assert.equal((await installed.listModels()).filter(m=>m.provider==='string-ai').length,0);
  const manager = installed.packages.getPackageManager();
  const nativeInstall = manager.installAndPersist.bind(manager);
  manager.installAndPersist = source => { assert.equal(source,'npm:pi-provider-string-ai'); return nativeInstall(process.env.TEST_PACKAGE); };
  await installed.packages.installPackage('pi-provider-string-ai');
  assert.equal(installed.getLoadedSessions().length,0);
  assert.equal((await installed.listModels()).filter(m=>m.provider==='string-ai').length,1,'zero-session install must activate before return');
  const native = installed.modelRuntime.getRegisteredNativeProvider('string-ai');
  const getsBeforeSessions = f.requests.filter(r=>r.url==='/v1/models').length;
  useInferenceFixture();
  const first = await installed.createSession({cwd,provider:'string-ai',modelId:profile.id});
  await prompt(installed, first.sessionId);
  assert.equal(existsSync(marker),false,'untrusted project factory must stay blocked during session construction');
  for(let i=0;i<3;i++) {
   const second = await installed.createSession({cwd,provider:'string-ai',modelId:profile.id});
   assert.equal(installed.modelRuntime.getRegisteredNativeProvider('string-ai'),native);
   await prompt(installed, second.sessionId); await prompt(installed, first.sessionId);
   await installed.closeSession(second.sessionId);
   await installed.reloadIdleSessions(undefined);
   assert.equal(installed.modelRuntime.getRegisteredNativeProvider('string-ai'),native);
   assert.equal((await installed.listModels()).filter(m=>m.provider==='string-ai').length,1);
  }
  await prompt(installed, first.sessionId);
  assert.equal(f.requests.filter(r=>r.url==='/v1/models').length,getsBeforeSessions);
  const heldModel = installed.modelRuntime.getModel('string-ai',profile.id);
  assert.equal(installed.getLoadedSessions().length,1);
  const held = installed.modelRuntime.getRegisteredNativeProvider('string-ai');
  await assert.rejects(installed.packages.removePackage(process.env.TEST_PACKAGE,'user'), /restart/i);
  assert.equal(held.getModels().length,0,'uninstall must revoke the shared provider');
  const countAfterRemove=f.requests.length;
  await installed.modelRuntime.refresh({providers:['string-ai'],allowNetwork:true});
  assert.equal(f.requests.length,countAfterRemove,'revoked provider must not refresh');
  assert.equal((await installed.listModels()).filter(m=>m.provider==='string-ai').length,0);
  assert.equal(held.canReuse(config(f.baseUrl),false,held.toString()),false);
  assert.equal(installed.modelRuntime.getRegisteredNativeProvider('string-ai'),held,'tombstone prevents old sessions reviving registration');
  const refused = await installed.modelRuntime.completeSimple(heldModel,{messages:[]});
  assert.equal(refused.stopReason,'error','held model after uninstall must fail closed');
  assert.equal(f.requests.length,countAfterRemove,'held model must not bypass revoked provider via native fallback');
  await installed.reloadIdleSessions(undefined);
  assert.equal(installed.modelRuntime.getRegisteredNativeProvider('string-ai'),held);
  assert.equal((await installed.closeSession(first.sessionId)).closed,true);
  assert.equal(installed.getLoadedSessions().length,0);
 } finally { await installed.shutdown(); }
 // Explicit offline values must block startup and forced settings refresh.
 for(const value of ['', '0', '1']) {
  process.env.PI_OFFLINE=value;
  settings.packages=[process.env.TEST_PACKAGE]; writeFileSync(join(agent,'settings.json'),JSON.stringify(settings));
  const offline = new PiBackend({defaultCwd:cwd,tools:[],webFetch:false});
  const before=f.requests.length;
  try { await offline.init(); await offline.settings.listProviders({forceNetwork:true});
   assert.equal(f.requests.length,before,'PI_OFFLINE existence must block forced refresh');
   assert.equal(offline.getLoadedSessions().length,0);
  } finally {await offline.shutdown(); delete process.env.PI_OFFLINE;}
 }
 // Disabled and incompatible package/config reloads cannot revive held instances.
 for (const scenario of ['disabled','incompatible']) {
  settings.packages=[process.env.TEST_PACKAGE]; delete settings.extensions;
  writeFileSync(join(agent,'settings.json'),JSON.stringify(settings));
  writeFileSync(join(agent,'string-ai.json'),JSON.stringify(config(f.baseUrl)));
  const changing=new PiBackend({defaultCwd:cwd,tools:[],webFetch:false});
  try {
   await changing.init();
   const old=changing.modelRuntime.getRegisteredNativeProvider('string-ai');
   if(scenario==='disabled') {
    settings.packages=[{source:process.env.TEST_PACKAGE,extensions:[]}];
    writeFileSync(join(agent,'settings.json'),JSON.stringify(settings));
   } else writeFileSync(join(agent,'string-ai.json'),JSON.stringify({...config(f.baseUrl),timeoutMs:12345}));
   await assert.rejects(changing.providerStartup.reload(),/restart/i);
   assert.equal(old.getModels().length,0);
   const count=f.requests.length;
   await changing.modelRuntime.refresh({allowNetwork:true});
   assert.equal(f.requests.length,count);
   assert.equal(changing.modelRuntime.getRegisteredNativeProvider('string-ai'),old);
  } finally { await changing.shutdown(); }
 }
 writeFileSync(join(agent,'string-ai.json'),JSON.stringify(config(f.baseUrl)));
 // The SDK event bus catches handler throws: conflicts must be recorded explicitly.
 settings.packages=[process.env.TEST_PACKAGE]; delete settings.extensions;
 const duplicate=join(agent,'duplicate.ts');
 writeFileSync(duplicate,`export default pi => pi.events.emit('percho:provider-activation:v1',{version:1,id:'string-ai',activate:()=>({deactivate(){}})});`);
 settings.extensions=[duplicate];writeFileSync(join(agent,'settings.json'),JSON.stringify(settings));
 const conflicting=new PiBackend({defaultCwd:cwd,tools:[],webFetch:false});
 try {await assert.rejects(conflicting.init(),/contract conflict/i);} finally {await conflicting.shutdown();}
 delete settings.extensions;
 // Revocation must also hold if a newly enabled extension fails to load.
 delete process.env.PI_OFFLINE;
 settings.packages=[process.env.TEST_PACKAGE]; writeFileSync(join(agent,'settings.json'),JSON.stringify(settings));
 const failure = new PiBackend({defaultCwd:cwd,tools:[],webFetch:false});
 try {
  await failure.init();
  const previous=failure.modelRuntime.getRegisteredNativeProvider('string-ai');
  const bad=join(agent,'broken.ts'); writeFileSync(bad,'export default () => { throw new Error("fixture load failure"); };');
  settings.packages=[]; settings.extensions=[bad]; writeFileSync(join(agent,'settings.json'),JSON.stringify(settings));
  await assert.rejects(failure.providerStartup.reload(),/failed to load/);
  assert.equal(previous.getModels().length,0,'failed reload must revoke old activation rather than leave a removed provider live');
 } finally { await failure.shutdown(); }
 console.log(JSON.stringify({success:true,scope:'actual Percho Backend, real manifest, no sessions',models:listed.length}));
} finally { await backend.dispose(); await f.close(); }
