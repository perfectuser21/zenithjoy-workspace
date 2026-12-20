import importlib.util,json,tempfile,unittest
from pathlib import Path
from unittest.mock import patch


def module(name):
 spec=importlib.util.spec_from_file_location(name,Path(__file__).resolve().parent.parent/(name+'.py'))
 mod=importlib.util.module_from_spec(spec)
 spec.loader.exec_module(mod)
 return mod


class LayoutTests(unittest.TestCase):
 def test_only_matching_fixed_protocol_can_start(self):
  g=module('deployment-guard')
  for protocol in (g.V1,g.V2,'unknown'):
   data=g.canonical({'protocol':protocol})+b'\n'
   with patch.object(g.subprocess,'check_output',return_value=data),patch.object(g,'raw',return_value=data):
    if protocol=='unknown':
     with self.assertRaisesRegex(ValueError,'unknown'):g.fixed_protocol()
    else:self.assertEqual(g.fixed_protocol(),protocol)
  with patch.object(g.subprocess,'check_output',return_value=g.canonical({'protocol':g.V1})),patch.object(g,'raw',return_value=g.canonical({'protocol':g.V2})):
   with self.assertRaisesRegex(ValueError,'changed'):g.fixed_protocol()

 def test_v2_guard_uses_independent_root_and_preserves_unknown_run_barrier(self):
  import os,subprocess,sys
  g=module('deployment-guard')
  code=g.server_for('phone-package-transaction-v2')
  for state in ('clear','unknown','legacy','symlink'):
   with self.subTest(state=state),tempfile.TemporaryDirectory() as tmp:
    home=Path(tmp).resolve()
    root=home/'.local/share/zenithjoy/phone-deployment'
    if state=='legacy':(home/'.openclaw/commander').mkdir(parents=True)
    if state=='symlink':(home/'.local').symlink_to(home)
    if state=='unknown':
     run=home/'wf-agent-runs/old';run.mkdir(parents=True)
     (run/'runtime.json').write_text('{"phase":"blocked","execution_stopped":false}')
    env=dict(os.environ,HOME=str(home))
    result=subprocess.run([sys.executable,'-u','-c',code],env=env,capture_output=True,
     input=b'{"action":"admit"}\n{"action":"complete"}\n',timeout=10)
    replies=[json.loads(line) for line in result.stdout.splitlines()]
    if state=='clear':
     self.assertEqual(result.returncode,0,result.stderr)
     self.assertEqual(replies,[{key:True,'target':'mmv'} for key in ('locked','admitted','completed')])
     self.assertTrue((root/'.deployment.lock').is_file())
     self.assertFalse((root/'.deploying').exists())
    else:
     self.assertNotEqual(result.returncode,0)
     self.assertFalse(any(row.get('admitted') for row in replies))
    if state!='legacy':self.assertFalse((home/'.openclaw').exists())
    else:self.assertEqual(list((home/'.openclaw/commander').iterdir()),[])
    if state=='symlink':self.assertFalse((home/'share').exists())
  with self.assertRaises(ValueError):g.server_for('unknown')


