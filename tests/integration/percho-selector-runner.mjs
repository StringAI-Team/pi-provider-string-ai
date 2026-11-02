import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import {createServer} from 'node:http';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {join} from 'node:path';
const input=JSON.parse(readFileSync(process.env.PROBE_INPUT,'utf8'));
const load=p=>import(pathToFileURL(p).href);
const guard=await load(input.guard);
const sdk=await load(join(input.host,'node_modules/@earendil-works/pi-coding-agent/dist/index.js'));
const ai=await load(join(input.host,'node_modules/@earendil-works/pi-ai/dist/index.js'));
const builtins=await load(join(input.host,'node_modules/@earendil-works/pi-ai/dist/providers/all.js'));
const {makeBackend,picker}=await load(input.seam);
const requests=[],records=[],counts={created:0,reloaded:0,closed:0,streamOverlaps:0,toolResults:0};
let gateNext=false,toolNext=false,heldResponse,streamStarted,holdCatalog=false,catalogEntered,releaseCatalog;
const server=createServer(async(req,res)=>{
 let body='';for await(const c of req)body+=c;
 requests.push({method:req.method,path:req.url});
 if(req.method==='GET'&&req.url==='/v1/models'){if(holdCatalog){holdCatalog=false;catalogEntered?.();await new Promise(r=>{releaseCatalog=r;});}res.setHeader('Content-Type','application/json');res.end(JSON.stringify({data:[{id:'fixture-model'}]}));return;}
 if(req.method==='GET'&&['/v1/sub2api/balance','/v1/sub2api/billing','/v1/sub2api/pricing'].some(p=>req.url.startsWith(p))){res.writeHead(404);res.end('{}');return;}
 if(req.method!=='POST'||req.url!=='/v1/responses'){res.writeHead(500);res.end('unexpected path');return;}
 const parsed=JSON.parse(body); if(body.includes('function_call_output')) assert.ok(body.includes('fixture-file-content')); const tool=toolNext; toolNext=false;requests.at(-1).probeIds=[...body.matchAll(/probe-\d+-end/g)].map(x=>x[0]);assert.equal(parsed.model,'fixture-model');assert.equal(parsed.stream,true);
 res.writeHead(200,{'Content-Type':'text/event-stream'});
 const item={id:'msg_fixture',type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:'本地模拟成功',annotations:[]}]};
 const send=e=>res.write('data: '+JSON.stringify(e)+'\n\n');
 send({type:'response.created',response:{id:'resp_fixture',status:'in_progress',output:[]}});
 send({type:'response.output_item.added',output_index:0,item:{...item,status:'in_progress',content:[]}});
 send({type:'response.content_part.added',item_id:item.id,output_index:0,content_index:0,part:{type:'output_text',text:'',annotations:[]}});
 send({type:'response.output_text.delta',item_id:item.id,output_index:0,content_index:0,delta:'本地模拟成功'});
 const finish=()=>{send({type:'response.output_item.done',output_index:0,item}); const call={type:'function_call',id:'fc_read',call_id:'call_read',name:'read',arguments:JSON.stringify({path:'fixture.txt'}),status:'completed'}; if(tool){send({type:'response.output_item.added',output_index:1,item:{...call,arguments:'',status:'in_progress'}});send({type:'response.function_call_arguments.delta',output_index:1,item_id:call.id,delta:call.arguments});send({type:'response.output_item.done',output_index:1,item:call});} send({type:'response.completed',response:{id:'resp_fixture',status:'completed',output:tool?[item,call]:[item],usage:{input_tokens:2,output_tokens:1,total_tokens:3,input_tokens_details:{cached_tokens:0}}}});res.end();};
 if(gateNext){gateNext=false;heldResponse=finish;streamStarted?.();}else finish();
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
guard.allowFixturePort(server.address().port);
await assert.rejects(fetch('https://example.invalid/guard'),/INTEGRATION_NETWORK_DENIED/);
const baseUrl=`http://127.0.0.1:${server.address().port}/v1`;
const profile={id:'fixture-model',name:'隔离模拟模型',contextWindow:8192,maxTokens:512,reasoning:false,input:['text'],cost:{input:1,output:2,cacheRead:0,cacheWrite:0},evidence:'fixture only'};
const home=process.env.PI_CODING_AGENT_DIR;mkdirSync(home,{recursive:true});
writeFileSync(join(home,'fixture.txt'),'fixture-file-content');
writeFileSync(join(home,'string-ai.json'),JSON.stringify({version:1,baseUrl,models:[profile],allowInsecureLocalhost:true,timeoutMs:2000}));
const postCount=()=>requests.filter(x=>x.method==='POST').length;
const getCount=()=>requests.filter(x=>x.path==='/v1/models').length;
const selected=s=>s.model?{id:s.model.id,provider:s.model.provider}:null;
const stringModels=a=>a.filter(m=>m.provider==='string-ai').map(m=>m.id);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function context(){
 const credentials=new ai.InMemoryCredentialStore();await credentials.modify('string-ai',async()=>({type:'api_key',key:'fixture-only-not-real'}));
 const runtime=await sdk.ModelRuntime.create({credentials,modelsStore:new ai.InMemoryModelsStore(),modelsPath:null,catalogBaseUrl:baseUrl,allowModelNetwork:false});
 const sessions=new Set(),notices=[]; const backend=makeBackend(runtime,{...builtins,...ai});
 async function create(model){
  const priorProvider=runtime.getRegisteredNativeProvider('string-ai');
  const settings=sdk.SettingsManager.inMemory({enableInstallTelemetry:false,enableAnalytics:false,cacheWarming:'off',retry:{enabled:false},providerRetry:{maxRetries:0},compaction:{enabled:false},defaultProvider:'string-ai',defaultModel:'fixture-model'});
  const loader=new sdk.DefaultResourceLoader({cwd:home,agentDir:home,settingsManager:settings,additionalExtensionPaths:[input.packageRoot],noExtensions:true,noSkills:true,noPromptTemplates:true,noThemes:true,noContextFiles:true});
  await loader.reload();assert.deepEqual(loader.getExtensions().errors,[]);
  const result=await sdk.createAgentSession({cwd:home,agentDir:home,modelRuntime:runtime,...(model?{model}:{}),resourceLoader:loader,settingsManager:settings,tools:['read'],sessionManager:sdk.SessionManager.inMemory(home)});
  const s=result.session;sessions.add(s);counts.created++;
  await s.bindExtensions({mode:'rpc',uiContext:{notify(text){notices.push(text);},setStatus(){}}});
  records.push({kind:'create',case:currentCase,selected:selected(s),fallback:result.modelFallbackMessage??null,passedModel:!!model,providerReplaced:!!priorProvider&&priorProvider!==runtime.getRegisteredNativeProvider('string-ai'),transport:settings.getTransport(),snapshot:stringModels(runtime.getAvailableSnapshot()),posts:postCount(),gets:getCount()});
  return s;
 }
 async function close(s){if(!sessions.has(s))return;await s.abort();await s.extensionRunner?.emit({type:'session_shutdown'});s.dispose();sessions.delete(s);counts.closed++;}
 async function inspect(label){
  const postsBefore=postCount(),getsBefore=getCount();
  const immediate=stringModels(runtime.getAvailableSnapshot());
  const registry=new sdk.ModelRegistry(runtime);
  const facade=stringModels(registry.getAvailable());
  const available=stringModels(await runtime.getAvailable('string-ai'));
  const allAvailable=stringModels(await runtime.getAvailable());
  const listed=await backend.listModels();const view=picker(listed);
  const row={kind:'catalog',case:currentCase,label,registered:runtime.getRegisteredProviderIds().includes('string-ai'),configured:runtime.getProviderAuthStatus('string-ai').configured,immediate,facade,available,allAvailable,percho:listed.filter(m=>m.provider==='string-ai').map(m=>m.id),picker:view,postDelta:postCount()-postsBefore,getDelta:getCount()-getsBefore,status:runtime.getRegisteredNativeProvider('string-ai').getStatus()};
  records.push(row);return row;
 }
 async function warm(){
  const s=await create(); // initial user bootstrap, not the new-session acceptance path
  await s.prompt('/string-ai-refresh');
  const m=runtime.getModel('string-ai','fixture-model');assert.ok(m,'initial explicit refresh must discover fixture');
  await s.setModel(m);
  const catalog=await inspect('positive-initial-user-refresh');assert.equal(catalog.picker.flat,1);
  good(await request(s,'initial-working-session'));return s;
 }
 return {runtime,credentials,notices,create,inspect,warm,close,cleanup:async()=>{for(const s of [...sessions])await close(s);}};
}
let currentCase='',requestSequence=0;
async function request(s,label){
 const startRequestIndex=requests.length;const probeId=`probe-${++requestSequence}-end`;const events=[];const off=s.subscribe(e=>{if(['message_end','turn_end','agent_end'].includes(e.type))events.push({type:e.type,role:e.message?.role,stop:e.message?.stopReason});});
 let error;try{await s.prompt(`仅回环合成测试，无真实模型 ${probeId}`);}catch(e){error=e.message;}finally{off();}
 const last=s.messages.filter(m=>m.role==='assistant').at(-1);
 const row={kind:'request',case:currentCase,label,selected:selected(s),error:error??last?.errorMessage??null,stop:last?.stopReason??null,text:last?.content.filter(x=>x.type==='text').map(x=>x.text).join('')??null,posts:requests.slice(startRequestIndex).filter(x=>x.method==='POST'&&x.probeIds?.includes(probeId)).length,events};records.push(row);return row;
}
function good(row){assert.equal(row.error,null,JSON.stringify(row));assert.equal(row.stop,'stop');assert.equal(row.text,'本地模拟成功');assert.equal(row.posts,1);assert.equal(row.events.filter(e=>e.type==='message_end'&&e.role==='assistant'&&e.stop==='stop').length,1);assert.equal(row.events.filter(e=>e.type==='turn_end'&&e.stop==='stop').length,1);assert.equal(row.events.filter(e=>e.type==='agent_end').length,1);}
function selectable(row){return row.immediate.length===1&&row.facade.length===1&&row.available.length===1&&row.allAvailable.length===1&&row.percho.length===1&&row.picker.flat===1&&row.postDelta===0&&row.getDelta===0;}
async function scenario(name,fn){await test(name,{timeout:45000},async()=>{currentCase=name;const c=await context();try{await fn(c);}finally{await c.cleanup();}});}
await scenario('A held Model request recovery',async c=>{
 const first=await c.warm();const held=first.model;
 const second=await c.create(held);const before=getCount();
 const old=await request(first,'held-old-after-new');
 records.push({kind:'A-after-first-held',case:currentCase,catalogGets:getCount()-before,nativeModels:c.runtime.getRegisteredNativeProvider('string-ai').getStatus().modelCount});
 const fresh=await request(second,'held-new');
 good(old);good(fresh);
 records.push({kind:'A-recovery',case:currentCase,catalogGets:getCount()-before,nativeModels:c.runtime.getRegisteredNativeProvider('string-ai').getStatus().modelCount});
 assert.equal(c.runtime.getRegisteredNativeProvider('string-ai').getStatus().modelCount,1,'success by bypass is NOT recovery');
});
await scenario('B selector nonempty before any inference after new registration',async c=>{
 await c.warm();await c.create();const before=await c.inspect('immediate-before-inference');await sleep(100);const settled=await c.inspect('100ms-no-inference');
 assert.ok(selectable(before)&&selectable(settled),JSON.stringify({before,settled}));
});
await scenario('C new sessions no injected Model no refresh no setModel',async c=>{
 await c.warm();const firstNew=await c.create();await sleep(100);
 const secondNew=await c.create();await sleep(100);
 const second=await request(secondNew,'second-new-before-any-recovery-no-model-injection');
 const first=await request(firstNew,'first-new-no-model-injection');
 good(first);good(second);
});
await scenario('D create session during real SSE then continue both sessions',async c=>{
 const first=await c.warm();gateNext=true;toolNext=true;
 let opened;const entered=new Promise(r=>{opened=r;});streamStarted=opened;
 let delivered=false;const unsubscribe=first.subscribe(e=>{if(e.type==='message_update'&&e.assistantMessageEvent?.type==='text_delta')delivered=true;});
 const streaming=request(first,'stream-held-open');
 try{
  await Promise.race([entered,sleep(5000).then(()=>{throw Error('SSE did not start');})]);
  // Confirm actual SDK text delivery, not only server response headers.
  for(let n=0;n<100&&!delivered;n++)await sleep(10);
  assert.equal(delivered,true,'SDK must deliver actual current SSE text delta');assert.equal(first.isStreaming,true);counts.streamOverlaps++;
  records.push({kind:'stream-barrier',case:currentCase,delivered,streaming:first.isStreaming});
  const second=await c.create();assert.equal(first.isStreaming,true);
  const catalog=await c.inspect('during-first-SSE-before-second-inference');
  const secondResult=await request(second,'second-during-first-SSE');
  heldResponse();heldResponse=undefined;
  const completed=await streaming;const continued=await request(first,'first-next-turn');const secondNext=await request(second,'second-next-turn');
  assert.equal(completed.error,null);assert.equal(completed.stop,'stop');assert.equal(completed.posts,2);assert.equal(completed.events.filter(e=>e.type==='message_end'&&e.stop==='toolUse').length,1);assert.equal(completed.events.filter(e=>e.type==='agent_end').length,1);const tools=first.messages.filter(m=>m.role==='toolResult');assert.equal(tools.length,1);assert.equal(tools[0].isError,false);counts.toolResults+=tools.length;good(continued);good(secondResult);good(secondNext);
  assert.ok(selectable(catalog),JSON.stringify(catalog));
 }finally{unsubscribe();heldResponse?.();heldResponse=undefined;await streaming;}
});
await scenario('E five create reload close cycles without hidden recovery',async c=>{
 const first=await c.warm();const rows=[];
 for(let i=1;i<=5;i++){
  const s=await c.create();const created=await c.inspect(`cycle-${i}-created`);
  await s.reload();counts.reloaded++;const reloaded=await c.inspect(`cycle-${i}-reloaded`);
  await c.close(s);const closed=await c.inspect(`cycle-${i}-closed`);
  rows.push({cycle:i,created:selectable(created),reloaded:selectable(reloaded),closed:selectable(closed)});
 }
 records.push({kind:'cycles',case:currentCase,attempted:5,rows});
 const old=await request(first,'old-after-five-cycles');good(old);
 assert.ok(rows.every(r=>r.created&&r.reloaded&&r.closed),JSON.stringify(rows));
});

