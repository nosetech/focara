import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_FILTERS,
  effectiveFilters,
  filterInbox,
  formatEstimate,
  nextFocus,
  transitionBody,
  type InboxTask,
} from "./inbox.ts";

const t = (id: number, o: Partial<InboxTask> = {}): InboxTask => ({
  id,
  title: `t${id}`,
  status: "inbox",
  project_id: null,
  priority: null,
  estimate_minutes: null,
  due_date: null,
  created_at: "2026-10-14T00:00:00Z",
  ...o,
});
const name = (id: number | null) => (id === 1 ? "b" : id === 2 ? "a" : "");

test("絞り込み: プロジェクト・優先度・ステータス", () => {
  const l = [t(1, { project_id: 1, priority: 1 }), t(2), t(3, { priority: 2 })];
  const ids = (f: Partial<typeof DEFAULT_FILTERS>) =>
    filterInbox(l, { ...DEFAULT_FILTERS, ...f }, name).map((x) => x.id);
  assert.deepEqual(ids({}), [1, 2, 3]);
  assert.deepEqual(ids({ project: "1" }), [1]);
  assert.deepEqual(ids({ project: "none" }), [2, 3]);
  assert.deepEqual(ids({ pri: "中" }), [3]);
  assert.deepEqual(ids({ status: "next" }), []);
});

test("並び替え: 優先度順・見積もりが短い順(未設定は後ろ)・プロジェクト順", () => {
  const l = [
    t(1, { priority: 3, estimate_minutes: 30, project_id: 1 }),
    t(2, { estimate_minutes: 10, project_id: 2 }),
    t(3, { priority: 1 }),
  ];
  const ids = (sort: string) =>
    filterInbox(l, { ...DEFAULT_FILTERS, sort }, name).map((x) => x.id);
  assert.deepEqual(ids("pri"), [3, 1, 2]);
  assert.deepEqual(ids("est"), [2, 1, 3]);
  assert.deepEqual(ids("project"), [3, 2, 1]);
});

test("振り分け本文と補助関数", () => {
  assert.deepEqual(transitionBody("next"), { status: "next" });
  assert.deepEqual(transitionBody("waiting", " 返信待ち "), {
    status: "waiting",
    wait_condition: "返信待ち",
  });
  assert.equal(formatEstimate(90), "1時間30分");
  assert.equal(formatEstimate(45), "45分");
  assert.equal(formatEstimate(null), "");
  assert.equal(nextFocus(5, 3), 2);
  assert.equal(nextFocus(1, 0), 0);
});

test("ステータス絞り込みはプロジェクト画面だけ有効", () => {
  const f = { ...DEFAULT_FILTERS, status: "next", pri: "P1" };
  for (const screen of ["inbox", "waiting", "someday", "habit"])
    assert.deepEqual(effectiveFilters(screen, f), { ...f, status: "" });
  assert.deepEqual(effectiveFilters("projects", f), f);
});

test("優先度・見積の未設定で絞り込めるのは見積・優先度の画面だけ", () => {
  const f = { ...DEFAULT_FILTERS, pri: "none", est: "none" };
  assert.deepEqual(effectiveFilters("estimate", f), f);
  assert.deepEqual(effectiveFilters("inbox", f), DEFAULT_FILTERS);
  const base = {
    title: "",
    status: "inbox",
    project_id: null,
    due_date: null,
    created_at: "",
  };
  const tasks = [
    { ...base, id: 1, priority: null, estimate_minutes: null },
    { ...base, id: 2, priority: null, estimate_minutes: 15 },
    { ...base, id: 3, priority: 1, estimate_minutes: null },
  ];
  assert.deepEqual(
    filterInbox(tasks, f, () => "").map((t) => t.id),
    [1],
  );
});

test("期限順は期限が近い順で、期限なしは末尾", () => {
  const tasks = [
    t(1),
    t(2, { due_date: "2026-10-20" }),
    t(3, { due_date: "2026-10-12" }),
    t(4),
  ];
  assert.deepEqual(
    filterInbox(tasks, { ...DEFAULT_FILTERS, sort: "due" }, () => "").map(
      (x) => x.id,
    ),
    [3, 2, 1, 4],
  );
});

test("期限順は「見積・優先度」画面だけで有効", () => {
  const f = { ...DEFAULT_FILTERS, sort: "due" };
  assert.equal(effectiveFilters("estimate", f).sort, "due");
  assert.equal(effectiveFilters("inbox", f).sort, "default");
});
