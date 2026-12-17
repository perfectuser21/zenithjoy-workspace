import unittest
from collections import Counter
from hashlib import sha256

from planner import analyze, propose, report, review, validate


def sample(slot, label, status='ready'):
    return dict(slot=slot, id=sha256(label.encode()).hexdigest(), name=label,
                transcript=label, topic=label, status=status, issues=[])


class PlannerTests(unittest.TestCase):
    def test_workflow(self):
        assets = [sample(slot, slot + str(i)) for slot in ['10结尾', '2展示', '1开头'] for i in range(3)]
        first = propose(assets, [], 3)
        validate(assets, [], first)
        self.assertEqual(len(first), 3)
        self.assertEqual(len(Counter(k for row in first for k in row)), 9)
        new = sample('1开头', '新增开头')
        assets.append(new)
        second = propose(assets, first, 3)
        self.assertEqual(second[0][0], new['id'])
        self.assertEqual(second, propose(assets[::-1], first, 3))
        validate(assets, first, second)
        for plans in [[], first, second * 2, [second[0][::-1]], [['bad']], [None], [[{}]]]:
            with self.assertRaises(ValueError):
                validate(assets, first, plans)
        new['status'] = 'paused'
        with self.assertRaises(ValueError):
            validate(assets, first, second)

    def test_missing(self):
        a, b = sample('1', '一'), sample('2', '二', 'pending')
        self.assertFalse(propose([a,b], [], 5))
        b.update(status='ready', transcript='  ')
        self.assertFalse(propose([a,b], [], 5))
        with self.assertRaises(ValueError):
            propose([a,b], [], -1)

    def test_content(self):
        a, b, c = sample('1', '甲'), sample('2', '乙'), sample('1', '丙')
        a.update(transcript='出差方便！', topic='便携', fingerprint='aa')
        c.update(transcript='出差方便', topic='便携', fingerprint='aa')
        b.update(topic='便携')
        items = [a,b,c]
        self.assertEqual(len(propose(items, [], 10)), 1)
        self.assertTrue(review(items, [a['id'], b['id']]))
        self.assertIn('画面', ''.join(report(items)))
        self.assertIn('文案', ''.join(report(items)))
        self.assertIn('证明', ''.join(analyze('宣称杀菌率99.99%', '')['issues']))
        self.assertTrue(analyze('全网最低价', '价格说明')['issues'])
        self.assertTrue(analyze('', '')['issues'])
        self.assertIn('出差', analyze('出差携带方便', '')['audience'])

    def test_manual_edits_and_archived_history(self):
        a, b, c = sample('1', '开场'), sample('2', '场景'), sample('1', '开场！')
        items = [a, b, c]
        with self.assertRaises(ValueError):
            validate(items, [[a['id'], b['id']]], [[c['id'], b['id']]])
        self.assertTrue(propose([b,c], [[a['id'], b['id']]], 10))
        b.update(transcript='开场')
        with self.assertRaises(ValueError):
            validate(items, [], [[c['id'], b['id']]])
        self.assertFalse(propose(items, [], 10))

    def test_scale(self):
        assets = [sample(str(i), f'{i}-{j}样片') for i in range(10) for j in range(30)]
        plans = propose(assets, [], 30)
        validate(assets, [], plans)
        self.assertEqual(len(plans), 30)
