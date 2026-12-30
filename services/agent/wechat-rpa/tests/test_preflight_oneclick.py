"""
test_preflight_oneclick.py — 微信 UIA 预检回归测试。

验证 3 个场景：
  1. check_uia_narrator: dry-run → warn（不触碰系统标志）
  2. check_uia_narrator: 设 SPI 屏幕阅读器标志后无主窗口 → warn（兼容"微信未登录"场景）
  3. check_uia_narrator: 设 SPI 标志成功 + 有主窗口 → ok（且调用 SystemParametersInfoW）

跨平台纪律：所有 Windows-only 路径用 monkeypatch/mock 模拟。
UIA 激活已从"启动讲述人 Narrator.exe"改为 ctypes 设 SPI_SETSCREENREADER 系统标志。
"""
from __future__ import annotations

import os
import sys
from unittest.mock import MagicMock

HERE = os.path.dirname(os.path.abspath(__file__))
WECHAT_RPA_DIR = os.path.abspath(os.path.join(HERE, ".."))
if WECHAT_RPA_DIR not in sys.path:
    sys.path.insert(0, WECHAT_RPA_DIR)

import preflight  # noqa: E402
from preflight import check_uia_narrator  # noqa: E402


# ──────────────────────────────────────────────────────────────────────────────
# 测试 1：dry-run → warn（只检测不激活，不触碰系统标志）
# ──────────────────────────────────────────────────────────────────────────────

def test_uia_dry_run_warn():
    result = check_uia_narrator(dry_run=True)
    assert result["status"] == "warn"


# ──────────────────────────────────────────────────────────────────────────────
# 测试 2：设 SPI 标志成功但无主窗口 → warn（微信未登录兼容场景）
# ──────────────────────────────────────────────────────────────────────────────

def test_uia_spi_no_window_warn(monkeypatch):
    monkeypatch.setattr(preflight, "_is_windows", lambda: True)
    fake_windll = MagicMock()
    monkeypatch.setattr(preflight.ctypes, "windll", fake_windll, raising=False)
    monkeypatch.setattr("find_weixin.get_main_window", lambda: None, raising=False)
    result = check_uia_narrator(dry_run=False)
    assert result["status"] == "warn"
    assert "讲述人" not in result["detail"]


# ──────────────────────────────────────────────────────────────────────────────
# 测试 3：设 SPI 标志成功 + 有主窗口 → ok（且真调用 SystemParametersInfoW）
# ──────────────────────────────────────────────────────────────────────────────

def test_uia_spi_ok(monkeypatch):
    monkeypatch.setattr(preflight, "_is_windows", lambda: True)
    fake_windll = MagicMock()
    monkeypatch.setattr(preflight.ctypes, "windll", fake_windll, raising=False)
    monkeypatch.setattr("find_weixin.get_main_window", lambda: object(), raising=False)
    result = check_uia_narrator(dry_run=False)
    assert result["status"] == "ok"
    fake_windll.user32.SystemParametersInfoW.assert_called_once()
