import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

SOURCE = Path(__file__).resolve().parents[1] / 'deployment-effects.py'


class EffectsTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.home = Path(self.temp.name).resolve()
        spec = importlib.util.spec_from_file_location('phone_effects', SOURCE)
        self.module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.module)
        self.state = ['workflow-commander']
        self.journal = self.home / 'effects.json'
        self.requested = ['workflow-commander', 'wf-report']

    def get(self):
        return self.state.copy()

    def prepare(self):
        return self.module.prepare_config(self.journal, self.requested, self.get)

    def test_apply_and_restore_preserve_original_config_not_invent_defaults(self):
        self.prepare()
        with self.assertRaisesRegex(ValueError, 'conflict'):
            self.module.verify_config(self.journal, self.get, 'after')
        self.state = self.requested.copy()
        self.module.verify_config(self.journal, self.get, 'after')
        with self.assertRaisesRegex(ValueError, 'conflict'):
            self.module.verify_config(self.journal, self.get, 'before')
        self.state = ['workflow-commander']
        self.module.verify_config(self.journal, self.get, 'before')

    def test_changed_config_prevents_any_restore(self):
        self.prepare()
        self.state.append('human-added')
        for direction in ['before', 'after']:
            with self.assertRaisesRegex(ValueError, 'conflict'):
                self.module.verify_config(self.journal, self.get, direction)
        self.assertEqual(self.state, ['workflow-commander', 'human-added'])

    def test_lost_config_reply_reconciles_without_repeated_mutation(self):
        self.prepare()
        self.state = self.requested.copy()
        with self.assertRaises(OSError):
            self.module.verify_config(self.journal, self.lost, 'after')
        self.assertEqual(self.module.verify_config(self.journal, self.get, 'after')['after'], sorted(self.requested))
        self.assertEqual(self.state, self.requested)

    def lost(self):
        raise OSError('reply lost')

    def test_same_attempt_never_recaptures_new_config_as_previous(self):
        record = self.prepare()
        self.state = self.requested.copy()
        self.module.verify_config(self.journal, self.get, 'after')
        again = self.prepare()
        self.assertEqual(again['before'], record['before'])
        with self.assertRaisesRegex(ValueError, 'identity'):
            self.module.prepare_config(self.journal, ['different-skill'], self.get)

    def test_config_snapshot_corruption_is_not_authority(self):
        self.prepare()
        record = json.loads(self.journal.read_text())
        record['before'] = ['attacker']
        self.journal.write_text(json.dumps(record))
        with self.assertRaisesRegex(ValueError, 'digest'):
            self.module.verify_config(self.journal, self.get, 'before')

    def test_registry_config_values_must_be_bounded_authored_names(self):
        self.state = ['all', 'all']
        with self.assertRaises(ValueError):
            self.prepare()
        self.state = ['workflow-commander']
        with self.assertRaises(ValueError):
            self.module.prepare_config(self.journal, ['../escape'], self.get)


    def test_codex_uses_real_workspace_scope_and_never_overrides_disabled(self):
        workspace = self.home / '.local/share/zenithjoy/commander'
        skill = workspace / '.agents/skills/workflow-commander/SKILL.md'
        skill.parent.mkdir(parents=True)
        skill.write_text('body')
        item = dict(scope='repo', name='workflow-commander', path=str(skill), enabled=True)
        self.assertEqual(self.module.active_skills(self.home, lambda *_: [item]), ['workflow-commander'])
        for rows in ([dict(item, enabled=False)], [dict(item, path=str(skill.parent / 'other'))],
                     [item, dict(item, scope='user')], [item, item]):
            with self.subTest(rows=rows), self.assertRaises(ValueError):
                self.module.active_skills(self.home, lambda *_: rows)

if __name__ == '__main__':
    unittest.main()