await scenario('F another authenticated provider denied model never resurrects on new session',async c=>{
 const first=await c.warm();
 const other=ai.createProvider({id:'fixture-other',name:'Other',auth:{apiKey:ai.envApiKeyAuth('fixture',[])},models:[{...profile,id:'public',api:'openai-responses',provider:'fixture-other',baseUrl},{...profile,id:'denied',api:'openai-responses',provider:'fixture-other',baseUrl}],api:{stream(){throw Error('other provider inference forbidden');},streamSimple(){throw Error('other provider inference forbidden');}}});
 other.filterModels=items=>items.filter(m=>m.id==='public');
 c.runtime.registerNativeProvider(other);await c.credentials.modify('fixture-other',async()=>({type:'api_key',key:'fixture-other'}));
 await c.runtime.refresh({allowNetwork:false});
 const ids=()=>c.runtime.getAvailableSnapshot().filter(m=>m.provider==='fixture-other').map(m=>m.id);
 assert.deepEqual(ids(),['public']);const before=postCount();const getBefore=getCount();
 await c.create();assert.deepEqual(ids(),['public']);await c.inspect('other-provider-filtered');assert.deepEqual(ids(),['public']);
 assert.equal(postCount(),before);assert.equal(getCount(),getBefore);assert.equal(first.model.id,'fixture-model');
 await first.prompt('/string-ai-refresh');assert.deepEqual(ids(),['public'],'explicit refresh must not resurrect denied other-provider model');
});
for(const offline of ['', '0', '1']) await scenario(`G offline presence ${JSON.stringify(offline)} registration never networks`,async c=>{
 process.env.PI_OFFLINE=offline;
 try{const before=requests.length;const a=await c.create();const b=await c.create();await c.inspect('offline-no-inference');assert.equal(requests.length,before);assert.equal(a.model.provider,'unknown');assert.equal(b.model.provider,'unknown');}finally{delete process.env.PI_OFFLINE;}
});
await test('H runtime created offline remains offline after environment removal; cold selection not silently changed',async()=>{
 currentCase='H runtime captured offline'; process.env.PI_OFFLINE='1';const c=await context();delete process.env.PI_OFFLINE;
 try{const before=requests.length;const a=await c.create();await c.runtime.refresh();await c.inspect('captured-offline');assert.equal(requests.length,before);assert.equal(a.model.provider,'unknown');}finally{await c.cleanup();}
});
await scenario('I changed effective Key invalidates old catalog without cross-runtime cache',async c=>{
 await c.warm();await c.credentials.modify('string-ai',async()=>({type:'api_key',key:'fixture-different'}));
 await c.runtime.refresh({allowNetwork:false});const before=postCount();await c.create();const row=await c.inspect('changed-key-not-authorized');assert.deepEqual(row.percho,[]);assert.equal(postCount(),before);
 const other=await context();try{await other.create();assert.deepEqual((await other.inspect('independent-runtime-cold')).percho,[]);}finally{await other.cleanup();}
});


