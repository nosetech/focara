from datetime import date as Date
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Query, Request, Response
from pydantic import BaseModel, ConfigDict, StringConstraints
from sqlalchemy import select

from focara.api.deps import SessionDep
from focara.db.models import Holiday
from focara.holiday_csv import CsvDecodeError, parse

router = APIRouter(prefix="/api/holidays", tags=["holidays"])

# 内閣府CSVは約20KB。余裕を見て1MBまで受け付ける
MAX_IMPORT_BYTES = 1024 * 1024

Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]


class HolidayCreate(BaseModel):
    date: Date
    name: Name


class HolidayUpdate(BaseModel):
    """部分更新。指定した項目だけ更新する。"""

    date: Date | None = None
    name: Name | None = None


class HolidayOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    date: Date
    name: str
    kind: Literal["national", "custom"]


class ImportResult(BaseModel):
    added: int
    updated: int
    unchanged: int


def _get_custom_or_error(session, holiday_id: int) -> Holiday:
    holiday = session.get(Holiday, holiday_id)
    if holiday is None:
        raise HTTPException(404, "休日が見つかりません")
    if holiday.kind != "custom":
        raise HTTPException(409, "祝日は編集・削除できません(CSVの取り込みで更新します)")
    return holiday


def _ensure_no_custom_on(session, day: Date, exclude_id: int | None = None) -> None:
    query = select(Holiday.id).where(Holiday.date == day, Holiday.kind == "custom")
    if exclude_id is not None:
        query = query.where(Holiday.id != exclude_id)
    if session.scalar(query) is not None:
        raise HTTPException(409, "同じ日付の休日がすでに登録されています")


@router.get("", response_model=list[HolidayOut])
def list_holidays(
    session: SessionDep,
    year: Annotated[int | None, Query(ge=1, le=9999)] = None,
    start: Date | None = None,
    end: Date | None = None,
) -> list[Holiday]:
    """休日の一覧。year で年、start / end(両端を含む)で期間を絞り込む。日付・種別(祝日が先)順。"""
    if year is not None and (start is not None or end is not None):
        raise HTTPException(422, "year と start / end は同時に指定できません")
    if year is not None:
        start, end = Date(year, 1, 1), Date(year, 12, 31)
    if start is not None and end is not None and start > end:
        raise HTTPException(422, "start は end 以前の日付を指定してください")
    query = select(Holiday)
    if start is not None:
        query = query.where(Holiday.date >= start)
    if end is not None:
        query = query.where(Holiday.date <= end)
    # kind の降順("national" > "custom")で、同じ日は祝日を先に並べる
    return list(session.scalars(query.order_by(Holiday.date, Holiday.kind.desc(), Holiday.id)))


@router.post("", response_model=HolidayOut, status_code=201)
def create_holiday(body: HolidayCreate, session: SessionDep) -> Holiday:
    """ユーザー独自の休日を登録する。"""
    _ensure_no_custom_on(session, body.date)
    holiday = Holiday(date=body.date, name=body.name, kind="custom")
    session.add(holiday)
    session.commit()
    return holiday


@router.patch("/{holiday_id}", response_model=HolidayOut)
def update_holiday(holiday_id: int, body: HolidayUpdate, session: SessionDep) -> Holiday:
    holiday = _get_custom_or_error(session, holiday_id)
    values = body.model_dump(exclude_unset=True)
    for key in ("date", "name"):
        if key in values and values[key] is None:
            raise HTTPException(422, f"{key} は null にできません")
    if "date" in values:
        _ensure_no_custom_on(session, values["date"], exclude_id=holiday.id)
    for key, value in values.items():
        setattr(holiday, key, value)
    session.commit()
    return holiday


@router.delete("/{holiday_id}", status_code=204)
def delete_holiday(holiday_id: int, session: SessionDep) -> Response:
    session.delete(_get_custom_or_error(session, holiday_id))
    session.commit()
    return Response(status_code=204)


@router.post(
    "/import",
    response_model=ImportResult,
    responses={422: {"description": "不正なCSV。detail.errors に行番号付きのエラー"}},
)
async def import_holidays(request: Request, session: SessionDep) -> ImportResult:
    """内閣府の祝日CSVを取り込む。リクエスト本文にCSVファイルの中身をそのまま送る。

    日付をキーに祝日を upsert する。CSVに無い既存の祝日と、ユーザー独自の休日は変更しない。
    1行でも不正があれば何も取り込まない。
    """
    data = bytearray()
    async for chunk in request.stream():
        data.extend(chunk)
        if len(data) > MAX_IMPORT_BYTES:
            raise HTTPException(413, "CSVファイルが大きすぎます(上限 1MB)")
    if not data:
        raise HTTPException(422, {"message": "CSVファイルが空です", "errors": []})
    try:
        parsed = parse(bytes(data))
    except CsvDecodeError as e:
        raise HTTPException(422, {"message": str(e), "errors": []}) from e
    if parsed.errors:
        raise HTTPException(
            422,
            {
                "message": "CSVに不正な行があるため、取り込みませんでした",
                "errors": [{"line": line, "message": msg} for line, msg in parsed.errors],
                # errors を打ち切ったか(画面は「ほか N件以上」と表示する)
                "truncated": parsed.truncated,
            },
        )

    existing = {
        h.date: h for h in session.scalars(select(Holiday).where(Holiday.kind == "national"))
    }
    added = updated = unchanged = 0
    for day, name in parsed.rows:
        holiday = existing.get(day)
        if holiday is None:
            session.add(Holiday(date=day, name=name, kind="national"))
            added += 1
        elif holiday.name != name:
            holiday.name = name
            updated += 1
        else:
            unchanged += 1
    session.commit()
    return ImportResult(added=added, updated=updated, unchanged=unchanged)
