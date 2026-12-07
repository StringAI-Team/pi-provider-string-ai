"""按白名单归档最近一次本地模拟验收；不读取真实凭据或连接外网。"""
import hashlib
import json
from pathlib import Path
import re
import shutil

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / 'research/reports/local-verification-current.json'
DEST = ROOT / 'research/evidence/local-verification'

def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

def main():
    run = json.loads(SOURCE.read_text(encoding='utf-8'))
    assert all(value['exit_code'] == 0 for value in run['results'].values())
    DEST.mkdir(parents=True, exist_ok=True)
    manifest = []
    def copy(source, relative):
        target = DEST / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(source, target)
        assert digest(source) == digest(target)
        manifest.append({'path': relative, 'sha256': digest(target), 'bytes': target.stat().st_size})
    copy(SOURCE, 'verification.json')
    evidence = []
    packages = []
    for category in ['integration', 'package']:
        for line in run['results'][category]['output'].splitlines():
            line = line.removeprefix('# ')
            if not line.startswith('{'):
                continue
            record = json.loads(line)
            if 'packageEvidence' in record:
                packages.append(record)
            if record.get('evidence') or record.get('hostEvidence'):
                source = Path(record.get('evidence', record.get('hostEvidence')))
                report = json.loads((source / 'report.json').read_text(encoding='utf-8'))
                assert report['fixture'] == 'MOCK SSE; not a live model'
                assert report['transport'] == 'auto'
                assert report['modelRequests'] == 1 and report['responseRequests'] == 5
                assert report['toolNames'] == ['read', 'edit', 'write', 'bash']
                assert report['publicNetworkRequests'] == 0 and not report['blockedConnections']
                actions = json.loads((source / 'http-actions.json').read_text(encoding='utf-8'))
                assert not actions['failures']
                assert len(actions['actions']) == 6
                assert all(action['authorization'] == '[synthetic fixture credential]' for action in actions['actions'])
                label = f"{category}-{report['loaderMode']}-{report['authMode']}"
                assert label not in evidence
                evidence.append(label)
                for filename in ['report.json', 'http-actions.json', 'events.json', 'sandbox.diff', 'work/test-output.tap', 'work/test-artifact.json', 'work/greet.cjs', 'work/greet.test.cjs']:
                    copy(source / filename, label + '/' + filename)
                assert '# pass 1' in (source / 'work/test-output.tap').read_text(encoding='utf-8')
                assert json.loads((source / 'work/test-artifact.json').read_text(encoding='utf-8')) == {'passed': True, 'message': '你好，Pi 👋'}
    assert len(evidence) == 6 and len(set(evidence)) == 6
    assert len(packages) == 1
    package = packages[0]
    archive = Path(package['archivePath'])
    assert digest(archive) == package['sha256']
    assert package['fileCount'] == len(package['files']) == 7
    copy(archive, 'package/' + archive.name)
    copy(Path(package['packageEvidence']) / 'package-report.json', 'package/package-report.json')
    for source in [ROOT / 'package.json', ROOT / 'package-lock.json', *sorted((ROOT / 'src').glob('*.ts'))]:
        copy(source, 'source/' + source.relative_to(ROOT).as_posix())
    summary = {
        'observed_at': run['observed_at'],
        'fixture': 'MOCK SSE; not a live model',
        'unit_tests': int(re.search(r'^# tests (\d+)$', run['results']['unit']['output'], re.M)[1]),
        'integration_tests': int(re.search(r'^# tests (\d+)$', run['results']['integration']['output'], re.M)[1]),
        'host_scenarios': evidence,
        'package_sha256': package['sha256'],
        'files': manifest,
    }
    (DEST / 'manifest.json').write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({'archive': str(DEST), 'evidence_files': len(manifest), 'scenarios': len(evidence), 'unit_tests': summary['unit_tests'], 'integration_tests': summary['integration_tests'], 'package_sha256': package['sha256'], 'copied_hashes_verified': True}, ensure_ascii=False))

if __name__ == '__main__':
    main()
