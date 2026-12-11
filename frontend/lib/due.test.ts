import assert from "node:assert/strict";
import { test } from "node:test";
import { dueWarning, formatDue, isCompleteDate, isOverdue } from "./due.ts";

test("期限切れは今日より前だけ。当日と期限なしは含めない", () => {
  assert.ok(isOverdue("2026-10-14", "2026-10-15"));
  assert.ok(!isOverdue("2026-10-15", "2026-10-15"));
  assert.ok(!isOverdue("2026-10-16", "2026-10-15"));
  assert.ok(!isOverdue(null, "2026-10-15"));
});

test("期限は月日と曜日で表示する", () => {
  assert.equal(formatDue("2026-10-17"), "10/17(土)");
});

test("予定日が期限より後のときだけ注意する", () => {
  assert.equal(
    dueWarning("2026-10-18", "2026-10-17"),
    "予定日（10/18（日））が対応期限（10/17（土））より後です。このままでも保存されます。",
  );
  assert.equal(dueWarning("2026-10-17", "2026-10-17"), null);
  assert.equal(dueWarning("", "2026-10-17"), null);
  assert.equal(dueWarning("2026-10-18", ""), null);
});

test("年を打つ途中の日付は保存しない。空は解除", () => {
  for (const v of ["0002-12-20", "0020-12-20", "0202-12-20"])
    assert.ok(!isCompleteDate(v));
  assert.ok(isCompleteDate("2026-12-20"));
  assert.ok(isCompleteDate(""));
});
