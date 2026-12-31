"""Real bootstrap subprocess + real temporary Git objects; transport failures are isolated."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

BOOTSTRAP = Path(__file__).with_name('bootstrap.py')
if not BOOTSTRAP.exists():
    BOOTSTRAP = Path(__file__).resolve().parents[1] / 'skills-source.py'

class BootstrapFetchTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='skills-fetch-contract-')
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.workspace = self.root / 'workspace'
        self.workspace.mkdir()
        self.origin = self.root / 'origin'
        (self.origin / 'distribution').mkdir(parents=True)
        self.loader = self.origin / 'distribution/skills_source.py'
        # This is the downstream process boundary, not a copy of bootstrap/fetch logic.
        self.loader.write_text("import pathlib,sys\nw=pathlib.Path(sys.argv[sys.argv.index('--workspace')+1])\n(w/'loader-called').write_text(sys.argv[1])\nif sys.argv[1]=='verify' and (w/'force-verify-failure').exists():\n print('fixture verify rejected changed content',file=sys.stderr);sys.exit(9)\nprint('fixture downstream loader completed')\n")
        self.git = shutil.which('git')
        subprocess.run([self.git, 'init', '-q', str(self.origin)], check=True)
        subprocess.run([self.git, '-C', str(self.origin), 'add', '.'], check=True)
        subprocess.run([self.git, '-C', str(self.origin), '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture source'], check=True)
        self.revision = subprocess.check_output([self.git, '-C', str(self.origin), 'rev-parse', 'HEAD'], text=True).strip()
        self.lock = {'repository':'perfectuser21/zenithjoy-skills','revision':self.revision,'profile':'fixture','loader_sha256':hashlib.sha256(self.loader.read_bytes()).hexdigest()}
        self.write_lock()
        self.log = self.root / 'fetch.jsonl'
        self.bin = self.root / 'bin'
        self.bin.mkdir()
        wrapper = self.bin / 'git'
        wrapper.write_text('''#!'''+sys.executable+'''
import hashlib,json,os,pathlib,shlex,stat,subprocess,sys,time
args=sys.argv[1:]
if 'index-pack' in args and os.environ.get('FIXTURE_SLOW_IMPORT'):
 time.sleep(0.75)
if 'index-pack' in args and os.environ.get('FIXTURE_INDEX_FAILURE'):
 print('cache import failed', file=sys.stderr);sys.exit(1)
if os.environ.get('FIXTURE_ONLY_SSH') and os.environ.get('GIT_ALLOW_PROTOCOL') != 'ssh':
 print('fixture requires unchanged SSH-only policy', file=sys.stderr);sys.exit(1)
if 'fetch' not in args or pathlib.Path(args[-2]).is_absolute(): os.execv(os.environ['FIXTURE_REAL_GIT'],['git',*args])
log=pathlib.Path(os.environ['FIXTURE_FETCH_LOG']);previous=log.read_text().splitlines() if log.exists() else []
ssh=os.environ.get('GIT_SSH_COMMAND','');parts=shlex.split(ssh);identity=os.environ.get('SKILLS_SOURCE_IDENTITY_PATH') or (parts[parts.index('-i')+1] if '-i' in parts else None)
entry={'args':args,'ssh':ssh,'identity_sha256':hashlib.sha256(pathlib.Path(identity).read_bytes()).hexdigest() if identity else None,'identity_mode':stat.S_IMODE(pathlib.Path(identity).stat().st_mode) if identity else None,'key_env_present':'SKILLS_SOURCE_SSH_KEY' in os.environ}
with log.open('a') as out:out.write(json.dumps(entry)+'\\n')
if not previous and os.environ.get('FIXTURE_STALE_LOCK'):
 (pathlib.Path(args[args.index('-C')+1])/'.git'/'shallow.lock').touch()
 time.sleep(5)
time.sleep(float(os.environ.get('FIXTURE_FETCH_SLEEP','0')))
if os.environ.get('FIXTURE_EXECUTE_SSH'):subprocess.run(ssh,shell=True,check=True,stdin=subprocess.DEVNULL)
if len(previous)<int(os.environ['FIXTURE_FETCH_FAILURES']):
 print(os.environ['FIXTURE_FETCH_ERROR'],file=sys.stderr);sys.exit(128)
if not os.environ.get('FIXTURE_ONLY_SSH'):
 index=args.index('fetch');args[index+3]=os.environ['FIXTURE_SOURCE']
os.execv(os.environ['FIXTURE_REAL_GIT'],['git',*args])
''')
        wrapper.chmod(0o755)
        self.identity = self.root / 'fixture-identity'
        subprocess.run(['ssh-keygen','-q','-t','ed25519','-N','','-C','fixture-local-only','-f',str(self.identity)],check=True,stdin=subprocess.DEVNULL,timeout=5,capture_output=True)
        self.private_lines = self.identity.read_text().splitlines()
        self.key = self.identity.read_text().replace('\n','\r\n').rstrip('\r\n')
        self.fingerprint = subprocess.check_output(['ssh-keygen','-l','-E','sha256','-f',str(self.identity)+'.pub'],text=True,timeout=5).split()[1]
        self.env = {**os.environ,'PATH':str(self.bin)+os.pathsep+os.environ['PATH'],'SKILLS_SOURCE_SSH_KEY':self.key,'FIXTURE_REAL_GIT':self.git,'FIXTURE_REAL_SSH':shutil.which('ssh'),'FIXTURE_SOURCE':str(self.origin),'FIXTURE_FETCH_LOG':str(self.log),'FIXTURE_FETCH_FAILURES':'0','FIXTURE_FETCH_ERROR':'git@github.com: Permission denied (publickey).'}

    def write_lock(self):
        (self.workspace / '.skills-source.json').write_text(json.dumps(self.lock))

    def run_bootstrap(self, command='install'):
        return subprocess.run([sys.executable,str(BOOTSTRAP),command,'--workspace',str(self.workspace)],env=self.env,cwd=self.root,capture_output=True,text=True,timeout=25)

    def attempts(self):
        return [json.loads(line) for line in self.log.read_text().splitlines()] if self.log.exists() else []

    def test_two_publickey_failures_then_success_use_same_revision_identity_and_no_other_credentials(self):
        self.env['FIXTURE_FETCH_FAILURES']='2'
        result=self.run_bootstrap()
        self.assertEqual(result.returncode,0,result.stderr)
        attempts=self.attempts();self.assertEqual(len(attempts),3)
        for attempt in attempts:
            self.assertEqual(attempt['args'][-1],self.revision)
            self.assertEqual(attempt['args'][-2],'git@github.com:perfectuser21/zenithjoy-skills.git')
            self.assertFalse(attempt['key_env_present'])
            self.assertEqual(attempt['identity_mode'],0o600)
            for option in ['-F /dev/null','IdentitiesOnly=yes','IdentityAgent=none','BatchMode=yes','ConnectTimeout=10','ConnectionAttempts=1','StrictHostKeyChecking=yes']:
                self.assertIn(option,attempt['ssh'])
        self.assertEqual(len({a['ssh'] for a in attempts}),1)
        expected=hashlib.sha256((self.key.replace('\r\n','\n').rstrip()+'\n').encode()).hexdigest()
        self.assertEqual({a['identity_sha256'] for a in attempts},{expected})
        for secret_line in self.private_lines:
            self.assertNotIn(secret_line,result.stdout+result.stderr)
        self.assertNotIn(self.identity.with_suffix('.pub').read_text().split()[1],result.stdout+result.stderr)
        metadata='skill source identity type=ssh-ed25519 fingerprint='+self.fingerprint
        self.assertEqual(result.stderr.count(metadata),1)
        self.assertLess(result.stderr.index(metadata),result.stderr.index('fetch attempt'))
        self.assertEqual((self.workspace/'loader-called').read_text(),'install')

    def test_auth_retry_exhaustion_stays_fatal_and_preserves_original_error(self):
        self.env['FIXTURE_FETCH_FAILURES']='99'
        result=self.run_bootstrap();self.assertNotEqual(result.returncode,0)
        self.assertEqual(len(self.attempts()),3)
        self.assertIn('Permission denied (publickey)',result.stderr)
        self.assertFalse((self.workspace/'loader-called').exists())

    def test_identity_format_error_is_permanent_and_is_not_retried(self):
        self.env.update(FIXTURE_FETCH_FAILURES='99',FIXTURE_FETCH_ERROR='Load key "fixture": invalid format')
        result=self.run_bootstrap();self.assertNotEqual(result.returncode,0);self.assertEqual(len(self.attempts()),1)
        self.assertIn('invalid format',result.stderr)

    def test_repository_permission_error_is_permanent_and_not_retried(self):
        self.env.update(FIXTURE_FETCH_FAILURES='99',FIXTURE_FETCH_ERROR='ERROR: Repository not found.')
        result=self.run_bootstrap();self.assertNotEqual(result.returncode,0);self.assertEqual(len(self.attempts()),1)
        self.assertIn('Repository not found',result.stderr)

    def test_missing_key_fails_before_network_without_https_or_other_credential_fallback(self):
        self.env.pop('SKILLS_SOURCE_SSH_KEY')
        result=self.run_bootstrap();self.assertNotEqual(result.returncode,0);self.assertEqual(self.attempts(),[])
        self.assertIn('SKILLS_SOURCE_SSH_KEY',result.stderr)

    def test_malformed_revision_fails_before_network(self):
        self.lock['revision']='not-a-complete-sha';self.write_lock()
        result=self.run_bootstrap();self.assertNotEqual(result.returncode,0);self.assertEqual(self.attempts(),[])

    def test_unknown_fixed_revision_remains_fatal_without_retrying_different_refs(self):
        self.lock['revision']='0'*40;self.write_lock()
        result=self.run_bootstrap();self.assertNotEqual(result.returncode,0);self.assertEqual(len(self.attempts()),1)
        self.assertEqual(self.attempts()[0]['args'][-1],'0'*40)

    def test_downstream_verify_failure_is_fatal_and_does_not_retry_fetch_or_install(self):
        (self.workspace/'force-verify-failure').touch()
        result=self.run_bootstrap('verify');self.assertNotEqual(result.returncode,0)
        self.assertEqual(len(self.attempts()),1)
        self.assertEqual((self.workspace/'loader-called').read_text(),'verify')
        self.assertIn('fixture verify rejected changed content',result.stderr)

    def test_cached_fixed_object_does_not_require_network_or_a_key(self):
        subprocess.run([self.git,'clone','-q',str(self.origin),str(self.workspace/'.skills-source')],check=True)
        self.env.pop('SKILLS_SOURCE_SSH_KEY')
        result=self.run_bootstrap();self.assertEqual(result.returncode,0,result.stderr);self.assertEqual(self.attempts(),[])

    def test_git_error_cannot_echo_private_identity_content(self):
        self.env.update(FIXTURE_FETCH_FAILURES='99',FIXTURE_FETCH_ERROR='invalid format '+self.private_lines[1])
        result=self.run_bootstrap();self.assertNotEqual(result.returncode,0)
        self.assertIn('invalid format',result.stderr)
        for secret_line in self.private_lines:self.assertNotIn(secret_line,result.stdout+result.stderr)

    def run_short_deadline(self):
        launcher=self.root/'deadline-test.py'
        # Only the fetch that sleeps should have a short deadline. The healthy
        # retry and local pack import still use the production process limits.
        launcher.write_text(f"""import importlib.util
