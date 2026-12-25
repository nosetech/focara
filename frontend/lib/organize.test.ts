import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ORGANIZE_SCREENS,
  countTasks,
  dateNavLabel,
  isOrganizeScreen,
  screenSub,
} from "./organize.ts";

test("整理画面のキーを判定できる", () => {
  assert.equal(ORGANIZE_SCREENS.length, 12);
  assert.ok(isOrganizeScreen("holidays"));
  assert.ok(isOrganizeScreen("inbox"));
  assert.ok(isOrganizeScreen("aireview"));
  assert.ok(!isOrganizeScreen("unknown"));
});

test("件数はステータスごとに数え、assign は日付未設定の next だけ", () => {
  const c = countTasks(
    [
      { status: "inbox" },
      { status: "inbox" },
      { status: "next", scheduled_date: null },
      { status: "next", scheduled_date: "2026-10-26" },
    ],
    [{ active: true }, { active: true }, { active: false }],
    4,
  );
  assert.deepEqual(c, {
    inbox: 2,
    aireview: 4,
    estimate: 4,
    estimateTargets: 4,
    assign: 1,
    waiting: 0,
    someday: 0,
    habits: 2,
    endedHabits: 0,
    reading: 0,
  });
});

test("日付ラベルと補足", () => {
  const d = new Date(2026, 9, 26); // 月曜
  assert.equal(dateNavLabel("day", d), "10月26日（月）");
  assert.equal(dateNavLabel("week", d), "10月26日 – 1日");
  assert.equal(screenSub("inbox", null, d), "");
  const counts = {
    inbox: 3,
    aireview: 0,
    estimate: 0,
    estimateTargets: 0,
    assign: 0,
    waiting: 0,
    someday: 0,
    habits: 0,
    endedHabits: 0,
    reading: 0,
  };
  assert.equal(screenSub("inbox", counts, d), "3件 · 未整理");
});

test("日付が決まる前(null)は補足に日付を出さない", () => {
  const counts = {
    inbox: 3,
    aireview: 0,
    estimate: 0,
    estimateTargets: 0,
    assign: 2,
    waiting: 0,
    someday: 0,
    habits: 0,
    endedHabits: 0,
    reading: 0,
  };
  assert.equal(screenSub("day", counts, null), "");
  assert.equal(screenSub("week", counts, null), "");
  // 日付を使わない画面は従来どおり
  assert.equal(screenSub("inbox", counts, null), "3件 · 未整理");
  assert.equal(screenSub("assign", counts, null), "未割り当て 2件");
});

test("習慣の件数は終了を含めない", () => {
  const c = countTasks(
    [],
    [
      { active: true, ended: false },
      { active: true, ended: true },
      { active: false, ended: false },
    ],
  );
  assert.equal(c.habits, 1);
});

test("習慣の補足は終了した習慣があれば件数と表示状態を添える", () => {
  const d = new Date(2026, 9, 26);
  const counts = {
    inbox: 0,
    aireview: 0,
    estimate: 0,
    estimateTargets: 0,
    assign: 0,
    waiting: 0,
    someday: 0,
    habits: 2,
    endedHabits: 3,
    reading: 0,
  };
  assert.equal(
    screenSub("habits", counts, d),
    "2件 · 直近7回の実施状況 · 終了 3件を非表示",
  );
  assert.equal(
    screenSub("habits", counts, d, true),
    "2件 · 直近7回の実施状況 · 終了 3件",
  );
  assert.equal(
    screenSub("habits", { ...counts, endedHabits: 0 }, d),
    "2件 · 直近7回の実施状況",
  );
});

test("AI登録の確認の補足は未確認の件数", () => {
  const counts = {
    inbox: 0,
    aireview: 5,
    estimate: 0,
    estimateTargets: 0,
    assign: 0,
    waiting: 0,
    someday: 0,
    habits: 0,
    endedHabits: 0,
    reading: 0,
  };
  assert.equal(screenSub("aireview", counts, null), "未確認 5件");
  assert.equal(screenSub("aireview", null, null), "");
});

test("見積・優先度の件数は、未完了で習慣の子でないタスクの未設定を数える", () => {
  const c = countTasks([
    { status: "inbox" },
    { status: "next", priority: 1, estimate_minutes: 15 },
    { status: "waiting", priority: 1, estimate_minutes: null },
    { status: "next", habit_id: 3 },
    { status: "done" },
  ]);
  assert.equal(c.estimateTargets, 3);
  assert.equal(c.estimate, 2);
  assert.equal(screenSub("estimate", c, null), "3件 · 未設定 2件");
});
