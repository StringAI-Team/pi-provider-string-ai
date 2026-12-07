import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { childEnvironment, createSandbox, repository } from './sandbox.js';

test('Percho v0.6.6 selector + real manifest lifecycle + streaming/tool continuation', { timeout: 120_000 }, async () => {
 const sandbox=createSandbox('percho-selector');
 const input=join(sandbox.root,'input.json'), output=join(sandbox.root,'observations.json');
 writeFileSync(input,JSON.stringify({host:process.env.SELECTOR_HOST_ROOT??repository,packageRoot:process.env.SELECTOR_PACKAGE_ROOT??repository,
  guard:join(repository,'tests/integration/network-guard.mjs'),seam:join(repository,'tests/helpers/percho-v066-selector-seam.mjs'),label:'manifest',output}));
 const env=childEnvironment(sandbox);delete env.PI_OFFLINE;env.PROBE_INPUT=input;
 const child=spawn(process.execPath,['--import',import.meta.resolve('tsx'),'--test','--test-reporter=tap',fileURLToPath(new URL('./percho-selector-runner.mjs',import.meta.url))],{cwd:sandbox.cwd,env,stdio:['ignore','pipe','pipe'],windowsHide:true});
 let text='';child.stdout.setEncoding('utf8').on('data',s=>{text+=s;});child.stderr.setEncoding('utf8').on('data',s=>{text+=s;});
 const timer=setTimeout(()=>child.kill(),110_000);let code;
 try{code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});}finally{clearTimeout(timer);}
 writeFileSync(join(sandbox.root,'result.log'),text);console.log(JSON.stringify({evidence:sandbox.root}));console.log(text);
 assert.equal(code,0,text);assert.match(text,/# tests 12\s/);assert.match(text,/# pass 12\s/);assert.match(text,/# fail 0\s/);
 const data=JSON.parse(readFileSync(output,'utf8'));assert.equal(data.listenerClosed,true);assert.equal(data.counts.reloaded,5);assert.equal(data.counts.created,data.counts.closed);assert.equal(data.counts.toolResults,1);
});
