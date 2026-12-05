from pathlib import Path

import pytest

from focara.config import Config, ConfigError, load_config, parse_config

EXAMPLE = Path(__file__).resolve().parents[2] / "config" / "config.yaml.example"


def test_defaults() -> None:
    cfg = parse_config(None)
    assert cfg == Config()
    assert cfg.backend.port == 8800
    assert cfg.frontend.port == 3800


def test_example_is_valid() -> None:
    assert load_config(EXAMPLE) == Config()


def test_values_applied(tmp_path: Path) -> None:
    f = tmp_path / "c.yaml"
    f.write_text("backend:\n  port: 8810\nfrontend:\n  port: 3810\n")
    cfg = load_config(f)
    assert (cfg.backend.port, cfg.frontend.port) == (8810, 3810)


def test_frontend_host_removed(tmp_path: Path) -> None:
    f = tmp_path / "c.yaml"
    f.write_text("frontend:\n  host: 0.0.0.0\n")
    with pytest.raises(ConfigError, match="LAN_IP"):
        load_config(f)


def test_env_override(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    f = tmp_path / "c.yaml"
    f.write_text("backend:\n  port: 9000\n")
    monkeypatch.setenv("FOCARA_CONFIG", str(f))
    assert load_config().backend.port == 9000


def test_missing_explicit_file(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setenv("FOCARA_CONFIG", str(tmp_path / "none.yaml"))
    with pytest.raises(ConfigError):
        load_config()


def test_missing_default_file_uses_defaults(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.delenv("FOCARA_CONFIG", raising=False)
    monkeypatch.chdir(tmp_path)
    assert load_config() == Config()


@pytest.mark.parametrize(
    "raw",
    [
        {"backend": {"port": "8800"}},
        {"backend": {"port": 0}},
        {"backend": {"port": 70000}},
        {"backend": {"port": True}},
        {"backend": {"port": 3800}},  # frontend 既定と重複
        {"db": {"path": 1}},
        {"db": "x"},
        {"unknown": 1},
        {"backend": {"nope": 1}},
        ["list"],
    ],
)
def test_invalid(raw: object) -> None:
    with pytest.raises(ConfigError):
        parse_config(raw)


def test_invalid_yaml(tmp_path: Path) -> None:
    f = tmp_path / "c.yaml"
    f.write_text("a: [")
    with pytest.raises(ConfigError):
        load_config(f)


def test_ui_default() -> None:
    assert parse_config(None).ui.day_end_hour == 22


def test_ui_applied() -> None:
    assert parse_config({"ui": {"day_end_hour": 0}}).ui.day_end_hour == 0
    assert parse_config({"ui": {"day_end_hour": 23}}).ui.day_end_hour == 23


@pytest.mark.parametrize("value", [-1, 24, "22", 22.5, True, None])
def test_ui_day_end_hour_invalid(value: object) -> None:
    with pytest.raises(ConfigError):
        parse_config({"ui": {"day_end_hour": value}})


def test_ui_unknown_key() -> None:
    with pytest.raises(ConfigError):
        parse_config({"ui": {"foo": 1}})


def test_habit_default() -> None:
    assert parse_config(None).habit.generate_ahead_days == 14


def test_habit_applied() -> None:
    assert parse_config({"habit": {"generate_ahead_days": 30}}).habit.generate_ahead_days == 30


@pytest.mark.parametrize("value", [0, 366, -1, 1.5, "7", True, None])
def test_habit_generate_ahead_days_invalid(value: object) -> None:
    with pytest.raises(ConfigError):
        parse_config({"habit": {"generate_ahead_days": value}})


def test_habit_unknown_key() -> None:
    with pytest.raises(ConfigError):
        parse_config({"habit": {"foo": 1}})


def test_ai_defaults() -> None:
    ai = parse_config(None).ai
    assert (ai.workdir, ai.claude_command, ai.timeout_seconds, ai.log_retention_days) == (
        "data/ai",
        "claude",
        600,
        30,
    )
    assert ai.max_concurrency == 1


def test_ai_applied() -> None:
    ai = parse_config(
        {
            "ai": {
                "workdir": "/srv/focara-ai",
                "claude_command": "/usr/local/bin/claude",
                "timeout_seconds": 1,
                "log_retention_days": 3650,
                "max_concurrency": 16,
            }
        }
    ).ai
    assert ai.workdir == "/srv/focara-ai"
    assert ai.claude_command == "/usr/local/bin/claude"
    assert (ai.timeout_seconds, ai.log_retention_days) == (1, 3650)
    assert ai.max_concurrency == 16


def test_dist_example_is_valid() -> None:
    dist = Path(__file__).resolve().parents[2] / "dist" / "config" / "config.yaml.example"
    assert load_config(dist) == Config()


@pytest.mark.parametrize(
    "ai",
    [
        {"workdir": ""},
        {"workdir": 1},
        {"claude_command": "  "},
        {"timeout_seconds": 0},
        {"timeout_seconds": 86401},
        {"timeout_seconds": "600"},
        {"timeout_seconds": True},
        {"log_retention_days": 0},
        {"log_retention_days": 3651},
        {"log_retention_days": 1.5},
        {"max_concurrency": 0},
        {"max_concurrency": 17},
        {"max_concurrency": True},
        {"unknown": 1},
    ],
)
def test_ai_invalid(ai: dict) -> None:
    with pytest.raises(ConfigError, match="ai"):
        parse_config({"ai": ai})


def test_mcp_backend_url_defaults_to_backend_port() -> None:
    assert parse_config(None).mcp.backend_url is None
    assert parse_config(None).mcp_backend_url == "http://127.0.0.1:8800"
    cfg = parse_config({"backend": {"port": 8810}})
    assert cfg.mcp_backend_url == "http://127.0.0.1:8810"


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        ("http://127.0.0.1:8810", "http://127.0.0.1:8810"),
        ("http://localhost:8800/", "http://localhost:8800"),
        ("https://focara.example.com/base/", "https://focara.example.com/base"),
        (" http://127.0.0.1:8800 ", "http://127.0.0.1:8800"),
    ],
)
def test_mcp_backend_url_applied(value: str, expected: str) -> None:
    cfg = parse_config({"mcp": {"backend_url": value}})
    assert cfg.mcp.backend_url == expected
    assert cfg.mcp_backend_url == expected


@pytest.mark.parametrize(
    "mcp",
    [
        {"backend_url": ""},
        {"backend_url": 8800},
        {"backend_url": "127.0.0.1:8800"},
        {"backend_url": "ftp://127.0.0.1"},
        {"backend_url": "http://"},
        {"backend_url": "http://127.0.0.1:99999"},
        {"backend_url": "http://127.0.0.1:0"},
        {"backend_url": "http://exa mple:80"},
        {"backend_url": "http://127.0.0.1:8800?"},
        {"backend_url": "http://127.0.0.1:8800#"},
        {"backend_url": "http://@127.0.0.1:8800"},
        {"backend_url": "http://127.0.0.1:8800?x=1"},
        {"backend_url": "http://user:pass@127.0.0.1:8800"},
        {"unknown": 1},
    ],
)
def test_mcp_invalid(mcp: dict) -> None:
    with pytest.raises(ConfigError, match="mcp"):
        parse_config({"mcp": mcp})


def test_mcp_section_must_be_mapping() -> None:
    with pytest.raises(ConfigError, match="mcp"):
        parse_config({"mcp": "http://127.0.0.1:8800"})