import os
from pathlib import Path
import subprocess

spec = importlib.util.spec_from_file_location('candidate', {str(BOOTSTRAP)!r})
candidate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(candidate)
candidate.FETCH_RETRY_DELAYS = (0, 0)
run = subprocess.run

def run_with_deadline(args, **options):
    if 'fetch' in args and (os.getenv('FIXTURE_FETCH_SLEEP') or not Path(os.environ['FIXTURE_FETCH_LOG']).exists()):
        options['timeout'] = min(options['timeout'], 0.5)
    return run(args, **options)

subprocess.run = run_with_deadline
candidate.main()
""")
        return subprocess.run([sys.executable,str(launcher),'install','--workspace',str(self.workspace)],env=self.env,capture_output=True,text=True,timeout=8)

    def test_process_deadline_retries_are_bounded_and_remain_fatal(self):
        self.env['FIXTURE_FETCH_SLEEP']='2'
        result=self.run_short_deadline()
        self.assertNotEqual(result.returncode,0);self.assertEqual(len(self.attempts()),3)
        self.assertIn('transport_timeout',result.stderr);self.assertIn('timed out',result.stderr)
        self.assertFalse((self.workspace/'loader-called').exists())

    def test_process_deadline_leaves_shallow_lock_but_next_fetch_succeeds(self):
        self.env['FIXTURE_STALE_LOCK'] = '1'
        result = self.run_short_deadline()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('transport_timeout', result.stderr)
        attempts = self.attempts()
        self.assertEqual(len(attempts), 2)
        self.assertEqual({a['args'][-1] for a in attempts}, {self.revision})
        self.assertEqual(len({a['identity_sha256'] for a in attempts}), 1)
        sources = [Path(a['args'][a['args'].index('-C') + 1]) for a in attempts]
        self.assertNotEqual(*sources)
        self.assertFalse(any(source.exists() for source in sources))
        self.assertEqual((self.workspace/'loader-called').read_text(), 'install')
        self.env.pop('SKILLS_SOURCE_SSH_KEY')
        verify = self.run_bootstrap('verify')
        self.assertEqual(verify.returncode, 0, verify.stderr)
        self.assertEqual(self.attempts(), attempts)

    def test_process_deadline_with_ssh_only_cold_and_existing_shallow_cache(self):
        # Match the deployment caller. Local upload-pack impersonates the remote
        # so Git itself enforces the protocol policy without external traffic.
        ssh = self.bin / 'ssh'
        ssh.write_text('#!' + sys.executable + """
