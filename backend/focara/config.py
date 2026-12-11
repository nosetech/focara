import os
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import yaml

DEFAULT_CONFIG_PATH = "../config/config.yaml"
BACKEND_HOST = "127.0.0.1"  # backend は常に 127.0.0.1 に bind する


class ConfigError(ValueError):
    """設定ファイルの内容が不正なときに送出する。"""


@dataclass(frozen=True)
class BackendConfig:
    port: int = 8800


@dataclass(frozen=True)
class FrontendConfig:
    port: int = 3800


@dataclass(frozen=True)
class DbConfig:
    path: str = "data/focara.db"


@dataclass(frozen=True)
class LogConfig:
    dir: str = "logs"


@dataclass(frozen=True)
class UiConfig:
    # この時刻(時)以降、未完了が残っていると「1日の予定を終えた」画面に切り替わる。
    day_end_hour: int = 22


@dataclass(frozen=True)
class HabitConfig:
    # 習慣の子タスクを、今日から何日先まで先行生成するか。
    generate_ahead_days: int = 14


@dataclass(frozen=True)
class AiConfig:
    # claude -p を実行する作業ディレクトリ(cwd)。スキル・プロンプトを置く。
    # backend/ 基準の相対パス可。
    workdir: str = "data/ai"
    # Claude Code CLI のコマンド(PATH 上の名前か絶対パス)。
    claude_command: str = "claude"
    # 1回の実行の上限秒数。超えたら子プロセスを停止してタイムアウトにする。
    timeout_seconds: int = 600
    # logs/ai/ の実行ログを保持する日数。
    log_retention_days: int = 30
    # AI ジョブの同時実行数。超えた分は pending のまま待つ(利用枠を意図せず消費しないため)。
    max_concurrency: int = 1


@dataclass(frozen=True)
class McpHttpConfig:
    # Streamable HTTP(python -m focara.mcp --transport http)の待ち受けポートとパス。
    # bind 先(LAN_IP / TAILSCALE_IP)と認証トークン(MCP_AUTH_TOKEN)は環境変数で指定する。
    port: int = 8900
    path: str = "/mcp"


@dataclass(frozen=True)
class McpConfig:
    # MCP サーバー(python -m focara.mcp)が呼ぶ focara API の接続先。
    # None(未指定)なら http://127.0.0.1:<backend.port> を使う(Config.mcp_backend_url)。
    backend_url: str | None = None
    http: McpHttpConfig = field(default_factory=McpHttpConfig)


@dataclass(frozen=True)
class Config:
    instance: str = "default"
    backend: BackendConfig = field(default_factory=BackendConfig)
    frontend: FrontendConfig = field(default_factory=FrontendConfig)
    db: DbConfig = field(default_factory=DbConfig)
    log: LogConfig = field(default_factory=LogConfig)
    ui: UiConfig = field(default_factory=UiConfig)
    habit: HabitConfig = field(default_factory=HabitConfig)
    ai: AiConfig = field(default_factory=AiConfig)
    mcp: McpConfig = field(default_factory=McpConfig)

    @property
    def mcp_backend_url(self) -> str:
        """MCP サーバーが呼ぶ API の接続先(末尾の / なし)。"""
        return self.mcp.backend_url or f"http://{BACKEND_HOST}:{self.backend.port}"


_FRONTEND_HOST_REMOVED = (
    "frontend.host は廃止しました。frontend の公開先は環境変数 LAN_IP か TAILSCALE_IP "
    "(どちらか一方)で指定してください。frontend.host を config.yaml から削除してください"
)


def _section(
    raw: dict[str, Any],
    key: str,
    allowed: set[str],
    removed: dict[str, str] | None = None,
    prefix: str = "",
) -> dict[str, Any]:
    value = raw.get(key)
    if value is None:
        return {}
    key = prefix + key
    if not isinstance(value, dict):
        raise ConfigError(f"{key} はマッピングで指定してください")
    for name, message in (removed or {}).items():
        if name in value:
            raise ConfigError(message)
    unknown = set(value) - allowed
    if unknown:
        raise ConfigError(f"{key} に未知の項目があります: {', '.join(sorted(map(str, unknown)))}")
    return value


