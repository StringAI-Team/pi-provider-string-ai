"""只读复核指定仓库快照，不读取凭据，不修改旧仓库。"""
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
REPO = 'E:/Code/string-ai'
REF = '4aaa0fc5c239a8d44e555315f929914d2e34794c'
CHECKS = [
    ('apps/sub2api/backend/internal/server/routes/gateway.go', [(185, 250)]),
    ('docs/contracts/LAUNCHER_CONTRACT.md', [(329, 334), (364, 373)]),
    ('apps/sub2api/backend/internal/service/openai_models_list.go', [(100, 161)]),
    ('apps/sub2api/backend/internal/handler/openai_chat_completions.go', [(21, 37)]),
]

parts = []
for path, ranges in CHECKS:
    text = subprocess.check_output(['git', '-C', REPO, 'show', REF + ':' + path], text=True, encoding='utf-8')
    lines = text.splitlines()
    parts.append('FILE ' + path + ' @ ' + REF)
    for lo, hi in ranges:
        assert hi <= len(lines)
        parts.extend(str(i + 1) + '|' + lines[i] for i in range(lo - 1, hi))
parts.append('CURRENT_HEAD ' + subprocess.check_output(['git', '-C', REPO, 'rev-parse', 'HEAD'], text=True).strip())
output = '\n'.join(parts) + '\n'
(ROOT / 'research/reports/parent-source-verification.txt').write_text(output, encoding='utf-8')
print(output)
