import pytest
from fastapi.testclient import TestClient

from focara.api.deps import get_config, get_engine
from focara.api.holidays import MAX_IMPORT_BYTES
from focara.config import Config
from focara.db import create_db_engine, upgrade_db
from focara.holiday_csv import MAX_ERRORS, CsvDecodeError, parse
from focara.main import app

HEADER = "国民の祝日・休日月日,国民の祝日・休日名称\r\n"
CSV = HEADER + "2026/1/1,元日\r\n2026/1/12,成人の日\r\n2026/2/11,建国記念の日\r\n"


def sjis(text: str) -> bytes:
    return text.encode("cp932")


@pytest.fixture
def client(tmp_path):
    engine = create_db_engine(tmp_path / "focara.db")
    upgrade_db(engine)
    app.dependency_overrides[get_engine] = lambda: engine
    app.dependency_overrides[get_config] = lambda: Config()
    yield TestClient(app)
    app.dependency_overrides.clear()
    engine.dispose()


def upload(client, data: bytes):
    return client.post("/api/holidays/import", content=data, headers={"content-type": "text/csv"})


# --- パーサ ---


def test_parse_shift_jis_with_header():
    result = parse(sjis(CSV))
    assert result.errors == []
    assert [(d.isoformat(), n) for d, n in result.rows] == [
        ("2026-01-01", "元日"),
        ("2026-01-12", "成人の日"),
        ("2026-02-11", "建国記念の日"),
    ]


def test_parse_utf8_bom_and_iso_dates_without_header():
    result = parse(("﻿" + "2026-05-03,憲法記念日\n\n2026-05-04,みどりの日\n").encode())
    assert result.errors == []
    assert [d.isoformat() for d, _ in result.rows] == ["2026-05-03", "2026-05-04"]


def test_parse_reports_line_numbers():
    text = (
        HEADER + "2026/1/1,元日\r\n2026/13/1,不正\r\n2026/2/11\r\n2026/3/20,\r\n2026/1/1,重複\r\n"
    )
    result = parse(sjis(text))
    assert result.errors == [
        (3, "日付の形式が不正です（2026/13/1）"),
        (4, "列の数が足りません"),
        (5, "名称が空欄です"),
        (6, "日付が重複しています（2行目と同じ）"),
    ]


def test_parse_caps_errors():
    text = HEADER + "".join(f"x{i},a\r\n" for i in range(MAX_ERRORS + 5))
    result = parse(sjis(text))
    assert len(result.errors) == MAX_ERRORS
    assert result.truncated
    assert not parse(sjis(HEADER + "x,a\r\n")).truncated


def test_parse_header_after_blank_lines():
    result = parse(sjis("\r\n\r\n" + CSV))
    assert result.errors == []
    assert len(result.rows) == 3


def test_parse_header_only_is_error():
    assert parse(sjis(HEADER)).errors == [(0, "祝日のデータが見つかりません")]


def test_parse_undecodable():
    with pytest.raises(CsvDecodeError):
        parse(b"\xff\xfe\xfa\xfb,\x80\x81")


# --- 取り込み API ---


def test_import_then_reimport_is_idempotent_and_keeps_custom(client):
    client.post("/api/holidays", json={"date": "2026-01-01", "name": "年始休み"})
    res = upload(client, sjis(CSV))
    assert res.status_code == 200
    assert res.json() == {"added": 3, "updated": 0, "unchanged": 0}

    res = upload(client, sjis(CSV.replace("建国記念の日", "建国記念日") + "2027/1/1,元日\r\n"))
    assert res.json() == {"added": 1, "updated": 1, "unchanged": 2}

    rows = client.get("/api/holidays", params={"year": 2026}).json()
    assert [(r["date"], r["kind"], r["name"]) for r in rows] == [
        ("2026-01-01", "national", "元日"),
        ("2026-01-01", "custom", "年始休み"),
        ("2026-01-12", "national", "成人の日"),
        ("2026-02-11", "national", "建国記念日"),
    ]


def test_import_does_not_delete_missing_national(client):
    upload(client, sjis(CSV))
    res = upload(client, sjis(HEADER + "2026/1/1,元日\r\n"))
    assert res.json() == {"added": 0, "updated": 0, "unchanged": 1}
    assert len(client.get("/api/holidays").json()) == 3


