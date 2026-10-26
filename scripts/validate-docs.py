"""校验 Markdown 文档的任务、验收、引用和路径，不调用真实 API。"""
import json
import re
from decimal import Decimal
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DOCS = ROOT / 'docs'

def records(path):
    result = []
    for block in re.split(r'^## ', path.read_text(encoding='utf-8'), flags=re.M)[1:]:
        record = {}
        for line in block.splitlines()[1:]:
            match = re.match(r'^\| ([^|]+) \| (.*) \|$', line)
            if match and match[1] != '字段':
                record[match[1]] = match[2].replace(r'\|', '|').replace('\\\\', '\\')
        assert record.get('编号') == block.split('｜', 1)[0]
        result.append(record)
    return result

def main():
    tasks = records(DOCS / '任务清单.md')
    cases = records(DOCS / '验收矩阵.md')
    task_ids = {r['编号'] for r in tasks}
    assert len(task_ids) == len(tasks) == 16
    assert len({r['编号'] for r in cases}) == len(cases) == 38
    from collections import Counter
    task_states = {'待执行', '进行中', '本地完成', '部分完成', '待授权', '完成'}
    case_states = {'未执行', '部分通过', '本地通过', '通过', '待授权', '待发布', '不适用', '失败'}
    assert all(r['状态'] in task_states for r in tasks)
    assert all(r['状态'] in case_states for r in cases)
    for record in tasks + cases:
        if record['状态'] not in {'待执行', '未执行'}:
            assert record.get('执行证据', '').strip(), record['编号']
    task_counts = dict(sorted(Counter(r['状态'] for r in tasks).items()))
    case_counts = dict(sorted(Counter(r['状态'] for r in cases).items()))
    covered = {t for r in cases for t in r['关联任务'].split(';')}
    assert covered == task_ids
    before = sum(r['优先级'] == 'P0' and r['执行关口'] == 'G0-G4 发布前' for r in cases)
    after = sum(r['优先级'] == 'P0' and r['执行关口'] == 'G5-G7 发布后' for r in cases)
    assert (before, after) == (31, 3)
    minimum = sum(Decimal(r['最低估算（人日）']) for r in tasks)
    maximum = sum(Decimal(r['最高估算（人日）']) for r in tasks)
    assert minimum == Decimal('9.5') and maximum == Decimal('16')
    ledger = json.loads((ROOT / 'research/citation-ledger.json').read_text(encoding='utf-8'))
    known = {str(r['id']): r['url'] for r in ledger['sources']}
    proposal = (DOCS / '项目执行方案书.md').read_text(encoding='utf-8')
    body, sources = proposal.split('## Sources', 1)
    cited = set(re.findall(r'\[(\d+)\](?![(:])', body))
    entries = dict(re.findall(r'^\[(\d+)\]\s+(\S+)', sources, re.M))
    assert cited == entries.keys()
    assert all(known.get(k) == v for k, v in entries.items())
    document_paths = [ROOT / 'README.md', *DOCS.glob('*.md')]
    for path in document_paths:
        text = path.read_text(encoding='utf-8')
        assert not re.search(r'\.docx\b|tasks\.csv|acceptance-matrix\.csv|build-proposal\.py', text)
        for target in re.findall(r'\[[^\]]+\]\(([^)]+)\)', text):
            if not target.startswith(('http:', 'https:', '#', 'file:')):
                assert (path.parent / target.split('#')[0]).exists(), (path, target)
    assert all(p.suffix == '.md' for p in DOCS.iterdir() if p.is_file())
    report = '\n'.join([
        '# Markdown 文档校验报告', '',
        '- 文档格式：README 与 docs 交付物统一为 Markdown。',
        f'- 任务清单：16 项，编号唯一。状态统计：{task_counts}。',
        f'- 验收矩阵：38 项，编号唯一。状态统计：{case_counts}。',
        f'- 发布前 P0：{before} 项；发布后 P0：{after} 项。',
        f'- 估算合计：{minimum}–{maximum} 人日。',
        '- 每个任务都有对应验收用例，关联不存在遗漏或未知编号。',
        '- 主方案引用编号和来源地址与 citation ledger 一致。',
        '- Markdown 相对链接有效，无旧交付格式的失效引用。',
        '', '本报告只表示文档结构与证据字段校验通过，不替代代码测试、真实服务验收或 npm 发布记录。', '',
        '复核命令：`python scripts/validate-docs.py`。', ''
    ])
    (DOCS / '文档校验报告.md').write_text(report, encoding='utf-8')
    print(report)

if __name__ == '__main__':
    main()
