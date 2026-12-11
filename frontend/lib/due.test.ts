import assert from "node:assert/strict";
import { test } from "node:test";
import { dueWarning, formatDue, isOverdue } from "./due.ts";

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
