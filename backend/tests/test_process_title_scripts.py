"""scripts/lib.sh のプロセス名まわりの関数のテスト。"""

import os
import subprocess
from pathlib import Path

LIB = Path(__file__).resolve().parents[2] / "scripts" / "lib.sh"


def _call(lib: Path, func: str, env: dict[str, str]) -> str:
    base = {k: v for k, v in os.environ.items() if not k.endswith(("_PROCESS_NAME", "_OPTIONS"))}
    out = subprocess.run(
        ["bash", "-c", f'set -euo pipefail; source "$1"; {func}', "_", str(lib)],
        capture_output=True,
        text=True,
        check=True,
        env={**base, **env},
    )
    return out.stdout.rstrip("\n")


def test_process_name_default_override_empty() -> None:
    for func, key in (
        ("backend_process_name", "BACKEND_PROCESS_NAME"),
        ("frontend_process_name", "FRONTEND_PROCESS_NAME"),
    ):
        assert _call(LIB, func, {}) == "focara-" + func.split("_")[0]
        assert _call(LIB, func, {key: "my name"}) == "my name"
        assert _call(LIB, func, {key: ""}) == ""


def test_node_options_quotes_path_and_keeps_existing(tmp_path: Path) -> None:
    root = tmp_path / 'sp ace"q'
    (root / "scripts").mkdir(parents=True)
    lib = root / "scripts" / "lib.sh"
    lib.write_text(LIB.read_text())
    script = f"{root.resolve()}/frontend/scripts/set_process_title.cjs".replace('"', '\\"')
    assert _call(lib, "frontend_node_options", {}) == f'--require "{script}"'
    assert _call(lib, "frontend_node_options", {"NODE_OPTIONS": "--no-warnings"}) == (
        f'--require "{script}" --no-warnings'
    )
