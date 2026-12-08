import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyFailures,
  confirmCopy,
  isAllSelected,
  mergeRows,
  pruneSelection,
  relativeAgo,
  revertResults,
  reviewResults,
  summarize,
  summaryText,
  toastText,
  toggleAll,
  toggleSelection,
  whenLabel,
  type AiRegistration,
} from "./aiReview.ts";

const task = (id: number, created_at: string): AiRegistration => ({
  id,
  title: `t${id}`,
  memo: null,
  project_id: null,
  scheduled_date: null,
  time_slot: null,
  created_at,
});

test("承認の結果を項目ごとに整形する", () => {
  const r = reviewResults([
    { task_id: 1, result: "ok" },
    { task_id: 2, result: "already_reviewed" },
    { task_id: 3, result: "not_found" },
  ]);
  assert.deepEqual(
    r.map((x) => [x.taskId, x.ok, x.reason]),
    [
      [1, true, null],
      [2, false, "すでに確認済みです"],
      [3, false, "タスクが見つかりません"],
    ],
  );
});

test("取り消せない理由を画面の文言に直す", () => {
  const r = revertResults([
    { task_id: 1, result: "ok" },
    {
      task_id: 2,
      result: "not_revertable",
      reason: "登録後に編集されています",
    },
    {
      task_id: 3,
      result: "not_revertable",
      reason: "習慣から生成されたタスクです",
    },
    { task_id: 4, result: "not_found" },
    { task_id: 5, result: "not_revertable", reason: "想定外" },
  ]);
  assert.equal(r[1].reason, "登録後に編集されているため取り消せません");
  assert.equal(r[2].reason, "習慣のタスクは取り消せません");
  assert.equal(r[3].reason, "タスクが見つかりません");
  assert.equal(r[4].reason, "取り消せません(想定外)");
});

test("結果の集計と要約・トースト", () => {
  const results = revertResults([
    { task_id: 1, result: "ok" },
    { task_id: 2, result: "ok" },
    {
      task_id: 3,
      result: "not_revertable",
      reason: "登録後に編集されています",
    },
  ]);
  const s = summarize("revert", results);
  assert.deepEqual(s, { kind: "revert", ok: 2, ng: 1 });
  assert.equal(
    summaryText(s),
    "2件を取り消し、1件は取り消せませんでした。理由は各行に表示しています。",
  );
  assert.equal(toastText(s), "2件を取り消しました");
  const all = summarize(
    "approve",
    reviewResults([{ task_id: 1, result: "ok" }]),
  );
  assert.equal(summaryText(all), null);
  assert.equal(toastText(all), "1件を承認しました");
  const none = summarize(
    "approve",
    reviewResults([{ task_id: 1, result: "not_found" }]),
  );
  assert.equal(toastText(none), null);
  assert.match(
    summaryText(none) ?? "",
    /^0件を承認、1件は承認できませんでした/,
  );
});

test("失敗の理由は成功した項目では消え、失敗した項目に付く", () => {
  const prev = { 1: "古い理由", 9: "別の行" };
  const next = applyFailures(
    prev,
    [1, 2],
    [
      { taskId: 1, ok: true, reason: null },
      { taskId: 2, ok: false, reason: "すでに確認済みです" },
    ],
  );
  assert.deepEqual(next, { 2: "すでに確認済みです", 9: "別の行" });
});

test("取り直した一覧に、失敗した行を残して新しい順に並べる", () => {
  const prev = [
    task(3, "2026-10-15T03:00:00Z"),
    task(2, "2026-10-15T02:00:00Z"),
    task(1, "2026-10-15T01:00:00Z"),
  ];
  const fresh = [task(3, "2026-10-15T03:00:00Z")];
  const rows = mergeRows(fresh, prev, { 1: "すでに確認済みです" });
  assert.deepEqual(
    rows.map((t) => t.id),
    [3, 1],
  );
});

test("選択: 切り替え・全選択・表示から消えた行の除外", () => {
  const rows = [{ id: 1 }, { id: 2 }, { id: 3 }];
  assert.deepEqual(toggleSelection([1], 2), [1, 2]);
  assert.deepEqual(toggleSelection([1, 2], 1), [2]);
  assert.equal(isAllSelected([1, 2], rows), false);
  assert.equal(isAllSelected([], []), false);
  assert.deepEqual(toggleAll([1], rows), [1, 2, 3]);
  assert.deepEqual(toggleAll([1, 2, 3], rows), []);
  assert.deepEqual(pruneSelection([1, 9], rows), [1]);
});

test("登録からの経過を相対表記にする", () => {
  const now = new Date("2026-10-15T13:42:00Z");
  const ago = (m: number) =>
    relativeAgo(new Date(now.getTime() - m * 60000).toISOString(), now);
  assert.equal(ago(0), "たった今");
  assert.equal(ago(3), "3分前");
  assert.equal(ago(125), "2時間前");
  assert.equal(ago(1500), "昨日");
  assert.equal(ago(60 * 24 * 4), "4日前");
  assert.equal(relativeAgo("x", now), "");
});

test("予定日と枠の表示", () => {
  assert.deepEqual(whenLabel({ scheduled_date: null, time_slot: null }), {
    text: "予定 未設定",
    unset: true,
  });
  assert.equal(
    whenLabel({ scheduled_date: "2026-10-16", time_slot: "afternoon" }).text,
    "予定 10/16(金) 午後",
  );
  assert.equal(
    whenLabel({ scheduled_date: "2026-10-16", time_slot: null }).text,
    "予定 10/16(金) · 枠は未設定",
  );
});

test("取り消しの確認文言は1件のときだけタイトルを添える", () => {
  assert.equal(confirmCopy([{ title: "A" }]).item, "A");
  const many = confirmCopy([{ title: "A" }, { title: "B" }]);
  assert.equal(many.item, null);
  assert.equal(many.title, "2件のタスクを取り消しますか？");
  assert.equal(
    many.text,
    "2件のタスクを取り消します。削除すると元に戻せません。",
  );
});