class ArchiveTests(unittest.TestCase):
 def fixture(self):
  tmp=tempfile.TemporaryDirectory()
  self.addCleanup(tmp.cleanup)
  home=Path(tmp.name).resolve()
  g=module('deployment-guard')
  base=module('__tests__/deployment-installed.test').FailedAdmissionTests()
  root,directory,task,proof,get,_,seal=base.fixture(home)
  env=task['result']['workflow_control']['envelope']
  env['workflow_key']='fixture.internal'
  rid=env['definition']['release_id'];oid='99999999-9999-4999-8999-999999999999'
  env['definition']['observation_id']=oid
  (directory/'envelope.json').write_text(json.dumps(env))
  manifest=g.read(root/'runtime-manifest.json')
  manifest['releases']={rid:{'workflows':{env['workflow_key']:{'snapshot_sha256':env['definition']['snapshot_sha256']}}}}
  file=home/'.local/share/zenithjoy/retirement-recovery'/rid/'historical-runtime-manifest.json'
  file.parent.mkdir(parents=True);file.write_bytes(g.canonical(manifest));file.chmod(0o600)
  root.rename(home/'retired-fixture')
  repo='perfectuser21/zenithjoy-workspace';sha='e'*40
  evidence=dict(source_repo=repo,source_commit=sha,installed_runtime_manifest_sha256=g.hashlib.sha256(file.read_bytes()).hexdigest())
  key=g.digest(dict(release_id=rid,host='mmv',attempt_key='test'))
  observed=home/'.config/zenithjoy/deployments'/(key+'.evidence.json')
  observed.parent.mkdir(parents=True);observed.write_bytes(g.canonical(evidence))
  payload=dict(environment='production',target='mmv',attempt_key='test',components=[dict(kind='repo',repo=repo,revision=sha)],evidence_ref='deployment-sha256:'+g.digest(evidence))
  obs=dict(id=oid,release_id=rid,payload=payload,payload_sha256=g.digest(payload))
  review={k:proof[k] for k in ('task_id','run_id','attempt','owner_epoch','input_sha256','definition_snapshot_sha256','cleanup_sha256','files','effects','retry_safe')}
  review.update(scope='cleanup_only',verdict='PASS')
  proof['attestation_sha256']=g.digest(review);seal()
  check=dict(id=proof['verification_task_id'],status='completed',payload=dict(publication_allowed=False),result=dict(commander_failure_verification=review))
  def request(path):
   if path=='/api/brain/tasks/'+check['id']:return check
   if path=='/api/brain/releases/'+rid+'/observations/'+oid:return {'observation':obs}
   return get(path)
  g.DEPLOYMENT_PROTOCOL=g.V2
  return g,home,directory,request,proof,file,observed,obs,check

 def test_archive_only_for_stopped_failure_and_never_for_legacy_restore(self):
  g,h,d,get,p,file,ev,obs,check=self.fixture()
  self.assertEqual(g.failed_proof(h,d,get),p['sha256'])
  self.assertFalse((h/'.openclaw/commander').exists())
  g.DEPLOYMENT_PROTOCOL=g.V1
  with self.assertRaises(FileNotFoundError):g.failed_proof(h,d,get)

 def test_drift_in_any_historical_proof_blocks(self):
  for scenario in ('archive','reply','observed','review','publication','original','directory','extra','link'):
   with self.subTest(scenario=scenario):
    g,h,d,get,p,file,ev,obs,check=self.fixture()
    if scenario=='archive':file.write_bytes(file.read_bytes()+b' ')
    if scenario=='reply':obs['id']='other'
    if scenario=='observed':ev.write_bytes(b'{}')
    if scenario=='review':check['result']['commander_failure_verification']['verdict']='FAIL'
    if scenario=='publication':check['payload']['publication_allowed']=True
    if scenario=='original':(h/'retired-fixture').rename(h/'.openclaw/commander')
    if scenario=='directory':
     (d/'evidence').rename(d/'old');(d/'evidence').mkdir()
     (d/'evidence/cleanup.png').write_bytes(b'actual-cleanup')
    if scenario=='extra':(d/'delivery.json').write_bytes(b'{}')
    if scenario=='link':file.rename(h/'copy');file.symlink_to(h/'copy')
    with self.assertRaises((ValueError,OSError)):g.failed_proof(h,d,get)

 def test_held_admission_rechecks_archived_bytes(self):
  g,h,d,get,p,file,ev,obs,check=self.fixture()
  with patch.object(g.subprocess,'run',return_value=g.subprocess.CompletedProcess([],1)):
   with g.commander_admission(h,get) as verify:
    verify();file.write_bytes(file.read_bytes()+b' ')
    with self.assertRaises(ValueError):verify()

if __name__=='__main__':unittest.main()
