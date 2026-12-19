"""Local product video normalization and delivery checks, using FFmpeg."""
import hashlib
import json
import math
import subprocess
import tempfile
from pathlib import Path


def _run(args):
    try:
        return subprocess.run(args, stdin=subprocess.DEVNULL, capture_output=True,
                              timeout=1200, check=True)
    except subprocess.CalledProcessError as exc:
        raise ValueError("媒体处理失败：" + exc.stderr.decode(errors="replace")[-320:]) from exc


def _input(path):
    return ["-protocol_whitelist", "file", "-f", "mov", "-i", Path(path).resolve(strict=True)]


def _ffmpeg(*args, log="error"):
    return _run(["ffmpeg", "-nostdin", "-hide_banner", "-nostats", "-n", "-xerror",
                 "-loglevel", log, "-filter_threads", "2", *args])


def _streams(path):
    data = json.loads(_run(["ffprobe", "-v", "error", *_input(path), "-show_streams",
                            "-of", "json"]).stdout)["streams"]
    video = next((s for s in data if s["codec_type"] == "video"
                  and not s["disposition"]["attached_pic"]), None)
    if not video or not 0 < float(video.get("duration", 0)) < math.inf:
        raise ValueError("无有效视频或时长")
    return video, next((s for s in data if s["codec_type"] == "audio"), None)


_stereo = "aresample=48000,aformat=channel_layouts=stereo"
_loudness = "loudnorm=I=-16:TP=-3:LRA=20"


def _measure(path):
    result = _ffmpeg(*_input(path), "-map", "0:a:0", "-af",
                     f"{_stereo},{_loudness}:print_format=json", "-f", "null", "-", log="info")
    text = result.stderr.decode(errors="replace")
    start = text.rfind('"input_i"')
    if start < 0:
        raise ValueError("无法测量响度")
    return json.JSONDecoder().raw_decode(text[text.rfind("{", 0, start):])[0]


def _finite(value):
    number = float(value)
    return number if math.isfinite(number) else None


def _video_frames(path):
    video, audio = _streams(path)
    if (video["codec_name"] != "h264" or video["width"] != 1080 or video["height"] != 1920
            or video["r_frame_rate"] != "30/1" or not audio or audio["codec_name"] != "aac"
            or audio["sample_rate"] != "48000" or audio["channels"] != 2):
        raise ValueError("未达到混剪音视频格式要求")
    if abs(float(video["start_time"]) - float(audio["start_time"])) > .04:
        raise ValueError("音视频起点不同步")
    frames = int(video["nb_frames"])
    if max(abs(float(stream["duration"]) - frames / 30) for stream in [video, audio]) > .04:
        raise ValueError("音视频不同步")
    return frames


def _review(path, frames):
    if _video_frames(path) != frames:
        raise ValueError("视频帧数不完整")
    _ffmpeg(*_input(path), "-map", "0:v:0", "-f", "null", "-")
    stats = _measure(path)
    loudness = _finite(stats["input_i"])
    peak = _finite(stats["input_tp"])
    issues = []
    if loudness is None:
        issues.append("未检测到有效声音")
    elif abs(loudness + 16) > 1:
        issues.append("响度超出 -16 ± 1 LUFS")
    if peak is not None and peak > -2:
        issues.append("真峰值超过 -2 dBTP")
    return dict(duration=frames / 30, lufs=loudness, peak=peak, issues=issues)


def _audio_chain(stats):
    if not stats:
        return _stereo
    loudness = _finite(stats["input_i"])
    if loudness is None or loudness < -55:
        return _stereo
    return (f"{_stereo},{_loudness}:measured_I={loudness}:measured_TP={stats['input_tp']}"
            f":measured_LRA={stats['input_lra']}:measured_thresh={stats['input_thresh']}"
            f":offset={stats['target_offset']}:linear=true,aresample=48000")


def normalize(source: Path, target: Path):
    if target.exists() or target.is_symlink():
        raise FileExistsError(target)
    video, audio = _streams(source)
    frames = max(1, round(float(video["duration"]) * 30))
    stats = _measure(source) if audio else None
    silence = [] if audio else ["-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo"]
    _ffmpeg(*_input(source), *silence, "-map", f"0:{video['index']}",
            "-map", "0:a:0" if audio else "1:a:0", "-map_metadata", "-1",
            "-vf", "setpts=PTS-STARTPTS,fps=30,scale=1080:1920:force_original_aspect_ratio=decrease:"
            "force_divisible_by=2,pad=1080:1920:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p,"
            f"tpad=stop_mode=clone:stop_duration=1,trim=end_frame={frames}",
            "-af", f"{_audio_chain(stats)},apad,atrim=end_sample={frames * 1600},asetpts=N/SR/TB",
            "-c:v", "libx264", "-threads:v", "4", "-preset", "veryfast", "-crf", "20",
            "-maxrate", "8M", "-bufsize", "8M", "-video_track_timescale", "90000",
            "-c:a", "aac", "-ar", "48000", "-b:a", "192k", "-movflags", "+faststart", target)
    report = _review(target, frames)
    report["inputLufs"] = _finite(stats["input_i"]) if stats else None
    if not audio:
        report["issues"].append("原片无音轨，已补静音")
    elif report["inputLufs"] is not None and report["inputLufs"] < -55:
        report["issues"].append("原片接近静音，未放大")
    pixels = _ffmpeg("-ss", str((frames // 2) / 30), *_input(target), "-frames:v", "1",
                     "-vf", "scale=8:8:flags=area", "-pix_fmt", "rgb24", "-f", "rawvideo", "-").stdout
    if len(pixels) != 192:
        raise ValueError("提取画面指纹失败")
    report["fingerprint"] = hashlib.sha256(bytes(p // 16 for p in pixels)).hexdigest()
    return report


def stitch(clips: list[Path], target: Path):
    if target.exists() or target.is_symlink():
        raise FileExistsError(target)
    if not clips:
        raise ValueError("没有片段")
    frames = [_video_frames(p) for p in clips]
    inputs = []
    trims = []
    for i, (path, count) in enumerate(zip(clips, frames)):
        inputs.extend(_input(path))
        trims.append(f"[{i+1}:a]apad,atrim=end_sample={count*1600},asetpts=N/SR/TB[a{i}]")
    join = "".join(f"[a{i}]" for i in range(len(clips))) + f"concat=n={len(clips)}:v=0:a=1[a]"
    paths = [str(p.resolve(strict=True)) for p in clips]
    if any("\n" in p or "\r" in p for p in paths):
        raise ValueError("片段路径不能换行")
    manifest = "".join("file '" + p.replace("'", "'\\''") + f"'\nduration {n / 30:.9f}\n"
                       for p, n in zip(paths, frames))
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8") as listing:
        listing.write(manifest)
        listing.flush()
        _ffmpeg("-protocol_whitelist", "file", "-f", "concat", "-safe", "0", "-i", listing.name,
                *inputs, "-filter_complex", ";".join([*trims, join]),
                "-map", "0:v:0", "-map", "[a]", "-c:v", "copy",
                "-bsf:v", "setts=pts=PTS-STARTPTS:dts=DTS-STARTPTS", "-c:a", "aac", "-b:a", "192k",
                "-movflags", "+faststart", target)
    return _review(target, sum(frames))
