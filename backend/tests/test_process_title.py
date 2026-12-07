import logging
import sys
from types import SimpleNamespace

import pytest

from focara.process_title import apply_process_name, resolve_process_name


@pytest.fixture
def titles(monkeypatch):
    """setproctitle を差し替え、テストプロセス自体の名前は変えない。"""
    calls: list[str] = []
    monkeypatch.setitem(sys.modules, "setproctitle", SimpleNamespace(setproctitle=calls.append))
    monkeypatch.delenv("BACKEND_PROCESS_NAME", raising=False)
    return calls


def test_default_name(titles):
    assert resolve_process_name() == "focara-backend"
    apply_process_name()
    assert titles == ["focara-backend"]


def test_name_from_env(titles, monkeypatch):
    monkeypatch.setenv("BACKEND_PROCESS_NAME", "my-backend")
    apply_process_name()
    assert titles == ["my-backend"]


def test_empty_keeps_original(titles, monkeypatch):
    monkeypatch.setenv("BACKEND_PROCESS_NAME", "")
    assert resolve_process_name() == ""
    apply_process_name()
    assert titles == []


def test_not_installed_continues(titles, monkeypatch, caplog):
    monkeypatch.setitem(sys.modules, "setproctitle", None)  # import が ImportError になる
    with caplog.at_level(logging.WARNING):
        apply_process_name()
    assert "uv sync" in caplog.text


def test_failure_continues(titles, monkeypatch, caplog):
    def fail(_: str) -> None:
        raise OSError("boom")

    monkeypatch.setitem(sys.modules, "setproctitle", SimpleNamespace(setproctitle=fail))
    with caplog.at_level(logging.WARNING):
        apply_process_name()
    assert "プロセス名を変更できませんでした" in caplog.text
