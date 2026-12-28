"""目次の写真の受け付けと、読み取り・ネット検索のジョブの登録(docs/architecture.md 5 章)。

ネット検索は POST /search(書名と、任意で著者・ISBN)。
画像は1リクエストに1枚ずつ本文で受け取り(依存を増やさない)、最後に読み取りを始める。
状態と結果は GET /api/ai/jobs/{id}、順番待ちのキャンセルは POST /api/ai/jobs/{id}/cancel。
"""

from typing import Annotated

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, StringConstraints

from focara.ai import toc_import
from focara.api.deps import ConfigDep, SessionDep

router = APIRouter(prefix="/api/ai/toc-imports", tags=["ai"])

NOT_FOUND = "アップロードした写真が見つかりません。もう一度選んでください"


class UploadedImage(BaseModel):
    import_id: str
    count: int


class TocImportCreated(BaseModel):
    job_id: int


class TocSearch(BaseModel):
    title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
    author: Annotated[str, StringConstraints(strip_whitespace=True, max_length=200)] | None = None
    isbn: Annotated[str, StringConstraints(strip_whitespace=True, max_length=32)] | None = None


# "/{import_id}" より先に登録する
@router.post("/search", response_model=TocImportCreated, status_code=202)
def start_search(body: TocSearch, session: SessionDep) -> TocImportCreated:
    """書名などで目次をネットで調べるジョブを登録する。本は登録しない。"""
    job = toc_import.enqueue_search(session, body.title, body.author or None, body.isbn or None)
    return TocImportCreated(job_id=job.id)


@router.post("/images", response_model=UploadedImage, status_code=201)
async def upload_image(
    request: Request, config: ConfigDep, import_id: str | None = None
) -> UploadedImage:
    """画像を1枚受け取る。本文は画像ファイルの中身そのもの。

    1枚目は import_id を省略し、2枚目以降は返った import_id を指定する。
    """
    data = bytearray()
    async for chunk in request.stream():
        data.extend(chunk)
        if len(data) > toc_import.MAX_IMAGE_BYTES:
            raise HTTPException(413, "写真が大きすぎます(1枚 10MB まで)")
    try:
        new_id, count = toc_import.add_image(toc_import.images_root(config), bytes(data), import_id)
    except toc_import.ImportNotFoundError as e:
        raise HTTPException(404, NOT_FOUND) from e
    except (toc_import.UnsupportedImageError, toc_import.TooManyImagesError) as e:
        raise HTTPException(422, str(e)) from e
    return UploadedImage(import_id=new_id, count=count)


@router.post("/{import_id}", response_model=TocImportCreated, status_code=202)
def start_import(import_id: str, session: SessionDep, config: ConfigDep) -> TocImportCreated:
    """アップロードした画像を読み取るジョブを登録する。本は登録しない。"""
    try:
        job = toc_import.enqueue(session, toc_import.images_root(config), import_id)
    except toc_import.ImportNotFoundError as e:
        raise HTTPException(404, NOT_FOUND) from e
    return TocImportCreated(job_id=job.id)


@router.delete("/{import_id}", status_code=204)
def discard_import(import_id: str, config: ConfigDep) -> Response:
    """読み取りを始める前の画像を捨てる(アップロードの途中で失敗したとき)。"""
    try:
        toc_import.discard(toc_import.images_root(config), import_id)
    except toc_import.ImportNotFoundError as e:
        raise HTTPException(404, NOT_FOUND) from e
    return Response(status_code=204)
