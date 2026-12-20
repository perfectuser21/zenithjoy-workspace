"""Execute the Windows branch with a fake interpreter; reject get-pip self-install."""
import pathlib
import subprocess
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[2]

class EmbeddedPipBootstrapTest(unittest.TestCase):
    def test_windows_bootstrap_uses_zipapp_before_module_install(self):
        source = (ROOT / 'scripts/build-install-pack.sh').read_text()
        function = source[source.index('install_embedded_pkgs() {'):source.index('\nINSTALL_OK=0')]
        with tempfile.TemporaryDirectory() as folder:
            root = pathlib.Path(folder)
            (root / 'python.exe').write_text('#!/bin/sh\nprintf "%s\\n" "$*" >> "$CALLS"\ncase "$1" in *get-pip.py) exit 99;; esac\n')
            (root / 'python.exe').chmod(0o755)
            script = 'set -eu\nuname() { echo MINGW64_NT; }\ncurl() { :; }\nshasum() { :; }\n' + function + '\ninstall_embedded_pkgs\n'
            import os
            env = dict(os.environ, PYTHON_EMBED_DIR=folder, SITE_PKGS=folder+'/Lib/site-packages',
                       GETPIP_URL='unused', PIP_ZIPAPP_URL='https://bootstrap.pypa.io/pip/pip.pyz',
                       WHEEL_PKGS='pywinauto pywin32', CALLS=folder+'/calls')
            result = subprocess.run(['bash', '-c', script], env=env, capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            calls = (root / 'calls').read_text().splitlines()
            self.assertIn('hashlib.sha256', calls[0])
            self.assertIn('pip.pyz --version', calls[1])
            self.assertIn('pip.pyz install --upgrade --target', calls[2])
            self.assertIn('import sys, setuptools, pip, wheel', calls[3])
            self.assertTrue(calls[4].startswith('-m pip install --target '))
            self.assertIn('pywinauto pywin32', calls[4])

class InstallArchiveTest(unittest.TestCase):
    def test_build_extracts_real_archives_without_unzip(self):
        import os
        import sys
        import zipfile

        source = (ROOT / 'scripts/build-install-pack.sh').read_text()
        commands = [line.strip() for line in source.splitlines()
                    if line.strip().startswith(('unzip ', 'extract_pack_zip '))]
        # Use the actual build commands, with no external utilities on PATH.
        function = ''
        if 'extract_pack_zip() {' in source:
            start = source.index('extract_pack_zip() {')
            function = source[start:source.index('\n}', start) + 2]
        script = 'set -eu\nPATH=""\n' + function + '\n' + '\n'.join(commands)
        with tempfile.TemporaryDirectory(prefix='zip test ') as folder:
            root = pathlib.Path(folder)
            (root / 'install-pack').mkdir()
            archive = root / 'sample file.zip'
            env = dict(os.environ, AGENT_DIR=str(ROOT), HOST_PYTHON=sys.executable,
                       FFMPEG_TMP=str(archive), PYTHON_EMBED_CACHE='python.zip',
                       PYTHON_EMBED_DIR='embed', HS_ZIP_CACHE='shell.zip', HS_DEST_DIR='shell')
            def run():
                return subprocess.run(['bash', '-c', script], cwd=root, env=env,
                                      capture_output=True, text=True)

            with zipfile.ZipFile(archive, 'w') as z:
                z.writestr('build/bin/ffmpeg.exe', b'MZ\x00\xff')
                z.writestr('build/bin/ffprobe.exe', b'MZ\r\n')
                z.writestr('build/bin/other.exe', b'unused')
            for name in ('python', 'shell'):
                with zipfile.ZipFile(root / (name + '.zip'), 'w') as z:
                    z.writestr('sub/file.exe', name.encode())
            result = run()
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual((root / 'install-pack/ffmpeg.exe').read_bytes(), b'MZ\x00\xff')
            self.assertEqual((root / 'install-pack/ffprobe.exe').read_bytes(), b'MZ\r\n')
            self.assertEqual((root / 'embed/sub/file.exe').read_bytes(), b'python')
            self.assertEqual((root / 'shell/sub/file.exe').read_bytes(), b'shell')
            self.assertFalse((root / 'install-pack/other.exe').exists())

            with zipfile.ZipFile(root / 'shell.zip', 'w') as z:
                z.writestr('../escaped', b'bad')
            self.assertNotEqual(run().returncode, 0)
            self.assertFalse((root / 'escaped').exists())
            (root / 'shell.zip').write_bytes(b'invalid')
            self.assertNotEqual(run().returncode, 0)
            with zipfile.ZipFile(root / 'shell.zip', 'w') as z:
                z.writestr('sub/file.exe', b'shell')
            with zipfile.ZipFile(archive, 'w') as z:
                z.writestr('build/bin/ffmpeg.exe', b'incomplete')
            self.assertNotEqual(run().returncode, 0)
            self.assertEqual((root / 'install-pack/ffmpeg.exe').read_bytes(), b'MZ\x00\xff')

if __name__ == '__main__': unittest.main()
