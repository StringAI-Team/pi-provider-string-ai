"""在隔离副本验证文档状态与证据门槛，不修改原始方案。"""
import contextlib
import importlib.util
import io
import os
from pathlib import Path
import shutil
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('validate_docs', ROOT / 'scripts/validate-docs.py')
validator = importlib.util.module_from_spec(spec)
spec.loader.exec_module(validator)

class DocumentStatusTests(unittest.TestCase):
    def test_local_results_require_evidence_without_claiming_live_success(self):
        with tempfile.TemporaryDirectory(prefix='string-ai-doc-test-', dir=os.environ['TMPDIR']) as directory:
            root = Path(directory)
            shutil.copytree(ROOT / 'docs', root / 'docs')
            shutil.copytree(ROOT / 'host-patch', root / 'host-patch')
            for filename in ('README.md', 'CHANGELOG.md', 'CONTRIBUTING.md', 'SECURITY.md', 'LICENSE'):
                if (ROOT / filename).exists():
                    shutil.copy2(ROOT / filename, root / filename)
            (root / 'research').mkdir()
            shutil.copy2(ROOT / 'research/citation-ledger.json', root / 'research/citation-ledger.json')
            tasks = root / 'docs/任务清单.md'
            cases = root / 'docs/验收矩阵.md'
            tasks.write_text(tasks.read_text(encoding='utf-8').replace('| 状态 | 待执行 |', '| 状态 | 本地完成 |\n| 执行证据 | 隔离模拟测试记录 |', 1), encoding='utf-8')
            cases.write_text(cases.read_text(encoding='utf-8').replace('| 状态 | 未执行 |', '| 状态 | 部分通过 |\n| 执行证据 | 仅本地模拟；真实API未授权 |', 1), encoding='utf-8')
            previous_root, previous_docs = validator.ROOT, validator.DOCS
            validator.ROOT, validator.DOCS = root, root / 'docs'
            try:
                with contextlib.redirect_stdout(io.StringIO()):
                    validator.main()
                report = (root / 'docs/文档校验报告.md').read_text(encoding='utf-8')
                self.assertIn('本地完成', report)
                self.assertIn('部分通过', report)
                self.assertNotIn('插件未开发', report)
            finally:
                validator.ROOT, validator.DOCS = previous_root, previous_docs

if __name__ == '__main__':
    unittest.main()
