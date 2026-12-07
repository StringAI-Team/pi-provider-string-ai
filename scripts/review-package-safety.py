"""启发式扫描实际包白名单字节，仅报告规则与行号，不回显匹配值。"""
import json
from pathlib import Path
import re
import tarfile

ROOT = Path(__file__).resolve().parents[1]
EVIDENCE = ROOT / 'research/evidence/local-verification'
RULES = {
    'private_key': r'-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----',
    'credential_token': r'\b(?:sk-[A-Za-z0-9_-]{20,}|npm_[A-Za-z0-9]{20,}|gh[pousr]_[A-Za-z0-9]{20,})\b',
    'dynamic_eval': r'\beval\s*\(|new\s+Function\s*\(',
    'shell_spawn': r'child_process|execSync|spawnSync|execFile',
    'insecure_tls': r'rejectUnauthorized\s*:\s*false|NODE_TLS_REJECT_UNAUTHORIZED',
    'fixture_credential': r'fixture-key-a|fixture-not-a-real-api-key|fixture-unrelated',
}

def main():
    package = json.loads((EVIDENCE / 'package/package-report.json').read_text(encoding='utf-8'))
    archive_path = EVIDENCE / 'package' / Path(package['archivePath']).name
    sources = {}
    with tarfile.open(archive_path, 'r:gz') as archive:
        for entry in archive.getmembers():
            assert entry.isfile()
            assert entry.name.startswith('package/')
            name = entry.name[len('package/'):]
            assert name in package['files'] and name not in sources
            content = archive.extractfile(entry).read()
            assert content == (ROOT / name).read_bytes(), f'源文件已变化，请重跑打包：{name}'
            sources[name] = content.decode('utf-8', errors='strict')
    assert sorted(sources) == sorted(package['files'])
    findings = []
    for path, text in sources.items():
        for rule, pattern in RULES.items():
            for match in re.finditer(pattern, text):
                findings.append({'file': path, 'line': text.count('\n', 0, match.start()) + 1, 'rule': rule})
    manifest = json.loads(sources['package.json'])
    report = {
        'scope': sorted(sources),
        'findings': findings,
        'install_hooks': [key for key in manifest.get('scripts', {}) if key in ['preinstall', 'install', 'postinstall', 'prepare']],
        'runtime_dependencies': manifest.get('dependencies', {}),
        'private': manifest['private'],
        'license': manifest['license'],
        'packed_bytes_equal_current_source': True,
        'limitation': '启发式扫描不等于全部错误路径泄密验收；不读取真实用户凭据。',
    }
    (ROOT / 'research/reports/package-static-review.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps(report, ensure_ascii=False))
    assert not findings and not report['install_hooks']

if __name__ == '__main__':
    main()
