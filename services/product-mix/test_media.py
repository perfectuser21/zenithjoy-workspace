import json
import subprocess
import tempfile
import unittest
from pathlib import Path

from media import normalize, stitch


class TestMedia(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.folder = Path(directory.name)

    def sample(self, name, volume):
        path = self.folder / f"{name}.mp4"
        args = ["ffmpeg", "-v", "error", "-f", "lavfi", "-i",
                "color=c=red:s=320x180:d=1.2:r=25"]
        if volume is not None:
            args += ["-f", "lavfi", "-i", "sine=f=440:r=44100:d=1.2",
                     "-af", f"volume={volume}", "-c:a", "aac"]
        subprocess.run(args + ["-c:v", "libx264", path], check=True)
        return path

    def test_quiet_and_loud(self):
        clips, reports = [], []
        for i, volume in enumerate(["-16dB", "12dB"]):
            source = self.sample(str(i), volume)
            before = source.read_bytes()
            target = self.folder / f"{i} normalized.mp4"
            reports.append(normalize(source, target))
            self.assertEqual(source.read_bytes(), before)
            clips.append(target)
        self.assertGreater(reports[1]["inputLufs"] - reports[0]["inputLufs"], 20)
        self.assertEqual(reports[0]["fingerprint"], reports[1]["fingerprint"])
        output = self.folder / "final.mp4"
        finished = stitch(clips, output)
        for info in [*reports, finished]:
            self.assertEqual(info["issues"], [])
            self.assertLessEqual(info["peak"], -2)
            self.assertAlmostEqual(info["lufs"], -16, delta=1)
        self.assertAlmostEqual(finished["duration"], 2.4, delta=0.04)
        v, a = json.loads(subprocess.check_output(
            ["ffprobe", "-v", "error", "-show_streams", "-of", "json", output]))["streams"]
        self.assertEqual((v["width"], v["height"], v["r_frame_rate"], v["codec_name"]),
                         (1080, 1920, "30/1", "h264"))
        self.assertEqual((a["sample_rate"], a["channels"], a["codec_name"]), ("48000", 2, "aac"))
        self.assertAlmostEqual(float(v["start_time"]), float(a["start_time"]), delta=.001)
        self.assertAlmostEqual(float(v["duration"]), float(a["duration"]), delta=.04)

    def test_silence_and_missing_audio(self):
        for i, volume in enumerate(["0", None]):
            source = self.sample(str(i), volume)
            report = normalize(source, self.folder / f"silent{i}.mp4")
            self.assertTrue(report["issues"])
            self.assertIsNone(report["lufs"])
            json.dumps(report, allow_nan=False)

    def test_bad_input_and_existing_target(self):
        original = self.sample("original", "1")
        before = original.read_bytes()
        with self.assertRaises(FileExistsError):
            normalize(original, original)
        self.assertEqual(original.read_bytes(), before)
        broken = self.folder / "broken.mp4"
        broken.write_bytes(b"bad")
        with self.assertRaises(ValueError):
            normalize(broken, self.folder / "out.mp4")
