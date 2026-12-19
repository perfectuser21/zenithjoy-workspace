"""Local, explainable preflight. All slot groups are required in a batch."""
import math
import random
import re
import unicodedata
from collections import Counter, defaultdict
from itertools import product


def _text(value):
    return re.sub(r'[\W_]+', '', unicodedata.normalize('NFKC', value).casefold())


def _tag(text, rules, default):
    return next((name for name, pattern in rules if re.search(pattern, text)), default)


def analyze(transcript, evidence):
    text = unicodedata.normalize('NFKC', transcript).strip()
    topic = _tag(text, [
        ('检测证明', '检测|报告|实验室'), ('使用方法', '步骤|怎么用|用法|放入|浸泡'),
        ('便携', '便携|随身|独立包装|携带|出门带|不占地'),
        ('成本', '价格|便宜|划算|每次只需|元|块钱'), ('除味', '异味|臭味|除味'),
        ('混洗', '混洗|一起洗'), ('功效', '消毒|除菌|杀菌|抑菌|功效'),
    ], '待标注')
    audience = _tag(text, [
        ('出差旅行', '出差|旅行|酒店'), ('学生', '宿舍|大学生|校园'),
        ('家庭', '家里|宝宝|孩子|家人'), ('公共洗衣', '公用|公共洗衣|合租'),
    ], '通用')
    role = _tag(text, [('结尾', '下单|购买|购物车|链接'), ('开头', '怎么[办样]|有没有|[?]')], '卖点')
    issues = []
    if not _text(text):
        issues.append('未提取有效文案，请补录后复核')
    if re.search('全网最|史上最|百分之百|绝对|永久|第一名|完全无害|100(?:\\.0+)?%', text):
        issues.append('含绝对化表述，请核对真实性与适用限制')
    if re.search(r'\d+(?:\.\d+)?%|消毒|杀灭|杀菌|抑菌|除菌|无毒|检测|认证|婴幼儿|倍效果', text):
        issues.append('请人工核对证明材料的对象、范围与使用条件' if evidence.strip()
                      else '可能涉及功效或量化承诺，缺少证明材料')
    if re.search('限时|折扣|优惠|赠送|今天|买一送|最低价', text):
        issues.append('请核实商品价格、优惠条件与活动有效期')
    return dict(topic=topic, audience=audience, role=role, issues=issues)


def _slot(slot):
    return tuple((0, int(p)) if p.isdecimal() and len(p) < 15 else (1, p)
                 for p in re.split(r'(\d+)', slot))


def report(assets):
    alerts = []
    grouped = defaultdict(list)
    for item in assets:
        grouped[item['slot']].append(item)
    for key, label in [('transcript', '文案'), ('fingerprint', '关键帧画面')]:
        same = defaultdict(list)
        for item in assets:
            value = _text(item.get(key) or '')
            if value:
                same[value].append(item['name'])
        for names in same.values():
            if len(names) > 1:
                alerts.append(f'{label}重复线索，建议核对 {"、".join(names[:4])} 等 {len(names)} 段')
    common = Counter(_topics(assets))
    for topic, count in common.most_common(5):
        if count >= 3:
            alerts.append(f'「{topic}」有 {count} 段，请检查表达是否重复、是否有新信息')
    for slot in sorted(grouped, key=_slot):
        usable = [a for a in grouped[slot] if _ready(a)]
        if not usable:
            alerts.append(f'{slot} 没有可用片段，请补录文案并复核或补拍')
        elif len(usable) == 1:
            alerts.append(f'{slot} 只有一个可选片段，建议补拍不同场景')
    if assets and not any(a.get('topic') == '使用方法' for a in assets):
        alerts.append('未识别到使用步骤，建议核对或补拍实操演示')
    return alerts


def _ready(item):
    return item['status'] == 'ready' and bool(_text(item.get('transcript') or ''))


