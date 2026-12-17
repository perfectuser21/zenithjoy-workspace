import json
import subprocess
import tempfile
import unittest
from pathlib import Path

from studio import Studio


class Workflow(unittest.TestCase):
    def setUp(self):
        area = tempfile.TemporaryDirectory()
        self.addCleanup(area.cleanup)
        self.home = Path(area.name)
        self.source = self.home / "原片"
        self.out = self.home / "交付"
        self.out.mkdir()
        self.add("1开头", "red", "衣服洗完还有异味吗")
        self.add("2结尾", "blue", "点击查看使用步骤")
        self.app = Studio("测试品", self.source, self.home / "work", self.out)
        self.addCleanup(self.app.close)

    def add(self, slot, color, text):
        folder = self.source / slot
        folder.mkdir(exist_ok=True, parents=True)
        subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "lavfi", "-i",
                        "color=c=" + color + ":s=180x320:r=30:d=1", "-f", "lavfi", "-i",
                        "sine=frequency=500:duration=1", "-c:v", "libx264", "-c:a", "aac",
                        str(folder / "片段.mp4")], check=True)
        (folder / "片段.txt").write_text(text)

    def test_incremental(self):
        app = self.app
        app.scan()
        app.scan()
        rows = app.state()["assets"]
        self.assertEqual(len(rows), 2)
        self.assertFalse(app.plan(6)["plans"])
        for row in rows:
            app.edit(dict(row, status="ready", evidence="人工核对已完成"))
        proposal = app.plan(6)
        self.assertEqual(len(proposal["plans"]), 1)
        app.confirm(dict(proposal, reviewed=True))
        self.add("1开头", "green", "日常清洗怎么做")
        app.scan()
        self.assertEqual(len(app.state()["assets"]), 2)
        with self.assertRaises(ValueError):
            app.confirm(dict(proposal, reviewed=True))
        batch = app.state()["batches"][0]
        self.out.rename(self.home / "offline")
        app.render(batch["id"])
        self.assertEqual(app.state()["batches"][0]["status"], "failed")
        self.assertFalse(self.out.exists())
        (self.home / "offline").rename(self.out)
        app.retry(batch["id"])
        app.render(batch["id"])
        result = app.state()["batches"][0]
        self.assertEqual(result["status"], "done", result)
        self.assertTrue(app.output(batch["id"], 1).is_file())
        proof = json.loads((Path(result["path"]) / "manifest.json").read_text())
        self.assertEqual(proof["plans"], proposal["plans"])
        self.assertEqual(len(proof["outputs"]), 1)
        self.assertTrue((self.source / "1开头/片段.mp4").is_file())
        self.assertFalse(list((app.work / "pending").glob("**/*.mp4")))

    def test_missing_text(self):
        (self.source / "1开头/片段.txt").unlink()
        self.app.scan()
        row = next(a for a in self.app.state()["assets"] if a["slot"] == "1开头")
        with self.assertRaises(ValueError):
            self.app.edit(dict(row, status="ready", evidence="已核对"))
        self.app.edit(dict(row, status="paused"))
        with self.assertRaises(ValueError):
            self.app.edit(row)

    def test_late_text_and_archived_copy(self):
        txt = self.source / '1开头/片段.txt'
        txt.unlink()
        app = self.app
        app.scan()
        txt.write_text('这是开头')
        app.scan()
        rows = app.state()['assets']
        self.assertIn('这是开头', [r['transcript'] for r in rows])
        for r in rows:
            app.edit(dict(r, status='ready'))
        app.confirm(dict(app.plan(2), reviewed=True))
        self.add('1开头', 'green', '这是开头！')
        app.scan()
        row = next(r for r in app.assets() if r['slot'] == '1开头')
        app.edit(dict(row, status='ready'))
        self.assertFalse(app.plan(2)['plans'])

    def test_rollback_while_rendering(self):
        from unittest.mock import patch
        import media
        app = self.app
        app.scan()
        for r in app.assets():
            app.edit(dict(r, status='ready'))
        key = app.confirm(dict(app.plan(1), reviewed=True))
        stitch = media.stitch

        def reject_edit(*args):
            with self.assertRaises(ValueError):
                app.edit(dict(r, revision=0))
            return stitch(*args)

        with patch('media.stitch', reject_edit):
            app.render(key)
        self.assertEqual(app.batch(key)['status'], 'done')
        self.assertEqual(app.batch(key)['completed'], 1)

    def test_optional_review(self):
        from unittest.mock import patch
        app = self.app
        app.ai_model = 'local-example'
        with patch('studio.HTTPConnection') as conn:
            response = conn.return_value.getresponse.return_value
            response.status = 200
            response.read.return_value = b'{"response":"{\\"issues\\":[\\"check\\"]}"}'
            app.scan()
            row = app.assets()[0]
            self.assertIn('AI 提示 · check', row['issues'])
            with self.assertRaises(ValueError):
                app.edit(dict(row, status='ready'))
            response.status = 503
            app.edit(dict(row, transcript='换一句话', status='pending'))
            self.assertIn('模型不可用', ''.join(app.assets()[0]['issues']))

    def test_replaced_delivery_on_restart(self):
        app = self.app
        app.close()
        offline = self.home / "offline"
        self.out.rename(offline)
        self.out.mkdir()
        with self.assertRaisesRegex(ValueError, '交付目录标记'):
            Studio(app.product, self.source, app.work, self.out)
        self.assertFalse(list(self.out.iterdir()))
        self.out.rmdir()
        offline.rename(self.out)
        Studio(app.product, self.source, app.work, self.out).close()

    def test_transcribe_with_offline_model(self):
        from unittest.mock import patch
        from studio import transcribe
        clip = self.source / '1开头/片段.mp4'
        (self.home / 'voice.txt').write_text('中文口播')
        model = self.home / 'small.pt'
        model.touch()
        with patch('studio.subprocess.run') as call:
            self.assertEqual(transcribe(clip, model, self.home), '中文口播')
            args = call.call_args.args[0]
            self.assertEqual(args[0], 'whisper')
            self.assertEqual(args[args.index('--model') + 1], model.resolve())


class Launcher(unittest.TestCase):
    def test_zsh_arguments(self):
        import shutil
        if not shutil.which("zsh"):
            self.skipTest("macOS launcher needs zsh")
        with tempfile.TemporaryDirectory() as home:
            script = Path(__file__).with_name("启动混剪.command").read_text()
            script = script.replace('open "$dir/素材"', ':').replace(
                'exec python3 -B server.py', 'printf "%s\\n"')
            for enabled in [False, True]:
                model = Path(home) / ".cache/whisper/small.pt"
                if enabled:
                    model.parent.mkdir(parents=True)
                    model.touch()
                shims = 'whisper(){ :; }; shasum(){ echo 9ecf779972d90ba49c06d968637d720dd632c55bbf19d441fb42bf17a411e794; };\n'
                launcher = Path(home) / "launch.command"
                launcher.write_text(shims + script)
                result = subprocess.run(["zsh", "-f", launcher], env={"HOME": home, "PATH": "/usr/bin:/bin"},
                                        input="样品\n", text=True, capture_output=True, check=True)
                args = result.stdout.split("--open\n")[-1].splitlines()
                self.assertEqual(args, ["--model", str(model)] if enabled else [])
