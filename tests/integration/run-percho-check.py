import os,sys,pathlib,tempfile,subprocess,json
plugin=pathlib.Path(__file__).resolve().parents[2]; scratch=pathlib.Path(os.environ['TMPDIR']).resolve(); root=pathlib.Path(tempfile.mkdtemp(prefix='percho-check-',dir=scratch))
for p in ['home','agent','tmp']: (root/p).mkdir()
allow=['PATH','SystemRoot','WINDIR','COMSPEC','PATHEXT','ProgramFiles','ProgramFiles(x86)']; env={k:v for k,v in os.environ.items() if k.lower() in [n.lower() for n in allow]}
env.update(HOME=str(root/'home'),USERPROFILE=str(root/'home'),APPDATA=str(root/'home/AppData/Roaming'),LOCALAPPDATA=str(root/'home/AppData/Local'),PI_CODING_AGENT_DIR=str(root/'agent'),PI_OFFLINE='1',TMPDIR=str(root/'tmp'),TEMP=str(root/'tmp'),TMP=str(root/'tmp'),CI='1',NO_COLOR='1',npm_config_offline='true',npm_config_audit='false',npm_config_fund='false',npm_config_userconfig=str(root/'home/.npmrc'),npm_config_globalconfig=str(root/'home/global.npmrc'))
env['NODE_OPTIONS']='--import='+(plugin/'tests/integration/suite-network-guard.mjs').as_uri()
if os.environ.get('TEST_ONLINE')=='1': env.pop('PI_OFFLINE',None)
label,cwd,*cmd=sys.argv[1:]; evidence=pathlib.Path(os.environ.get('TEST_EVIDENCE',root)); evidence.mkdir(parents=True,exist_ok=True)
try:
 result=subprocess.run(cmd,cwd=cwd,env=env,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,timeout=240)
 output,code=result.stdout,result.returncode
except subprocess.TimeoutExpired as error:
 output,code=(error.stdout or b'')+b'\nHARNESS_TIMEOUT_240S\n',124
(evidence/(label+'.log')).write_bytes(output)
(evidence/(label+'.json')).write_text(json.dumps({'exitCode':code,'command':cmd,'cwd':cwd},indent=2))
print(output.decode('utf8',errors='replace')[-4000:]);print('EXIT_CODE',code);sys.exit(code)