import os,sys
assert os.environ['GIT_ALLOW_PROTOCOL'] == 'ssh'
assert 'git@github.com' in sys.argv
os.execv(os.environ['FIXTURE_REAL_GIT'], ['git', 'upload-pack', os.environ['FIXTURE_SOURCE']])
""")
        ssh.chmod(0o755)
        # Local pack import can take longer than the injected fetch deadline.
        self.env.update(GIT_ALLOW_PROTOCOL='ssh', FIXTURE_ONLY_SSH='1',
                        FIXTURE_STALE_LOCK='1', FIXTURE_SLOW_IMPORT='1')
        cache = self.workspace / '.skills-source'
        revisions = []
        for n in range(2):
            subprocess.run([self.git, '-C', str(self.origin), '-c', 'user.name=Fixture',
                            '-c', 'user.email=fixture@example.invalid', '-c', 'core.hooksPath=/dev/null',
                            '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-qm', str(n)], check=True)
            revision = subprocess.check_output([self.git, '-C', str(self.origin), 'rev-parse', 'HEAD'], text=True).strip()
            revisions.append(revision)
            self.lock['revision'] = revision
            self.write_lock()
            self.log.unlink(missing_ok=True)
            result = self.run_short_deadline()
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn('transport_timeout', result.stderr)
            self.assertEqual([a['args'][-1] for a in self.attempts()], [revision, revision])
            git = [self.git, '-C', str(cache)]
            self.assertEqual(subprocess.check_output([*git, 'rev-parse', 'HEAD'], text=True).strip(), revision)
            subprocess.run([*git, 'fsck', '--full', *revisions], check=True, capture_output=True)
        self.env.pop('SKILLS_SOURCE_SSH_KEY')
        self.log.unlink()
        verify = self.run_bootstrap('verify')
        self.assertEqual(verify.returncode, 0, verify.stderr)
        self.assertEqual(self.attempts(), [])

    def test_existing_cache_lock_cleanup_after_local_import_failure(self):
        self.env['FIXTURE_INDEX_FAILURE'] = '1'
        result = self.run_bootstrap()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('cache import failed', result.stderr)
        self.assertEqual(len(self.attempts()), 1)
        self.assertFalse((self.workspace / 'loader-called').exists())
        cache = self.workspace / '.skills-source' / '.git'
        self.assertFalse((cache / 'shallow.lock').exists())
        self.assertFalse((cache / 'shallow').exists())
        self.env.pop('FIXTURE_INDEX_FAILURE')
        result = self.run_bootstrap()
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_existing_cache_lock_is_never_removed(self):
        cache = self.workspace / '.skills-source'
        subprocess.run([self.git, 'init', '-q', str(cache)], check=True)
        lock = cache / '.git' / 'shallow.lock'
        lock.write_text('another writer')
        result = self.run_bootstrap()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('shallow.lock', result.stderr)
        self.assertEqual(lock.read_text(), 'another writer')
        self.assertEqual(len(self.attempts()), 1)
        self.assertFalse((self.workspace/'loader-called').exists())

    def test_identity_diagnostic_failure_does_not_swallow_fetch_failure_or_leak_its_output(self):
        keygen=self.bin/'ssh-keygen'
        keygen.write_text('#!'+sys.executable+'\nimport sys\nprint('+repr(self.private_lines[1])+',file=sys.stderr);sys.exit(1)\n')
        keygen.chmod(0o755)
        self.env['FIXTURE_FETCH_FAILURES']='99'
        result=self.run_bootstrap();self.assertNotEqual(result.returncode,0);self.assertEqual(len(self.attempts()),3)
        self.assertIn('identity diagnostic unavailable',result.stderr)
        self.assertIn('Permission denied (publickey)',result.stderr)
        for secret_line in self.private_lines:self.assertNotIn(secret_line,result.stdout+result.stderr)

    def test_identity_diagnostic_failure_does_not_swallow_downstream_verify_failure(self):
        keygen=self.bin/'ssh-keygen';keygen.write_text('#!/bin/sh\nexit 1\n');keygen.chmod(0o755)
        (self.workspace/'force-verify-failure').touch()
        result=self.run_bootstrap('verify');self.assertNotEqual(result.returncode,0);self.assertEqual(len(self.attempts()),1)
        self.assertIn('fixture verify rejected changed content',result.stderr)

    def test_identity_diagnostic_is_noninteractive_and_has_a_real_deadline(self):
        keygen=self.bin/'ssh-keygen'
        keygen.write_text('#!'+sys.executable+'\nimport json,pathlib,sys,time\npathlib.Path('+repr(str(self.root/'keygen-args'))+').write_text(json.dumps(sys.argv[1:]))\nassert sys.stdin.read()==""\ntime.sleep(8)\n')
        keygen.chmod(0o755)
        self.env.update(FIXTURE_FETCH_FAILURES='99',FIXTURE_FETCH_ERROR='Repository not found.')
        import time
        start=time.monotonic();result=self.run_bootstrap();elapsed=time.monotonic()-start
        self.assertNotEqual(result.returncode,0);self.assertLess(elapsed,7)
        args=json.loads((self.root/'keygen-args').read_text())
        self.assertEqual(args[:3],['-y','-P','']);self.assertEqual(args[3],'-f')
        self.assertEqual(len(self.attempts()),1)
        self.assertIn('identity diagnostic unavailable',result.stderr)
        self.assertIn('Repository not found.',result.stderr)

    def test_hostile_temp_paths_are_literal_at_the_actual_git_ssh_shell_boundary(self):
        directory=self.root/"temp ' \" $(touch PWN_DOLLAR) `touch PWN_TICK` ; &"
        directory.mkdir()
        sshlog=self.root/'ssh-argv.json'
        self.env.update(TMPDIR=str(directory),TMP=str(directory),TEMP=str(directory),FIXTURE_EXECUTE_SSH='1',FIXTURE_SSH_LOG=str(sshlog))
        ssh=self.bin/'ssh'
        ssh.write_text('#!'+sys.executable+'\nimport json,os,pathlib,sys,subprocess\na=sys.argv[1:];key=pathlib.Path(a[a.index("-i")+1]);assert key.is_file()\nr=subprocess.run([os.environ["FIXTURE_REAL_SSH"],"-G",*a,"example.invalid"],stdin=subprocess.DEVNULL,capture_output=True,text=True,check=True,timeout=5)\nassert next(x for x in r.stdout.splitlines() if x.startswith("userknownhostsfile "))=="userknownhostsfile "+os.environ["SKILLS_SOURCE_HOSTS_PATH"]\npathlib.Path(os.environ["FIXTURE_SSH_LOG"]).write_text(json.dumps(a))\n')
        ssh.chmod(0o755)
        result=self.run_bootstrap();self.assertEqual(result.returncode,0,result.stderr)
        args=json.loads(sshlog.read_text());self.assertIn(str(directory),args[args.index('-i')+1])
        self.assertFalse((self.root/'PWN_DOLLAR').exists());self.assertFalse((self.root/'PWN_TICK').exists())
        for secret_line in self.private_lines:self.assertNotIn(secret_line,result.stdout+result.stderr)

    def test_loader_checksum_failure_is_fatal_after_one_fetch(self):
        self.lock['loader_sha256']='0'*64;self.write_lock()
        result=self.run_bootstrap();self.assertNotEqual(result.returncode,0);self.assertEqual(len(self.attempts()),1)
        self.assertIn('loader checksum mismatch',result.stderr)
        self.assertFalse((self.workspace/'loader-called').exists())

    def run_action(self, lock=None, **overrides):
        import textwrap
        central = BOOTSTRAP.name == 'bootstrap.py'
        action = (BOOTSTRAP.with_name('action.yml') if central else
                  BOOTSTRAP.parents[1] / '.github/actions/skills-source/action.yml')
        ensure = BOOTSTRAP.with_name('ensure.sh' if central else 'ensure-skills-source.sh')
        scripts = self.workspace / 'scripts'
        scripts.mkdir(exist_ok=True)
        shutil.copyfile(BOOTSTRAP, scripts / 'skills-source.py')
        shutil.copyfile(ensure, scripts / 'ensure-skills-source.sh')
        self.lock.update(version=1, profile='zenithjoy')
        self.lock.update(lock or {})
        self.write_lock()
        subprocess.run([self.git, 'init', '-q', str(self.workspace)], check=True)
        # Only substitute the remote. Fetch and checkout still use real Git objects.
        (self.bin / 'git').write_text(f"""#!{sys.executable}