def _groups(assets):
    slots = defaultdict(dict)
    for a in assets:
        group = slots[a['slot']]
        if _ready(a):
            group[a['id']] = a
    return [slots[k] for k in sorted(slots, key=_slot)]


def _topics(items):
    return [a['topic'] for a in items if a.get('topic') not in (None, '', '待标注', '其他')]


def review(assets, plan):
    lookup = {a['id']: a for a in assets}
    items = [lookup[k] for k in plan]
    notes = []
    topics = Counter(_topics(items))
    for topic, count in topics.items():
        if count > 1:
            notes.append(f'卖点「{topic}」出现 {count} 次，请确认是否有新信息')
    audiences = {a.get('audience') for a in items} - {None, '', '通用'}
    if len(audiences) > 1:
        notes.append('跨人群组合，请核对上下文是否连贯')
    for a in items:
        notes.extend(a.get('issues', []))
    notes.extend(analyze(''.join(a['transcript'] for a in items), '待人工复核')['issues'])
    return list(dict.fromkeys(notes))


def _key(ids, texts):
    return tuple(texts.get(k, k) for k in ids)


def _used(assets, history):
    texts = {a['id']: _text(a['transcript']) for a in assets}
    seen = {_key(row, texts) for row in history}
    return texts, seen


def validate(assets, history, plans, past_scripts=()):
    groups = _groups(assets)
    if len(groups) < 2 or not isinstance(plans, list) or not 1 <= len(plans) <= 200:
        raise ValueError('请选择至少两组素材，确认 1 至 200 条方案')
    texts, seen = _used(assets, history)
    seen.update(tuple(map(_text, row)) for row in past_scripts)
    for row in plans:
        if not isinstance(row, list) or len(row) != len(groups) or any(
                not isinstance(k, str) or k not in group for k, group in zip(row, groups)):
            raise ValueError('分组或片段状态已变化，请重新生成方案')
        key = _key(row, texts)
        if len(set(key)) != len(key):
            raise ValueError('同一方案中有重复片段文案')
        if key in seen:
            raise ValueError('本批或历史中已有相同组合或文案')
        seen.add(key)


def _pool(groups, counts, bound):
    columns = [sorted(g, key=lambda k: (counts[k], k)) for g in groups]
    if math.prod(map(len, columns)) <= bound:
        yield from product(*columns)
        return
    rng = random.Random(17)
    for i in range(bound):
        yield tuple(col[i % len(col)] for col in columns)
        for col in columns:
            if (i + 1) % len(col) == 0:
                rng.shuffle(col)


def propose(assets, history, limit, past_scripts=()):
    if type(limit) is not int or not 1 <= limit <= 200:
        raise ValueError('生产上限须为 1 至 200 的整数')
    groups = _groups(assets)
    if len(groups) < 2 or not all(groups):
        return []
    counts = Counter(k for row in history for k in row)
    texts, seen = _used(assets, history)
    seen.update(tuple(map(_text, row)) for row in past_scripts)
    candidates = {}
    keys = {}
    for row in _pool(groups, counts, max(512, limit * 8)):
        key = _key(row, texts)
        if key in seen or len(set(key)) != len(key):
            continue
        seen.add(key)
        keys[row] = key
        items = [g[k] for g, k in zip(groups, row)]
        topics = _topics(items)
        audiences = {a.get('audience') for a in items} - {None, '', '通用'}
        candidates[row] = len(topics) - len(set(topics)) + max(0, len(audiences) - 1)

    uses = Counter()
    chosen = []
    while candidates and len(chosen) < limit:
        def rank(row):
            return (sum(uses[k] for k in row), sum(counts[k] > 0 for k in row),
                    candidates[row], sum(counts[k] for k in row), row)

        best = min(candidates, key=rank)
        chosen.append(list(best))
        uses.update(best)
        del candidates[best]
        if len(groups) >= 3:
            for other in list(candidates):
                if sum(x != y for x, y in zip(keys[other], keys[best])) <= 1:
                    del candidates[other]
    return chosen
