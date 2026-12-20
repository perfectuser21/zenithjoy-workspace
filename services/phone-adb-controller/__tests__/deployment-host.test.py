import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

SOURCE = Path(__file__).resolve().parents[1]/'deployment-host.py'


class HostTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.home = Path(self.temp.name).resolve()
        spec = importlib.util.spec_from_file_location('phone_host',SOURCE)
        self.mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.mod)

    def test_durable_coordinator_record_is_immutable_and_decision_cas_protected(self):
        value={'source_commit':'a'*40,'transaction':'test'}
        self.mod.record(self.home,'test','coordinator',value,None)
        self.assertEqual(self.mod.record(self.home,'test','coordinator'),value)
        with self.assertRaisesRegex(ValueError,'immutable'):
            self.mod.record(self.home,'test','coordinator',{'different':True},value)
        self.mod.record(self.home,'test','decision','install',None)
        with self.assertRaisesRegex(ValueError,'CAS'):
            self.mod.record(self.home,'test','decision','restore',None)
        self.mod.record(self.home,'test','decision','commit','install')
        self.assertEqual(self.mod.record(self.home,'test','decision'),'commit')

    def test_unknown_paths_and_symlink_record_are_rejected(self):
        for name in ['../secrets','other','active']:
            with self.assertRaises(ValueError):
                self.mod.record(self.home,'test',name)
        path=self.home/'.local/share/zenithjoy/phone-transactions/test'
        path.parent.mkdir(parents=True)
        path.symlink_to(self.home,target_is_directory=True)
        with self.assertRaisesRegex(ValueError,'symlink'):
            self.mod.record(self.home,'test','coordinator',{},None)

    def install(self,root,protocol=None,target='mmv'):
        path=self.home/root
        path.mkdir(parents=True,exist_ok=True)
        (path/'job').write_bytes(b'ok')
        data=dict(target=target,environment='production',files=[
            dict(deployed_path='job',content_sha256=self.mod.tx.digest(b'ok'))])
        if protocol is not None:
            data['protocol']=protocol
        (path/'deployment-manifest.json').write_text(json.dumps(data))
        self.mod.gui_state=lambda _: {}
        return path

    def test_new_install_requires_both_verified_copies_without_commander(self):
        version='phone-package-transaction-v2'
        self.install('bin-harvest',version)
        other=self.install('.local/share/zenithjoy/leadgen-scripts',version)
        self.assertNotIn('commander_manifest',self.mod.current(self.home,'mmv'))
        self.assertFalse((self.home/'.openclaw').exists())
        (other/'job').write_bytes(b'other')
        with self.assertRaisesRegex(ValueError,'bytes differ'):
            self.mod.current(self.home,'mmv')
        self.install(other)
        with self.assertRaisesRegex(ValueError,'aliases disagree'):
            self.mod.current(self.home,'mmv')

    def test_current_rejects_retired_files_outside_new_manifests(self):
        version='phone-package-transaction-v2'
        for target,roots in [('xian-m4',['bin-harvest']),('mmv',['bin-harvest','.local/share/zenithjoy/leadgen-scripts'])]:
            for root in roots:
                self.install(root,version,target)
            for root in roots:
                extra=self.home/root/'official-skill-owner.mjs'
                extra.write_text('old')
                with self.assertRaisesRegex(ValueError,'retired file present'):
                    self.mod.current(self.home,target)
                extra.unlink()
                self.assertEqual(self.mod.current(self.home,target)['manifest']['protocol'],version)

    def test_unknown_version_cannot_fall_back_to_legacy(self):
        self.install('bin-harvest','unknown','xian-m4')
        with self.assertRaisesRegex(ValueError,'protocol'):
            self.mod.current(self.home,'xian-m4')

    def test_historical_install_requires_original_commander(self):
        self.install('bin-harvest')
        self.install('.openclaw/leadgen-scripts')
        runtime=self.home/'.openclaw/commander'
        runtime.mkdir()
        (runtime/'job').write_bytes(b'ok')
        data={'files':{'job':self.mod.tx.digest(b'ok')}}
        (runtime/'runtime-manifest.json').write_text(json.dumps(data))
        self.assertEqual(self.mod.current(self.home,'mmv')['commander_manifest'],data)
        (runtime/'job').write_bytes(b'broken')
        with self.assertRaisesRegex(ValueError,'Commander bytes differ'):
            self.mod.current(self.home,'mmv')

    def test_process_census_distinguishes_frozen_runs_and_live_writers(self):
        ps=''' 11 /opt/homebrew/bin/node /Users/test/bin-harvest/leadgen-rpc.mjs
 12 /bin/zsh /Users/test/bin-harvest/log-stream-push.sh
 13 /opt/homebrew/bin/node /Users/test/wf-runs/id/runtime/leadgen-workflow.mjs
 15 /usr/bin/python3 /Users/test/.local/share/zenithjoy/leadgen-scripts/job.py
 14 /usr/bin/python3 /Users/test/.local/share/zenithjoy/phone-deploy-tools/abc/deployment-host.py
'''
        self.assertEqual(self.mod.live_writers(Path('/Users/test'),ps),[11,15])


if __name__ == '__main__':
    unittest.main()