import os,sys
args=sys.argv[1:]
if 'fetch' in args:
    url='https://github.com/perfectuser21/zenithjoy-skills.git'
    assert url in args and {self.revision!r} in args
    assert not os.environ.get('SKILLS_SOURCE_SSH_KEY')
    args[args.index(url)]={str(self.origin)!r}
    open({str(self.log)!r},'a').write('public\\n')
os.execv({self.git!r},['git',*args])
""")
        self.export = self.root / 'github-env'
        env = dict(PATH=self.env['PATH'], HOME=str(self.root), GITHUB_WORKSPACE=str(self.workspace),
                   RUNNER_TEMP=str(self.root), GITHUB_ENV=str(self.export), GITHUB_ACTOR='dependabot[bot]',
                   GITHUB_EVENT_NAME='pull_request', GITHUB_REPOSITORY='perfectuser21/zenithjoy-workspace',
                   SKILLS_SOURCE_SSH_KEY='', GIT_TERMINAL_PROMPT='0')
        env.update(overrides)
        shell = textwrap.dedent(action.read_text().split('run: |\n', 1)[1])
        return subprocess.run(['bash', '-eo', 'pipefail', '-c', shell], cwd=self.workspace,
                              env=env, capture_output=True, text=True, timeout=20)

    def test_workspace_bot_public_pin(self):
        result = self.run_action()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((self.workspace / 'loader-called').read_text(), 'verify')
        self.assertEqual(self.log.read_text(), 'public\n')
        name, path = self.export.read_text().strip().split('=', 1)
        self.assertEqual(name, 'SKILLS_SOURCE_DIR')
        self.assertEqual(subprocess.check_output([self.git, '-C', path, 'rev-parse', 'HEAD'],
                                                 text=True).strip(), self.revision)

    def test_workspace_bot_denies_other_contexts_and_invalid_locks(self):
        for key, value in [('GITHUB_ACTOR','user'), ('GITHUB_EVENT_NAME','pull_request_target'),
                           ('GITHUB_REPOSITORY','other/repo')]:
            self.assertNotEqual(self.run_action(**{key:value}).returncode, 0)
        for key, value in [('revision','main'), ('profile','other'), ('repository','other/repo')]:
            self.assertNotEqual(self.run_action({key:value}).returncode, 0)
            self.lock.update(revision=self.revision, repository='perfectuser21/zenithjoy-skills')
        self.assertFalse(self.log.exists())
        self.assertNotEqual(self.run_action({'loader_sha256':'0'*64}).returncode, 0)
        self.assertFalse((self.workspace / 'loader-called').exists())
        self.assertFalse(self.export.exists())

if __name__=='__main__':
    unittest.main()