await scenario('J offline list racing cold online publish must not report success or silently choose',async c=>{
 const s=await c.create();assert.equal(s.model.provider,'unknown');
 let entered;const started=new Promise(r=>{entered=r;});catalogEntered=entered;holdCatalog=true;
 const before=postCount();const refreshing=s.prompt('/string-ai-refresh');
 try{await Promise.race([started,sleep(5000).then(()=>{throw Error('catalog barrier missing');})]);
 const row=await c.inspect('offline-list-during-cold-refresh');assert.deepEqual(row.percho,[]);
 releaseCatalog();releaseCatalog=undefined;await refreshing;
 assert.equal(postCount(),before);assert.equal(s.model.provider,'unknown');
 assert.ok(!c.notices.some(text=>text.includes('刷新完成')),JSON.stringify(c.notices));
 assert.ok(c.notices.some(text=>/尚未|取消/.test(text)), '未发布不能误报Key分组没有模型');
 const result=await c.inspect('rejected-online-publish');assert.deepEqual(result.percho,[]);
 records.push({kind:'publish-race',case:currentCase,notices:c.notices,posts:postCount()-before,selected:selected(s)});
 }finally{releaseCatalog?.();releaseCatalog=undefined;await refreshing;}
});

after(async()=>{
 server.closeAllConnections();await new Promise(r=>server.close(r));
 assert.deepEqual(guard.blockedConnections,['https://example.invalid']);
 writeFileSync(input.output,JSON.stringify({host:input.label,node:process.version,counts,records,requests,blocked:guard.blockedConnections,listenerClosed:!server.listening},null,2));
 console.log(JSON.stringify({output:input.output,counts,posts:postCount(),catalogGets:getCount(),listenerClosed:!server.listening}));
});
