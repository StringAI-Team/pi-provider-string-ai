import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const input = JSON.parse((await import('node:fs')).readFileSync(process.argv[2], 'utf8'));
const repo = input.repository.replaceAll('\\', '/');
const load = (p) => import(pathToFileURL(repo + '/' + p).href);
const guard = await load('tests/integration/network-guard.mjs');
const { fixture, config, profile } = await load('tests/helpers/provider-fixture.ts');
const sdk = await load('node_modules/@earendil-works/pi-coding-agent/dist/index.js');
const ai = await load('node_modules/@earendil-works/pi-ai/dist/index.js');
const f = await fixture(); guard.allowFixturePort(new URL(f.baseUrl).port);
const sessions = []; const observations = []; const notices = [];
const home = process.env.PI_CODING_AGENT_DIR;
mkdirSync(home, {recursive:true});
writeFileSync(home + '/string-ai.json', JSON.stringify(config(f.baseUrl)));
const errorText = 'String AI 尚未确认当前凭据和端点下的模型可用性，请刷新模型目录。';
try {
 await assert.rejects(fetch('https://example.invalid/guard'), /INTEGRATION_NETWORK_DENIED/);
 f.state.handler = (req,res) => {
  if(req.method==='GET' && req.url==='/v1/models') { res.setHeader('Content-Type','application/json'); res.end(JSON.stringify({data:[{id:profile.id}]})); return; }
  if(req.method==='GET' && ['/v1/sub2api/balance','/v1/sub2api/billing','/v1/sub2api/pricing'].some(p=>req.url.startsWith(p))) {res.writeHead(404);res.end('{}');return;}
  assert.equal(req.method,'POST'); assert.equal(req.url,'/v1/responses');
  res.writeHead(200,{'Content-Type':'text/event-stream'});
  const item={id:'msg_fixture',type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:'本地模拟成功',annotations:[]}]};
  const events=[{type:'response.created',response:{id:'resp_fixture',status:'in_progress',output:[]}},{type:'response.output_item.added',output_index:0,item:{...item,content:[],status:'in_progress'}},{type:'response.content_part.added',item_id:item.id,output_index:0,content_index:0,part:{type:'output_text',text:'',annotations:[]}},{type:'response.output_text.delta',item_id:item.id,output_index:0,content_index:0,delta:'本地模拟成功'},{type:'response.output_item.done',output_index:0,item},{type:'response.completed',response:{id:'resp_fixture',status:'completed',output:[item],usage:{input_tokens:2,output_tokens:1,total_tokens:3,input_tokens_details:{cached_tokens:0}}}}];
  for(const event of events) res.write('data: '+JSON.stringify(event)+'\n\n'); res.end();
 };
 const credentials=new ai.InMemoryCredentialStore();
 await credentials.modify('string-ai',async()=>({type:'api_key',key:'fixture-only'}));
 const runtime=await sdk.ModelRuntime.create({credentials,modelsStore:new ai.InMemoryModelsStore(),modelsPath:null,catalogBaseUrl:f.baseUrl,allowModelNetwork:false});
 async function create(model) {
  const settings=sdk.SettingsManager.inMemory({enableInstallTelemetry:false,enableAnalytics:false,cacheWarming:'off',retry:{enabled:false},compaction:{enabled:false}});
  const loader=new sdk.DefaultResourceLoader({cwd:home,agentDir:home,settingsManager:settings,additionalExtensionPaths:[input.packageRoot],noExtensions:true,noSkills:true,noPromptTemplates:true,noThemes:true,noContextFiles:true});
  await loader.reload(); assert.deepEqual(loader.getExtensions().errors,[]);
  const {session}=await sdk.createAgentSession({cwd:home,agentDir:home,modelRuntime:runtime,model,resourceLoader:loader,settingsManager:settings,tools:[],sessionManager:sdk.SessionManager.inMemory(home)});
  sessions.push(session);
  await session.bindExtensions({mode:'rpc',uiContext:{notify:(text)=>notices.push(text),setStatus(){}}});
  await runtime.refresh({providers:['string-ai'],allowNetwork:false});
  return session;
 }
 const seedModel={...profile,api:'openai-responses',provider:'string-ai',baseUrl:f.baseUrl};
 const first=await create(seedModel);
 const native1=runtime.getRegisteredNativeProvider('string-ai');
 async function attempt(label,session,expected) {
  const before=f.requests.filter(x=>x.method==='POST').length;
  await session.prompt('仅本地模拟测试');
  const assistant=session.messages.filter(m=>m.role==='assistant').at(-1);
  const posts=f.requests.filter(x=>x.method==='POST').length-before;
  assert.equal(assistant.stopReason,expected);
  if(expected==='error') {assert.equal(assistant.errorMessage,errorText);assert.equal(posts,0);} else {assert.equal(posts,1);assert.ok(assistant.content.some(x=>x.type==='text'&&x.text==='本地模拟成功'));}
  observations.push({label,stopReason:assistant.stopReason,error:assistant.errorMessage,posts,available:runtime.getModels('string-ai').length});
 }
 await attempt('冷启动请求前确认',first,'stop');
 await first.prompt('/string-ai-refresh');
 assert.equal(runtime.getModels('string-ai').length,1);
 await first.setModel(runtime.getModel('string-ai',profile.id));
 await attempt('同会话刷新后',first,'stop');
 const held=runtime.getModel('string-ai',profile.id);
 const second=await create(held);
 assert.equal(runtime.getRegisteredNativeProvider('string-ai'),native1);
 assert.equal(native1.getStatus().modelCount,1);
 await attempt('新会话替换Provider后旧会话',first,'stop');
 await attempt('新会话替换Provider后新会话',second,'stop');
 await first.prompt('/string-ai-refresh');
 await attempt('旧会话执行刷新后恢复',first,'stop');
 await attempt('共享运行时刷新后新会话恢复',second,'stop');
 await first.prompt('/string-ai-status');
 const active=runtime.getRegisteredNativeProvider('string-ai');
 const originalHandler=f.state.handler;
 f.state.handler=(req,res)=>{if(req.method==='GET'&&req.url==='/v1/models'){res.end(JSON.stringify({data:[]}));return;}originalHandler(req,res);};
 await first.prompt('/string-ai-refresh');
 assert.equal(active.getStatus().modelCount,0); assert.equal(native1.getStatus().modelCount,0);
 await first.prompt('/string-ai-status');
 assert.match(notices.at(-1),/目录模型 0/);
 f.state.handler=originalHandler;
 assert.deepEqual(guard.blockedConnections,['https://example.invalid']);
 console.log(JSON.stringify({success:true,kind:'plugin-fix-acceptance',pi:'1.4.0',manifestLoaded:true,providerReplaced:false,observations,statusNotices:notices.filter(x=>x.includes('可用模型')||x.includes('目录模型')),activeStatus:active.getStatus(),requests:f.requests.map(x=>({method:x.method,url:x.url})),blockedConnections:guard.blockedConnections},null,2));
} finally {for(const s of sessions)s.dispose();await f.close();}
