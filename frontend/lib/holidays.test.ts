import assert from "node:assert/strict";
import { test } from "node:test";
import {
  formatHolidayDate,
  formatImportResult,
  formatLineError,
  groupByMonth,
  hasCustomOn,
  holidayDates,
  holidaySummary,
  isHolidayDate,
  parseImportError,
  toYmd,
  validateHoliday,
  type Holiday,
} from "./holidays.ts";

const H: Holiday[] = [
  { id: 3, date: "2026-01-12", name: "成人の日", kind: "national" },
  { id: 9, date: "2026-01-01", name: "年始休み", kind: "custom" },
  { id: 1, date: "2026-01-01", name: "元日", kind: "national" },
  { id: 5, date: "2026-02-11", name: "建国記念の日", kind: "national" },
];

test("日付は曜日付きで表示する", () => {
  assert.equal(formatHolidayDate("2026-01-12"), "1月12日（月）");
  assert.equal(formatHolidayDate("2026-02-11"), "2月11日（水）");
});

test("toYmd はローカル日付をゼロ埋めで返す", () => {
  assert.equal(toYmd(new Date(2026, 0, 5)), "2026-01-05");
});

test("月ごとにまとめ、同じ日は祝日を先にする", () => {
  const groups = groupByMonth(H);
  assert.deepEqual(
    groups.map((g) => [g.month, g.items.map((h) => h.id)]),
    [
      [1, [1, 9, 3]],
      [2, [5]],
    ],
  );
  assert.deepEqual(groupByMonth([]), []);
});

test("見出しの件数は種別ごとに数える", () => {
  assert.equal(holidaySummary(2026, H), "2026年 · 祝日3日 · 独自1日");
});

test("休日の判定は祝日・独自のどちらでも休日", () => {
  assert.ok(isHolidayDate(H, "2026-01-01"));
  assert.ok(isHolidayDate(H, "2026-02-11"));
  assert.ok(!isHolidayDate(H, "2026-01-02"));
  assert.equal(holidayDates(H).size, 3);
});

test("同じ日付の独自休日は重複扱い(自分自身は除く)", () => {
  assert.ok(hasCustomOn(H, "2026-01-01", null));
  assert.ok(!hasCustomOn(H, "2026-01-01", 9));
  assert.ok(!hasCustomOn(H, "2026-01-12", null));
});

test("フォームの検証", () => {
  assert.equal(
    validateHoliday({ date: "2026-12-29", name: "年末" }, H, null),
    null,
  );
  assert.deepEqual(validateHoliday({ date: "", name: " " }, H, null), {
    date: "日付を入力してください",
    name: "名称を入力してください",
  });
  assert.deepEqual(
    validateHoliday({ date: "2026-01-01", name: "x" }, H, null),
    {
      date: "同じ日付の休日がすでに登録されています",
    },
  );
  assert.equal(validateHoliday({ date: "2026-01-01", name: "x" }, H, 9), null);
});

test("取り込み結果の表示は桁区切り", () => {
  assert.equal(
    formatImportResult({ added: 12, updated: 1, unchanged: 1040 }),
    "追加 12件 · 更新 1件 · 変更なし 1,040件",
  );
});

test("取り込みエラーの本文を読む", () => {
  assert.deepEqual(
    parseImportError({
      detail: {
        message: "不正",
        errors: [{ line: 3, message: "日付の形式が不正です" }, { bad: 1 }],
      },
    }),
    {
      message: "不正",
      errors: [{ line: 3, message: "日付の形式が不正です" }],
      truncated: false,
    },
  );
  assert.deepEqual(parseImportError({ detail: "大きすぎます" }), {
    message: "大きすぎます",
    errors: [],
    truncated: false,
  });
  assert.ok(
    parseImportError({ detail: { message: "m", errors: [], truncated: true } })
      .truncated,
  );
  assert.equal(parseImportError("x").errors.length, 0);
  assert.equal(formatLineError({ line: 3, message: "m" }), "3行目: m");
  assert.equal(formatLineError({ line: 0, message: "m" }), "m");
});
