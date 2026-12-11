import assert from "node:assert/strict";
import { test } from "node:test";
import {
  consumeAiLaunch,
  createFieldSaver,
  isEstimateTarget,
  isUnset,
  mergeView,
  parseEstimate,
  requestAiLaunch,
  sanitizeEstimate,
  summarize,
  type EstimateTask,
} from "./estimate.ts";

const task = (
  id: number,
  priority: number | null,
  estimate_minutes: number | null,
): EstimateTask => ({
  id,
  title: `t${id}`,
  status: "inbox",
  project_id: null,
  priority,
  estimate_minutes,
  due_date: null,
  created_at: "2026-10-01T00:00:00Z",
});

test("対象は未完了で、習慣の子ではないタスク", () => {
  for (const status of ["inbox", "next", "someday", "waiting"])
    assert.ok(isEstimateTarget({ status }));
  assert.ok(!isEstimateTarget({ status: "done" }));
  assert.ok(!isEstimateTarget({ status: "cancelled" }));
  assert.ok(!isEstimateTarget({ status: "next", habit_id: 1 }));
});

test("どちらかが未設定なら未設定。0分も未設定", () => {
  assert.ok(isUnset(task(1, null, 15)));
  assert.ok(isUnset(task(1, 1, null)));
  assert.ok(isUnset(task(1, 1, 0)));
  assert.ok(!isUnset(task(1, 1, 15)));
});

test("充足度・見積合計・優先度ごとの件数を集計する", () => {
  const s = summarize([task(1, 1, 30), task(2, null, 60), task(3, 3, null)]);
  assert.deepEqual(s, {
    total: 3,
    unset: 2,
    set: 1,
    percent: 33,
    estimateTotal: 90,
    priority: { high: 1, middle: 0, low: 1, none: 1 },
    estimateUnset: 1,
  });
  assert.equal(summarize([]).percent, 0);
});

test("見積の入力は数字3桁まで。空と0は未設定", () => {
  assert.equal(sanitizeEstimate("４５分"), "45");
  assert.equal(sanitizeEstimate("12345"), "123");
  assert.equal(parseEstimate(""), null);
  assert.equal(parseEstimate("0"), null);
  assert.equal(parseEstimate("90"), 90);
});

test("表示中の行は順番を保ち、消えたタスクを除いて新しい行を末尾に足す", () => {
  assert.deepEqual(mergeView([3, 1, 2], [2, 4], new Set([1, 2, 4])), [1, 2, 4]);
});

function setup(results: boolean[]) {
  const log: string[] = [];
  const saver = createFieldSaver({
    send: async (_id, patch) => {
      log.push(`send ${JSON.stringify(patch)}`);
      if (!results.shift()) throw new Error("x");
    },
    apply: (_id, field, value) => log.push(`apply ${field}=${value}`),
    saving: (_id, v) => log.push(`saving ${v}`),
    failed: (_id, field) => log.push(`failed ${field}`),
    saved: () => log.push("saved"),
  });
  return { log, saver };
}

test("保存に失敗したら元の値へ戻す", async () => {
  const { log, saver } = setup([false]);
  await saver.save(1, "priority", 1, null);
  assert.deepEqual(log, [
    "apply priority=1",
    "saving true",
    'send {"priority":1}',
    "apply priority=null",
    "failed priority",
    "saving false",
    "saved",
  ]);
});

test("連続した保存は順に送り、後の失敗は最後に保存できた値へ戻す", async () => {
  const { log, saver } = setup([true, false]);
  void saver.save(1, "estimate_minutes", 15, null);
  const last = saver.save(1, "estimate_minutes", 30, 15);
  assert.equal(saver.overlay(task(1, null, null)).estimate_minutes, 30);
  await last;
  assert.ok(log.includes("apply estimate_minutes=15"));
  assert.equal(log.filter((l) => l === "saved").length, 1);
  assert.equal(saver.overlay(task(1, null, null)).estimate_minutes, null);
});

test("対応期限が無くても未設定にしない", () => {
  assert.ok(!isUnset(task(1, 1, 15)));
  assert.equal(summarize([task(1, 1, 15)]).unset, 0);
});

test("対応期限(文字列)も保存し、失敗したら元の日付へ戻す", async () => {
  const { log, saver } = setup([false]);
  const done = saver.save(1, "due_date", "2026-10-20", "2026-10-17");
  assert.equal(saver.overlay(task(1, null, null)).due_date, "2026-10-20");
  await done;
  assert.deepEqual(log, [
    "apply due_date=2026-10-20",
    "saving true",
    'send {"due_date":"2026-10-20"}',
    "apply due_date=2026-10-17",
    "failed due_date",
    "saving false",
    "saved",
  ]);
});

test("対応期限の解除は null を送る", async () => {
  const { log, saver } = setup([true]);
  await saver.save(1, "due_date", null, "2026-10-17");
  assert.ok(log.includes('send {"due_date":null}'));
});

test("AI提案の起動依頼は一度だけ受け取る", () => {
  requestAiLaunch();
  assert.ok(consumeAiLaunch());
  assert.ok(!consumeAiLaunch());
});
