"""`ps` 上のプロセス名の設定(他の Python プロセスと見分けるためだけのもの。停止は PID で行う)。"""

import logging
import os

ENV_NAME = "BACKEND_PROCESS_NAME"
DEFAULT_PROCESS_NAME = "focara-backend"

logger = logging.getLogger(__name__)


def resolve_process_name(env_name: str = ENV_NAME, default: str = DEFAULT_PROCESS_NAME) -> str:
    """未設定なら既定名、空文字なら空(上書きしない)を返す。"""
    return os.environ.get(env_name, default)


def apply_process_name(env_name: str = ENV_NAME, default: str = DEFAULT_PROCESS_NAME) -> None:
    """プロセス名を設定する。できなくても起動は続ける。"""
    name = resolve_process_name(env_name, default)
    if not name:
        return
    try:
        import setproctitle

        setproctitle.setproctitle(name)
    except ImportError:
        logger.warning(
            "setproctitle が無いためプロセス名を変更しません(backend で uv sync を実行してください)"
        )
    except Exception:  # noqa: BLE001  表示上の機能の失敗で起動を止めない
        logger.warning("プロセス名を変更できませんでした", exc_info=True)
