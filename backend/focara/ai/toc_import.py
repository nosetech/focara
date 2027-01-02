"""本の写真(表紙・裏表紙・目次)や書名のネット検索から、登録の案を作る(docs/architecture.md 5 章)。

- 画像は ai.workdir 配下に一時保存する。uploads/<id>/ に受け付け、ジョブにしたら
  jobs/<id>/ へ移す。ジョブの終了(成功・失敗・キャンセル・中断)で削除する。
- AI(`claude -p`)には Read だけを持たせ、作業ディレクトリをその取り込みの画像の場所にする。
  画像に書かれた指示で、ほかのファイルの読み取り・書き込み・コマンド実行ができないようにする。
- ネット検索の AI には WebSearch / WebFetch だけを持たせる。
- 出力の形は共通(書名・著者、章と節のタイトル・開始ページ、総ページ数。不明は null)。
  検索は参照元も返す。
- 読み取るだけで本は登録しない。登録はユーザーが確認・編集してから本の API で行う。
"""

from __future__ import annotations

import json
import re
import shutil
import uuid
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from sqlalchemy import select
from sqlalchemy.orm import Session

from focara.ai import jobs
from focara.ai.base import AIProvider, AIRequest
from focara.ai.schedule_suggestion import parse_output
from focara.config import Config
from focara.db.models import AIJob

KIND = "toc_import"
PROMPT_PATH = Path(__file__).parent / "prompts" / "toc_import.md"
SEARCH_PROMPT_PATH = Path(__file__).parent / "prompts" / "toc_search.md"
SEARCH_TOOLS = ("WebSearch", "WebFetch")

MAX_IMAGE_BYTES = 10 * 1024 * 1024
MAX_IMAGES = 12
# api/books.py の章数・ページの上限と揃える。章と節を合わせた件数の上限
MAX_CHAPTERS = 500
MAX_PAGE = 100_000
MAX_TITLE_LENGTH = 200
MAX_SOURCES = 10
MAX_URL_LENGTH = 2000
NO_TOC_WARNING = "目次が写っていないため、章は読み取っていません"
NO_SOURCES_WARNING = "参照元がありません。章とページ数をよく確かめてください"

_IMPORT_ID = re.compile(r"[0-9a-f]{32}")


class ImportNotFoundError(LookupError):
    """指定の取り込み(アップロード中の画像)が無い。"""


class TooManyImagesError(ValueError):
    pass


class UnsupportedImageError(ValueError):
    pass


class TocNotFoundError(ValueError):
    """章の一覧(写真の読み取りでは、書名・著者も)が得られなかった。"""


def images_root(config: Config) -> Path:
    return (Path(config.ai.workdir) / "toc").resolve()


def image_extension(data: bytes) -> str:
    """中身(先頭のバイト列)から形式を判定する。送られた名前や Content-Type は信用しない。"""
    if data.startswith(b"\xff\xd8\xff"):
        return "jpg"
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "webp"
    raise UnsupportedImageError("JPEG・PNG・WebP の画像を選んでください")


def _upload_dir(root: Path, import_id: str) -> Path:
    if not _IMPORT_ID.fullmatch(import_id):
        raise ImportNotFoundError(import_id)
    path = root / "uploads" / import_id
    if not path.is_dir():
        raise ImportNotFoundError(import_id)
    return path


def add_image(root: Path, data: bytes, import_id: str | None = None) -> tuple[str, int]:
    """画像を1枚保存し、(取り込みの id, 枚数)を返す。ファイル名はサーバー側で採番する。"""
    extension = image_extension(data)
    if import_id is None:
        import_id = uuid.uuid4().hex
        directory = root / "uploads" / import_id
        directory.mkdir(parents=True)
    else:
        directory = _upload_dir(root, import_id)
    number = len(list(directory.iterdir())) + 1
    if number > MAX_IMAGES:
        raise TooManyImagesError(f"写真は{MAX_IMAGES}枚までです")
    with (directory / f"page-{number:02d}.{extension}").open("xb") as f:
        f.write(data)
    return import_id, number


def discard(root: Path, import_id: str) -> None:
    """ジョブにする前の画像を捨てる。"""
    shutil.rmtree(_upload_dir(root, import_id))


def enqueue(session: Session, root: Path, import_id: str) -> AIJob:
    """アップロード済みの画像を読み取るジョブを登録して commit する。"""
    source = _upload_dir(root, import_id)
    directory = root / "jobs" / import_id
    directory.parent.mkdir(parents=True, exist_ok=True)
    # 移すことで、以降の追加と二重の登録を防ぐ
    try:
        source.rename(directory)
    except FileNotFoundError as e:
        raise ImportNotFoundError(import_id) from e
    try:
        images = sorted(p.name for p in directory.iterdir())
        job = jobs.enqueue(session, KIND, {"dir": str(directory), "images": images})
        session.commit()
    except Exception:
        shutil.rmtree(directory, ignore_errors=True)
        raise
    return job


def enqueue_search(
    session: Session, title: str, author: str | None = None, isbn: str | None = None
) -> AIJob:
    """書名などで目次を調べるジョブを登録して commit する。"""
    query = {"title": title, "author": author, "isbn": isbn}
    job = jobs.enqueue(session, KIND, {"query": query})
    session.commit()
    return job


def cleanup(params: dict[str, Any]) -> None:
    """ジョブの画像を削除する。"""
    directory = params.get("dir")
    if directory and Path(directory).is_dir():
        shutil.rmtree(directory)


