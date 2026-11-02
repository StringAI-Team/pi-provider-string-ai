import pathlib, subprocess, os, sys, json, tempfile
root=pathlib.Path(__file__).resolve().parents[2]; scratch=pathlib.Path(os.environ['TMPDIR']).resolve()
label=sys.argv[1]; sandbox=pathlib.Path(tempfile.mkdtemp(prefix='percho-startup-',dir=scratch))
for p in ['home','agent','work','tmp']: (sandbox/p).mkdir()
allowed=['PATH','SystemRoot','WINDIR','COMSPEC','PATHEXT','ProgramFiles','ProgramFiles(x86)']
env={k:v for k,v in os.environ.items() if k.lower() in [x.lower() for x in allowed]}
env.update(HOME=str(sandbox/'home'),USERPROFILE=str(sandbox/'home'),PI_CODING_AGENT_DIR=str(sandbox/'agent'),TMPDIR=str(sandbox/'tmp'),TEMP=str(sandbox/'tmp'),TMP=str(sandbox/'tmp'),APPDATA=str(sandbox/'home/AppData/Roaming'),LOCALAPPDATA=str(sandbox/'home/AppData/Local'),CI='1',NO_COLOR='1',TEST_WORK=str(sandbox/'work'),TEST_PERCHO=str(pathlib.Path(os.environ.get('TEST_PERCHO', root.parent/'percho-string-ai-startup')).resolve()),TEST_PACKAGE=sys.argv[2] if len(sys.argv)>2 else str(root),NODE_OPTIONS='--import='+(root/'tests/integration/network-guard.mjs').as_uri())
cmd=['node','--import',(root/'node_modules/tsx/dist/loader.mjs').as_uri(),str(root/'tests/integration/percho-startup-runner.mjs')]
result=subprocess.run(cmd,cwd=sandbox/'work',env=env,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,timeout=120)
evidence=pathlib.Path(os.environ.get('TEST_EVIDENCE',sandbox)); evidence.mkdir(parents=True,exist_ok=True); (evidence/(label+'.log')).write_bytes(result.stdout); (evidence/(label+'.json')).write_text(json.dumps({'command':cmd,'exitCode':result.returncode,'sandbox':str(sandbox),'backend':env['TEST_PERCHO'],'package':env['TEST_PACKAGE'],'cwd':str(sandbox/'work')},indent=2))
print(result.stdout.decode('utf8',errors='replace')); print('EXIT_CODE',result.returncode); sys.exit(result.returncode)
