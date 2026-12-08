"""内閣府「国民の祝日」CSV(syukujitsu.csv)のパーサ。

配布元: https://www8.cao.go.jp/chosei/shukujitsu/syukujitsu.csv
文字コードは Shift_JIS、ヘッダは「国民の祝日・休日月日,国民の祝日・休日名称」、
日付は YYYY/M/D(ゼロ埋めなし)。UTF-8(BOM付き含む)と YYYY-MM-DD も受け付ける。
"""

import csv
import io
import re
from dataclasses import dataclass, field
from datetime import date

_DATE_RE = re.compile(r"^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$")
# エラーはこの件数まで集めて打ち切る
MAX_ERRORS = 20


@dataclass
class ParseResult:
    rows: list[tuple[date, str]] = field(default_factory=list)
    # (行番号, メッセージ)。行番号はファイル上の1始まり
    errors: list[tuple[int, str]] = field(default_factory=list)
    # エラーが MAX_ERRORS 件を超えて打ち切ったか
    truncated: bool = False


class CsvDecodeError(ValueError):
    pass


def decode(data: bytes) -> str:
    """UTF-8(BOM付き含む)→ Shift_JIS(CP932)の順に試してデコードする。"""
    if data.startswith(b"\xef\xbb\xbf"):
        data = data[3:]
    for encoding in ("utf-8", "cp932"):
        try:
            return data.decode(encoding)
        except UnicodeDecodeError:
            continue
    raise CsvDecodeError("文字コードを判別できません(Shift_JIS か UTF-8 のCSVを指定してください)")


def _parse_date(value: str) -> date | None:
    m = _DATE_RE.match(value.strip())
    if not m:
        return None
    try:
        return date(int(m[1]), int(m[2]), int(m[3]))
    except ValueError:
        return None


def parse(data: bytes) -> ParseResult:
    """CSVを読み、(日付, 名称) の一覧と行番号付きのエラーを返す。

    空行は無視する。同じ日付が複数回現れた場合はエラーにする。
    """
    result = ParseResult()
    text = decode(data)
    seen: dict[date, int] = {}
    reader = csv.reader(io.StringIO(text))
    first_row = True
    for cols in reader:
        index = reader.line_num
        if not cols or all(not c.strip() for c in cols):
            continue
        first = cols[0].strip()
        parsed = _parse_date(first)
        # 最初の(空行でない)行で、1列目が日付の形でなければヘッダとみなす
        is_header = first_row and parsed is None and not _DATE_RE.match(first)
        first_row = False
        if is_header:
            continue
        if len(result.errors) >= MAX_ERRORS:
            result.truncated = True
            break
        if len(cols) < 2:
            result.errors.append((index, "列の数が足りません"))
            continue
        name = cols[1].strip()
        if parsed is None:
            result.errors.append((index, f"日付の形式が不正です（{first}）"))
            continue
        if not name:
            result.errors.append((index, "名称が空欄です"))
            continue
        if parsed in seen:
            result.errors.append((index, f"日付が重複しています（{seen[parsed]}行目と同じ）"))
            continue
        seen[parsed] = index
        result.rows.append((parsed, name))
    if not result.rows and not result.errors:
        result.errors.append((0, "祝日のデータが見つかりません"))
    return result