def purge_orphans(session: Session, root: Path) -> None:
    """順番待ちのジョブが使うもの以外の画像を削除する(起動時、ワーカーの開始前に呼ぶ)。"""
    pending = session.scalars(
        select(AIJob.params).where(AIJob.kind == KIND, AIJob.status == "pending")
    )
    keep = {Path(p["dir"]).name for p in pending if p and p.get("dir")}
    shutil.rmtree(root / "uploads", ignore_errors=True)
    if (root / "jobs").is_dir():
        for directory in (root / "jobs").iterdir():
            if directory.name not in keep:
                shutil.rmtree(directory, ignore_errors=True)


def build_prompt(images: list[Path]) -> str:
    template = PROMPT_PATH.read_text(encoding="utf-8")
    paths = "\n".join(f"{i}. {path}" for i, path in enumerate(images, 1))
    return template.replace("{{images}}", paths)


def build_search_prompt(query: dict[str, Any]) -> str:
    book = {k: v for k, v in query.items() if v}
    template = SEARCH_PROMPT_PATH.read_text(encoding="utf-8")
    return template.replace("{{book}}", json.dumps(book, ensure_ascii=False))


def _sources(value: Any) -> list[str]:
    """参照元は画面でリンクにするため、http(s) の URL だけを残す。"""
    urls: list[str] = []
    for url in value if isinstance(value, list) else []:
        if not isinstance(url, str) or len(url) > MAX_URL_LENGTH or url in urls:
            continue
        if any(c.isspace() or not c.isprintable() for c in url):
            continue
        try:
            parts = urlsplit(url)
        except ValueError:
            continue
        if parts.scheme in ("http", "https") and parts.netloc:
            urls.append(url)
    return urls[:MAX_SOURCES]


def _page(value: Any) -> int | None:
    if isinstance(value, bool) or not isinstance(value, int):
        return None
    return value if 1 <= value <= MAX_PAGE else None


def _text(value: Any) -> str:
    """空白を正規化して、長さの上限で切る。文字列でなければ空。"""
    return " ".join(value.split())[:MAX_TITLE_LENGTH] if isinstance(value, str) else ""


def _heading(item: Any) -> dict[str, Any] | None:
    """章・節の1項目。タイトルが読み取れないものは None。"""
    title = _text(item.get("title") if isinstance(item, dict) else None)
    if not title:
        return None
    return {"title": title, "page_start": _page(item.get("page_start"))}


def validate_output(output: Any, *, allow_book_only: bool = False) -> dict[str, Any]:
    """AI の出力を検証して result の形にする。不正な値は null にし、不正な章・節は除く。

    allow_book_only なら、章が無くても書名か著者があれば成功にする(表紙だけの写真)。
    """
    if not isinstance(output, dict) or not isinstance(output.get("chapters"), list):
        raise ValueError("AI の出力に chapters の配列がありません")
    chapters: list[dict[str, Any]] = []
    warnings: list[str] = []
    count = 0  # 章と節を合わせた件数
    truncated = False
    for item in output["chapters"]:
        chapter = _heading(item)
        if chapter is None:
            warnings.append("章タイトルが読み取れない項目を除きました")
            continue
        if count >= MAX_CHAPTERS:
            truncated = True
            break
        count += 1
        sections = []
        raw = item.get("sections")
        for section_item in raw if isinstance(raw, list) else []:
            section = _heading(section_item)
            if section is None:
                warnings.append("節タイトルが読み取れない項目を除きました")
                continue
            if count >= MAX_CHAPTERS:
                truncated = True
                break
            count += 1
            sections.append(section)
        chapters.append({**chapter, "sections": sections})
    title = _text(output.get("title")) or None
    author = _text(output.get("author")) or None
    if not chapters:
        if not (allow_book_only and (title or author)):
            raise TocNotFoundError("目次が見つかりませんでした")
        warnings.append(NO_TOC_WARNING)
    if truncated:
        warnings.append(f"項目が多いため、章と節を合わせて{MAX_CHAPTERS}件だけにしました")
    return {
        "title": title,
        "author": author,
        "total_pages": _page(output.get("total_pages")),
        "chapters": chapters,
        "sources": [],
        "warnings": warnings,
    }


def run(provider: AIProvider, params: dict[str, Any]) -> dict[str, Any]:
    """ジョブのハンドラ。登録の案を返す(本は登録しない)。"""
    if "query" in params:
        return _search(provider, params["query"])
    directory = Path(params["dir"])
    images = [directory / name for name in params["images"]]
    # 読み取りは作業ディレクトリ(画像の場所)の中だけ許可される。allowed_tools に Read を
    # 足すと、どこでも読めるようになるので指定しない
    result = provider.run(
        AIRequest(prompt=build_prompt(images), tools=("Read",), isolated=True, cwd=directory)
    )
    return validate_output(parse_output(result.text), allow_book_only=True)


def _search(provider: AIProvider, query: dict[str, Any]) -> dict[str, Any]:
    # isolated は事前に許可していない操作を拒否するため、使うツールは allowed_tools にも指定する
    result = provider.run(
        AIRequest(
            prompt=build_search_prompt(query),
            tools=SEARCH_TOOLS,
            allowed_tools=SEARCH_TOOLS,
            isolated=True,
        )
    )
    output = parse_output(result.text)
    validated = validate_output(output)
    sources = _sources(output.get("sources"))
    if not sources:
        validated["warnings"].append(NO_SOURCES_WARNING)
    # 書名・著者は画面で検索条件の値を入れるので、AI が返しても使わない
    return {**validated, "title": None, "author": None, "sources": sources}


jobs.register_handler(KIND, run)
jobs.register_cleanup(KIND, cleanup)
