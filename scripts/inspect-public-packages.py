"""只读检查已下载 npm 元数据所指向的公开包，不安装、不执行包代码。"""
from __future__ import annotations

import base64
import hashlib
import io
import json
import tarfile
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
REPORT = ROOT / 'research/reports/public-package-inspection.json'

def main():
    results = []
    for label in ['tokenflux-npm', 'pi-current-npm', 'pi-ai-current-npm']:
        meta = json.loads((ROOT / f'research/sources/{label}.json').read_text(encoding='utf-8'))
        url = meta['dist']['tarball']
        if not url.startswith('https://registry.npmjs.org/'):
            raise ValueError('只允许读取 npm 官方公开包')
        with urllib.request.urlopen(url, timeout=90) as response:
            payload = response.read()
        integrity = 'sha512-' + base64.b64encode(hashlib.sha512(payload).digest()).decode()
        if integrity != meta['dist']['integrity']:
            raise ValueError('包完整性校验失败：' + label)
        output = ROOT / 'research/upstream' / (label + '-' + meta['version'])
        output.mkdir(parents=True, exist_ok=True)
        selected, all_names = [], []
        with tarfile.open(fileobj=io.BytesIO(payload), mode='r:gz') as archive:
            for member in archive.getmembers():
                all_names.append(member.name)
                if not member.isfile():
                    continue
                relative = Path(member.name).relative_to('package')
                if relative.is_absolute() or '..' in relative.parts:
                    raise ValueError('非法包路径')
                name = relative.as_posix()
                keep = label == 'tokenflux-npm' or name in ['package.json', 'README.md', 'LICENSE']
                if label != 'tokenflux-npm':
                    keep = keep or (name.startswith('docs/') and name.endswith('.md') and any(s in name for s in ['provider', 'package', 'model', 'environment', 'cli']))
                    keep = keep or (name.endswith(('.d.ts', '.js')) and any(s in name for s in ['provider-types', 'provider.d.ts', 'providers/base', 'auth-storage', 'provider-registry', 'extensions/types']))
                if label == 'pi-ai-current-npm':
                    keep = keep or name in ['dist/compat.d.ts', 'dist/compat.js', 'dist/types.d.ts', 'dist/index.d.ts', 'dist/auth/types.d.ts', 'dist/auth/helpers.d.ts', 'dist/auth/helpers.js']
                if not keep:
                    continue
                stream = archive.extractfile(member)
                content = stream.read()
                target = output / relative
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(content)
                selected.append(name)
        item = {'name':meta['name'], 'version':meta['version'], 'gitHead':meta.get('gitHead'), 'url':url, 'integrity_verified':True, 'tarball_sha256':hashlib.sha256(payload).hexdigest(), 'total_files':len(all_names), 'selected_files':selected, 'archive_paths':all_names, 'path':str(output)}
        results.append(item)
        print(json.dumps({k:v for k,v in item.items() if k != 'archive_paths'},ensure_ascii=False))
    REPORT.write_text(json.dumps({'checked_at':datetime.now(timezone.utc).isoformat(), 'packages':results},ensure_ascii=False,indent=2),encoding='utf-8')
    print('报告：' + str(REPORT))

if __name__ == '__main__':
    main()