def test_import_invalid_csv_changes_nothing(client):
    res = upload(client, sjis(HEADER + "2026/1/1,元日\r\n2026/13/1,不正\r\n"))
    assert res.status_code == 422
    detail = res.json()["detail"]
    assert detail["errors"] == [{"line": 3, "message": "日付の形式が不正です（2026/13/1）"}]
    assert detail["truncated"] is False
    assert client.get("/api/holidays").json() == []


def test_import_empty_and_too_large(client):
    assert upload(client, b"").status_code == 422
    assert upload(client, b"x" * (MAX_IMPORT_BYTES + 1)).status_code == 413


def test_import_multipart_is_not_supported_as_csv(client):
    # ファイルの中身をそのまま送る仕様。multipart の境界行は日付として読めないため 422 になる
    res = client.post("/api/holidays/import", files={"file": ("a.csv", sjis(CSV), "text/csv")})
    assert res.status_code == 422


# --- 一覧・個別登録 ---


def test_list_filters(client):
    upload(client, sjis(CSV + "2027/1/1,元日\r\n"))
    assert len(client.get("/api/holidays").json()) == 4
    assert len(client.get("/api/holidays", params={"year": 2027}).json()) == 1
    res = client.get("/api/holidays", params={"start": "2026-01-02", "end": "2026-02-11"})
    assert [r["date"] for r in res.json()] == ["2026-01-12", "2026-02-11"]
    assert client.get("/api/holidays", params={"start": "2026-02-01"}).status_code == 200
    bad = {"start": "2026-02-02", "end": "2026-02-01"}
    assert client.get("/api/holidays", params=bad).status_code == 422
    both = {"year": 2026, "start": "2026-01-01"}
    assert client.get("/api/holidays", params=both).status_code == 422


def test_custom_crud(client):
    res = client.post("/api/holidays", json={"date": "2026-12-29", "name": " 年末休み "})
    assert res.status_code == 201
    body = res.json()
    assert body["kind"] == "custom"
    assert body["name"] == "年末休み"
    hid = body["id"]

    res = client.patch(f"/api/holidays/{hid}", json={"date": "2026-12-30"})
    assert res.json()["date"] == "2026-12-30"
    assert res.json()["name"] == "年末休み"
    assert client.patch(f"/api/holidays/{hid}", json={"name": "冬休み"}).json()["name"] == "冬休み"

    assert client.delete(f"/api/holidays/{hid}").status_code == 204
    assert client.delete(f"/api/holidays/{hid}").status_code == 404
    assert client.patch(f"/api/holidays/{hid}", json={"name": "x"}).status_code == 404


def test_custom_validation(client):
    assert client.post("/api/holidays", json={"date": "2026-12-29", "name": " "}).status_code == 422
    assert client.post("/api/holidays", json={"date": "2026-13-01", "name": "a"}).status_code == 422
    hid = client.post("/api/holidays", json={"date": "2026-12-29", "name": "a"}).json()["id"]
    other = client.post("/api/holidays", json={"date": "2026-12-30", "name": "b"}).json()["id"]
    # 同じ日付の独自休日は重複登録できない
    assert client.post("/api/holidays", json={"date": "2026-12-29", "name": "c"}).status_code == 409
    res = client.patch(f"/api/holidays/{other}", json={"date": "2026-12-29"})
    assert res.status_code == 409
    # 自分自身と同じ日付への更新は許す
    assert client.patch(f"/api/holidays/{hid}", json={"date": "2026-12-29"}).status_code == 200
    assert client.patch(f"/api/holidays/{hid}", json={"name": None}).status_code == 422
    assert client.patch(f"/api/holidays/{hid}", json={"date": None}).status_code == 422


def test_national_is_read_only(client):
    upload(client, sjis(CSV))
    nid = client.get("/api/holidays").json()[0]["id"]
    assert client.patch(f"/api/holidays/{nid}", json={"name": "x"}).status_code == 409
    assert client.delete(f"/api/holidays/{nid}").status_code == 409
    # 祝日と同じ日付でも独自休日は登録できる
    res = client.post("/api/holidays", json={"date": "2026-01-01", "name": "年始休み"})
    assert res.status_code == 201