def _port(value: Any, name: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or not 1 <= value <= 65535:
        raise ConfigError(f"{name} は 1〜65535 の整数で指定してください: {value!r}")
    return value


def _hour(value: Any, name: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or not 0 <= value <= 23:
        raise ConfigError(f"{name} は 0〜23 の整数で指定してください: {value!r}")
    return value


def _ahead_days(value: Any, name: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or not 1 <= value <= 365:
        raise ConfigError(f"{name} は 1〜365 の整数で指定してください: {value!r}")
    return value


def _int_range(value: Any, name: str, low: int, high: int) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or not low <= value <= high:
        raise ConfigError(f"{name} は {low}〜{high} の整数で指定してください: {value!r}")
    return value


def _string(value: Any, name: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ConfigError(f"{name} は空でない文字列で指定してください: {value!r}")
    return value


def _url_path(value: Any, name: str) -> str:
    if (
        not isinstance(value, str)
        or not value.startswith("/")
        or value == "/"
        or any(c.isspace() or c in "?#" for c in value)
    ):
        raise ConfigError(f"{name} は / で始まるパス(例: /mcp)で指定してください: {value!r}")
    return value.rstrip("/")


def _http_url(value: Any, name: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ConfigError(f"{name} は http(s):// で始まる URL で指定してください: {value!r}")
    text = value.strip()
    try:
        parts = urlsplit(text)
        port = parts.port  # ポート番号が数値でない・範囲外なら ValueError
    except ValueError as e:
        raise ConfigError(f"{name} の URL が不正です: {value!r}") from e
    if parts.scheme not in ("http", "https") or not parts.hostname:
        raise ConfigError(f"{name} は http(s):// で始まる URL で指定してください: {value!r}")
    if port == 0 or any(c.isspace() for c in text):
        raise ConfigError(f"{name} の URL が不正です: {value!r}")
    if "?" in text or "#" in text or "@" in parts.netloc:
        raise ConfigError(f"{name} にクエリ・フラグメント・認証情報は指定できません: {value!r}")
    return text.rstrip("/")


def parse_config(raw: Any) -> Config:
    """YAML をパースした値を検証して Config にする。不正値は ConfigError。"""
    if raw is None:
        raw = {}
    if not isinstance(raw, dict):
        raise ConfigError("設定ファイルのトップレベルはマッピングで指定してください")
    unknown = set(raw) - {
        "instance",
        "backend",
        "frontend",
        "db",
        "log",
        "ui",
        "habit",
        "ai",
        "mcp",
    }
    if unknown:
        raise ConfigError(f"未知の項目があります: {', '.join(sorted(map(str, unknown)))}")

    d = Config()
    backend = _section(raw, "backend", {"port"})
    frontend = _section(raw, "frontend", {"port"}, removed={"host": _FRONTEND_HOST_REMOVED})
    db = _section(raw, "db", {"path"})
    log = _section(raw, "log", {"dir"})
    ui = _section(raw, "ui", {"day_end_hour"})
    habit = _section(raw, "habit", {"generate_ahead_days"})
    ai = _section(
        raw,
        "ai",
        {"workdir", "claude_command", "timeout_seconds", "log_retention_days", "max_concurrency"},
    )

    mcp = _section(raw, "mcp", {"backend_url", "http"})
    mcp_backend_url = mcp.get("backend_url")
    mcp_http = _section(mcp, "http", {"port", "path"}, prefix="mcp.")

    cfg = Config(
        instance=_string(raw.get("instance", d.instance), "instance"),
        backend=BackendConfig(port=_port(backend.get("port", d.backend.port), "backend.port")),
        frontend=FrontendConfig(
            port=_port(frontend.get("port", d.frontend.port), "frontend.port"),
        ),
        db=DbConfig(path=_string(db.get("path", d.db.path), "db.path")),
        log=LogConfig(dir=_string(log.get("dir", d.log.dir), "log.dir")),
        ui=UiConfig(
            day_end_hour=_hour(ui.get("day_end_hour", d.ui.day_end_hour), "ui.day_end_hour")
        ),
        habit=HabitConfig(
            generate_ahead_days=_ahead_days(
                habit.get("generate_ahead_days", d.habit.generate_ahead_days),
                "habit.generate_ahead_days",
            )
        ),
        ai=AiConfig(
            workdir=_string(ai.get("workdir", d.ai.workdir), "ai.workdir"),
            claude_command=_string(
                ai.get("claude_command", d.ai.claude_command), "ai.claude_command"
            ),
            timeout_seconds=_int_range(
                ai.get("timeout_seconds", d.ai.timeout_seconds), "ai.timeout_seconds", 1, 86400
            ),
            log_retention_days=_int_range(
                ai.get("log_retention_days", d.ai.log_retention_days),
                "ai.log_retention_days",
                1,
                3650,
            ),
            max_concurrency=_int_range(
                ai.get("max_concurrency", d.ai.max_concurrency), "ai.max_concurrency", 1, 16
            ),
        ),
        mcp=McpConfig(
            backend_url=None
            if mcp_backend_url is None
            else _http_url(mcp_backend_url, "mcp.backend_url"),
            http=McpHttpConfig(
                port=_port(mcp_http.get("port", d.mcp.http.port), "mcp.http.port"),
                path=_url_path(mcp_http.get("path", d.mcp.http.path), "mcp.http.path"),
            ),
        ),
    )
    if cfg.backend.port == cfg.frontend.port:
        raise ConfigError("backend.port と frontend.port は異なる値にしてください")
    if cfg.mcp.http.port in (cfg.backend.port, cfg.frontend.port):
        raise ConfigError("mcp.http.port は backend.port・frontend.port と異なる値にしてください")
    return cfg


def load_config(path: str | os.PathLike[str] | None = None) -> Config:
    """設定ファイル(引数 > FOCARA_CONFIG > ../config/config.yaml)を読む。

    ファイルが無い場合は既定値を返す。FOCARA_CONFIG で明示したファイルが無い場合はエラー。
    """
    explicit = path or os.environ.get("FOCARA_CONFIG")
    p = Path(explicit or DEFAULT_CONFIG_PATH)
    if not p.is_file():
        if explicit:
            raise ConfigError(f"設定ファイルが見つかりません: {p}")
        return Config()
    try:
        raw = yaml.safe_load(p.read_text(encoding="utf-8"))
    except yaml.YAMLError as e:
        raise ConfigError(f"設定ファイルを解釈できません: {p}: {e}") from e
    return parse_config(raw)
