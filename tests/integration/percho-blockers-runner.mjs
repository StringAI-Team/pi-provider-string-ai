import assert from 'node:assert/strict';
import {writeFileSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import * as guard from './network-guard.mjs';
import {fixture,config,profile} from '../helpers/provider-fixture.ts';
const sdkRoot=pathToFileURL(join(process.env.TEST_PERCHO,'node_modules/@earendil-works/')).href+'/';
const {ModelRuntime}=await import(process.env.REVIEW_RUNTIME || sdkRoot+'pi-coding-agent/dist/core/model-runtime.js');
const {InMemoryCredentialStore}=await import(sdkRoot+'pi-ai/dist/auth/credential-store.js');
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const outcome=p=>p.then(()=> 'resolved',e=>'rejected:'+e.message);
const peek=async(p,ms=200)=>Promise.race([p,delay(ms).then(()=>'pending')]);
const mode=process.argv[2];
await assert.rejects(fetch('https://example.invalid/guard'),/INTEGRATION_NETWORK_DENIED/);
if(mode==='queue') {
 const runtime=await ModelRuntime.create({modelsPath:null,credentials:new InMemoryCredentialStore(),refreshOnCreate:false});
 let release,enter;let entered=new Promise(r=>enter=r);let held=new Promise(r=>release=r);let reenter=false;
 const provider={id:'review-blocker',name:'review',auth:{apiKey:{resolve:async()=>({auth:{apiKey:'synthetic-review-key'},source:'fixture'}),check:async()=>({type:'api_key',source:'fixture'})}},getModels:()=>[],refreshModels:async c=>{if(c.allowNetwork){enter();if(reenter) await runtime.refresh({providers:[],allowNetwork:false});else await held;}}};
 runtime.registerNativeProvider(provider);await runtime.refresh({allowNetwork:false});
 const first=runtime.refresh({providers:[provider.id],allowNetwork:true});await entered;
 const aborted=runtime.refresh({providers:[],allowNetwork:false,signal:AbortSignal.timeout(30)});
 const abortedState=await peek(outcome(aborted));release();await first;const afterRelease=await aborted;
 entered=new Promise(r=>enter=r);reenter=true;const controller=new AbortController();
 const nested=runtime.refresh({providers:[provider.id],allowNetwork:true,signal:controller.signal});await entered;
 const reentrantState=await peek(outcome(nested));controller.abort();await nested;await runtime.refresh({providers:[],allowNetwork:false});
 console.log(JSON.stringify({mode,abortedState,afterReleaseAborted:afterRelease.aborted,reentrantState}));
} else if(mode==='availability') {
 const runtime=await ModelRuntime.create({modelsPath:null,credentials:new InMemoryCredentialStore(),refreshOnCreate:false});
 const model=id=>({id,name:id,provider:'review-filter',api:'openai-responses',baseUrl:'http://127.0.0.1:1/v1',reasoning:false,input:['text'],contextWindow:8192,maxTokens:128,cost:{input:0,output:0,cacheRead:0,cacheWrite:0}});
 runtime.registerNativeProvider({id:'review-filter',auth:{apiKey:{resolve:async()=>undefined,check:async()=>({type:'api_key',source:'fixture'})}},getModels:()=>[model('public'),model('denied')],filterModels:models=>models.filter(m=>m.id==='public')});
 await runtime.refresh({allowNetwork:false});const before=runtime.getAvailableSnapshot().map(m=>m.id);
 await runtime.refresh({providers:['string-ai'],allowNetwork:false});const after=runtime.getAvailableSnapshot().map(m=>m.id);
 console.log(JSON.stringify({mode,before,after}));
} else if(mode==='shutdown-race' || mode==='shutdown-reload') {
 const {existsSync}=await import('node:fs');
 const agent=process.env.PI_CODING_AGENT_DIR;
 const entered=join(agent,'factory-entered');const late=join(agent,'factory-after-shutdown');
 const ext=join(agent,'slow-extension.mjs');
 writeFileSync(ext,`import {writeFileSync} from 'node:fs';export default async () => {writeFileSync(${JSON.stringify(entered)},'entered');await new Promise(r=>setTimeout(r,250));writeFileSync(${JSON.stringify(late)},'late');};`);
 writeFileSync(join(agent,'settings.json'),JSON.stringify({extensions:mode==='shutdown-reload'?[]:[ext],enableAnalytics:false,enableInstallTelemetry:false}));
 const {PiBackend}=await import(pathToFileURL(join(process.env.TEST_PERCHO,'packages/backend/src/pi-backend.ts')).href);
 const backend=new PiBackend({defaultCwd:process.env.TEST_WORK,tools:[],webFetch:false});
 if(mode==='shutdown-reload') {
  await backend.init();
  writeFileSync(join(agent,'settings.json'),JSON.stringify({extensions:[ext],enableAnalytics:false,enableInstallTelemetry:false}));
 }
 const init=outcome(mode==='shutdown-reload'?backend.providerStartup.reload():backend.init());
 for(let n=0;n<200&&!existsSync(entered);n++)await delay(10);assert(existsSync(entered));
 await backend.shutdown();const atShutdown=existsSync(late);const initAtShutdown=await peek(init,5);await delay(350);
 console.log(JSON.stringify({mode,atShutdown,initAtShutdown,afterShutdown:existsSync(late),init:await init}));
} else if(mode==='startup-filter') {
 const f=await fixture();guard.allowFixturePort(new URL(f.baseUrl).port);
 const agent=process.env.PI_CODING_AGENT_DIR;
 writeFileSync(join(agent,'string-ai.json'),JSON.stringify(config(f.baseUrl)));
 writeFileSync(join(agent,'settings.json'),JSON.stringify({packages:[process.env.TEST_PACKAGE],enableAnalytics:false,enableInstallTelemetry:false}));
 const credentials=new InMemoryCredentialStore();await credentials.modify('string-ai',async()=>({type:'api_key',key:'synthetic-review-key'}));
 const runtime=await ModelRuntime.create({modelsPath:null,credentials,refreshOnCreate:false});
 const model=id=>({id,name:id,provider:'review-filter',api:'openai-responses',baseUrl:'http://127.0.0.1:1/v1',reasoning:false,input:['text'],contextWindow:8192,maxTokens:128,cost:{input:0,output:0,cacheRead:0,cacheWrite:0}});
 runtime.registerNativeProvider({id:'review-filter',auth:{apiKey:{resolve:async()=>undefined,check:async()=>({type:'api_key',source:'fixture'})}},getModels:()=>[model('public'),model('denied')],filterModels:models=>models.filter(m=>m.id==='public')});
 await runtime.refresh({allowNetwork:false});const before=runtime.getAvailableSnapshot().filter(m=>m.provider==='review-filter').map(m=>m.id);
 const {ProviderStartup}=await import(pathToFileURL(join(process.env.TEST_PERCHO,'packages/backend/src/provider-startup.ts')).href);
 const startup=new ProviderStartup(runtime);
 try {await startup.start();const after=runtime.getAvailableSnapshot().filter(m=>m.provider==='review-filter').map(m=>m.id);console.log(JSON.stringify({mode,before,after,gets:f.requests.length}));}
 finally{startup.stop();await f.close();}
} else if(mode==='startup-error') {
 const f=await fixture();guard.allowFixturePort(new URL(f.baseUrl).port);
 const agent=process.env.PI_CODING_AGENT_DIR;
 writeFileSync(join(agent,'string-ai.json'),JSON.stringify(config(f.baseUrl)));
 writeFileSync(join(agent,'auth.json'),JSON.stringify({'string-ai':{type:'api_key',key:'synthetic-review-key'}}));
 writeFileSync(join(agent,'settings.json'),JSON.stringify({packages:[process.env.TEST_PACKAGE],enableAnalytics:false,enableInstallTelemetry:false}));
 const {PiBackend}=await import(pathToFileURL(join(process.env.TEST_PERCHO,'packages/backend/src/pi-backend.ts')).href);
 const backend=new PiBackend({defaultCwd:process.env.TEST_WORK,tools:[],webFetch:false});
 try {
 f.state.status=503;const init=await outcome(backend.init());const failedGets=f.requests.length;
 assert.equal(init,'resolved','catalog outage must not prevent backend init');
 assert.equal((await backend.listModels()).filter(m=>m.provider==='string-ai').length,0);
 await backend.settings.listProviders();
 assert.equal(f.requests.length,failedGets,'local reads must not retry failed network discovery');
 await assert.rejects(backend.settings.listProviders({forceNetwork:true}),/catalog|目录/i);
 assert.equal(f.requests.length,failedGets+1,'explicit failed retry must be visible and bounded');
 f.state.status=200;const retry=await outcome(backend.init());const list=await outcome(backend.listModels());const providers=await outcome(backend.settings.listProviders({forceNetwork:true}));
 assert.equal((await backend.listModels()).filter(m=>m.provider==='string-ai').length,1);
 assert.equal(f.requests.length,failedGets+2,'one GET per explicit recovery');
 console.log(JSON.stringify({mode,init,retry,list,providers,failedGets,getsAfterRecovery:f.requests.length}));
 } finally {await backend.shutdown();await f.close();}
}
