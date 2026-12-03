import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyPayload,
  applySummary,
  buildItems,
  currentLabel,
  dayLabel,
  dayLoads,
  elapsedLabel,
  errorKind,
  groupItems,
  isAiTarget,
  isEdited,
  jobPhase,
  mergeApplyResults,
  queueAhead,
  selectableForAi,
  type ReviewItem,
  type SuggestTask,
  type SuggestionJob,
} from "./aiSuggest.ts";

const task = (id: number, o: Partial<SuggestTask> = {}): SuggestTask => ({
  id,
  title: `t${id}`,
  status: "next",
  project_id: null,
  priority: null,
  estimate_minutes: null,
  scheduled_date: null,
  time_slot: null,
  fixed_at: null,
  habit_id: null,
  day_type: null,
  ...o,
});

const job = (o: Partial<SuggestionJob> = {}): SuggestionJob => ({
  id: 1,
  kind: "schedule_suggestion",
  status: "succeeded",
  params: { today: "2026-10-15", days: 14, targets: [] },
  result: { suggestions: [], warnings: [] },
  error: null,
  created_at: "2026-10-15T04:42:00Z",
  started_at: null,
  finished_at: null,
  ...o,
});

const item = (taskId: number, o: Partial<ReviewItem> = {}): ReviewItem => ({
  taskId,
  title: `t${taskId}`,
  meta: "",
  est: 0,
  time: "",
  dayTag: "",
  curLabel: "未設定",
  curExpired: false,
  date: "2026-10-15",
  slot: "morning",
  origDate: "2026-10-15",
  origSlot: "morning",
  accept: true,
  locked: false,
  reason: "",
  applied: false,
  failed: false,
  failReason: "",
  ...o,
});

test("dayLabel は M/D(曜) で返す", () => {
  assert.equal(dayLabel("2026-10-15"), "10/15(木)");
});

test("isAiTarget はバックエンドの既定の対象と同じ条件で数える", () => {
  const today = "2026-10-15";
  assert.equal(isAiTarget(task(1), today, 14), true);
  assert.equal(isAiTarget(task(2, { status: "inbox" }), today, 14), true);
  // 日付あり・枠なし
  assert.equal(isAiTarget(task(3, { scheduled_date: today }), today, 14), true);
  // 日付・枠あり(今日以降)は対象外、過ぎていれば対象
  assert.equal(
    isAiTarget(
      task(4, { scheduled_date: today, time_slot: "evening" }),
      today,
      14,
    ),
    false,
  );
  assert.equal(
    isAiTarget(
      task(5, { scheduled_date: "2026-10-12", time_slot: "evening" }),
      today,
      14,
    ),
    true,
  );
  // 完了・習慣の子は対象外
  assert.equal(isAiTarget(task(6, { status: "done" }), today, 14), false);
  assert.equal(isAiTarget(task(7, { habit_id: 3 }), today, 14), false);
});

test("予定時刻つきは予定時刻の日付が期間内のときだけ対象", () => {
  const today = "2026-10-15";
  const at = (ymd: string) => new Date(`${ymd}T10:30:00`).toISOString();
  assert.equal(
    isAiTarget(task(1, { fixed_at: at("2026-10-16") }), today, 14),
    true,
  );
  assert.equal(
    isAiTarget(task(2, { fixed_at: at("2026-11-30") }), today, 14),
    false,
  );
  assert.equal(
    selectableForAi(task(3, { fixed_at: at("2026-10-01") }), today, 14),
    false,
  );
  assert.equal(
    selectableForAi(task(4, { status: "cancelled" }), today, 14),
    false,
  );
});

test("currentLabel は日付・枠の有無で書き分ける", () => {
  assert.equal(currentLabel(task(1)), "未設定");
  assert.equal(
    currentLabel(
      task(2, { scheduled_date: "2026-10-12", time_slot: "evening" }),
    ),
    "10/12(月) 夜",
  );
  assert.equal(
    currentLabel(task(3, { scheduled_date: "2026-10-16" })),
    "10/16(金) 時間帯未設定",
  );
});

test("jobPhase はジョブの状態と提案の有無から決まる", () => {
  assert.equal(jobPhase(job({ status: "pending" })), "pending");
  assert.equal(jobPhase(job({ status: "running" })), "running");
  assert.equal(jobPhase(job({ status: "failed" })), "failed");
  assert.equal(jobPhase(job({ status: "cancelled" })), "cancelled");
  assert.equal(jobPhase(job()), "empty");
  assert.equal(
    jobPhase(
      job({
        result: {
          suggestions: [
            {
              task_id: 1,
              title: "a",
              scheduled_date: "2026-10-15",
              time_slot: "evening",
              reason: "",
            },
          ],
        },
      }),
    ),
    "review",
  );
});

test("errorKind は例外名でエラーの種類を分ける", () => {
  assert.equal(errorKind("AIRateLimitError: usage limit reached"), "quota");
  assert.equal(errorKind("AITimeoutError: timed out"), "timeout");
  assert.equal(
    errorKind("中断されました(実行中にバックエンドが停止しました)"),
    "interrupted",
  );
  assert.equal(errorKind("ValueError: bad"), "other");
  assert.equal(errorKind(null), "other");
});

test("queueAhead は自分より前の待機中・実行中のジョブを数える", () => {
  assert.equal(
    queueAhead(5, [
      { id: 6, status: "pending" },
      { id: 5, status: "pending" },
      { id: 4, status: "running" },
      { id: 3, status: "pending" },
      { id: 2, status: "succeeded" },
    ]),
    2,
  );
});

test("elapsedLabel は m:ss", () => {
  const start = "2026-10-15T00:00:00Z";
  assert.equal(
    elapsedLabel(start, new Date("2026-10-15T00:01:05Z").getTime()),
    "1:05",
  );
  assert.equal(elapsedLabel(null, 0), "0:00");
});

test("buildItems はタスクの情報と反映済みの記録から行を作る", () => {
  const items = buildItems(
    job({
      result: {
        suggestions: [
          {
            task_id: 1,
            title: "古い名前",
            scheduled_date: "2026-10-16",
            time_slot: "morning",
            reason: "朝に",
          },
          {
            task_id: 2,
            title: "消えたタスク",
            scheduled_date: "2026-10-16",
            time_slot: "evening",
            reason: "",
          },
        ],
        applied: { "2": {} },
      },
    }),
    [
      task(1, {
        title: "請求書の再送",
        status: "someday",
        project_id: 9,
        priority: 2,
        estimate_minutes: 15,
        scheduled_date: "2026-10-12",
        time_slot: "evening",
        day_type: "weekday",
      }),
    ],
    (id) => (id === 9 ? "チーム運営" : ""),
    "2026-10-15",
  );
  assert.equal(items[0].title, "請求書の再送");
  assert.equal(items[0].meta, "チーム運営 · いつか · 優先度 中 · 15分");
  assert.equal(items[0].curLabel, "10/12(月) 夜");
  assert.equal(items[0].curExpired, true);
  assert.equal(items[0].dayTag, "平日");
  assert.equal(items[0].accept, true);
  assert.equal(items[0].applied, false);
  // タスクが見つからなくても提案のタイトルで出す
  assert.equal(items[1].title, "消えたタスク");
  assert.equal(items[1].applied, true);
});

test("予定時刻つきのタスクの行は編集できない", () => {
  const [row] = buildItems(
    job({
      result: {
        suggestions: [
          {
            task_id: 1,
            title: "歯医者",
            scheduled_date: "2026-10-16",
            time_slot: "morning",
            reason: "",
          },
        ],
      },
    }),
    [task(1, { fixed_at: new Date("2026-10-16T10:30:00").toISOString() })],
    () => "",
    "2026-10-15",
  );
  assert.equal(row.locked, true);
  assert.equal(row.time, "10:30");
});

test("applyPayload は採用済みで未反映の行だけを送る", () => {
  const items = [
    item(1, { date: "2026-10-17", slot: "afternoon" }),
    item(2, { accept: false }),
    item(3, { applied: true }),
  ];
  assert.deepEqual(applyPayload(items), [
    { task_id: 1, scheduled_date: "2026-10-17", time_slot: "afternoon" },
  ]);
  assert.equal(isEdited(items[0]), true);
  assert.equal(isEdited(items[1]), false);
});

test("mergeApplyResults は成功を反映済み、失敗を理由つきにする", () => {
  const merged = mergeApplyResults(
    [item(1), item(2), item(3, { accept: false })],
    [
      { task_id: 1, ok: true },
      {
        task_id: 2,
        ok: false,
        status_code: 404,
        detail: "タスクが見つかりません",
      },
    ],
  );
  assert.equal(merged[0].applied, true);
  assert.equal(merged[1].failed, true);
  assert.equal(merged[1].failReason, "タスクが見つかりません");
  assert.equal(merged[2].applied, false);
  assert.deepEqual(applySummary(merged, 1), {
    ok: false,
    text: "1件を反映、1件は反映できませんでした。反映できなかった行は、日付・時間帯を直して再反映できます。",
  });
});

test("別の画面で反映済みだった行(409)は反映済みにする", () => {
  const [row] = mergeApplyResults(
    [item(1)],
    [
      {
        task_id: 1,
        ok: false,
        status_code: 409,
        detail: "この提案はすでに反映済みです",
      },
    ],
  );
  assert.equal(row.applied, true);
  assert.equal(row.failed, false);
});

test("提案の日付が過去になった行は既定で却下にする", () => {
  const [row] = buildItems(
    job({
      result: {
        suggestions: [
          {
            task_id: 1,
            title: "a",
            scheduled_date: "2026-10-14",
            time_slot: "evening",
            reason: "",
          },
        ],
      },
    }),
    [task(1)],
    () => "",
    "2026-10-15",
  );
  assert.equal(row.accept, false);
});

test("applySummary は全件反映で完了、反映前は出さない", () => {
  const done = [item(1, { applied: true }), item(2, { accept: false })];
  assert.deepEqual(applySummary(done, 1), {
    ok: true,
    text: "1件を3枠割り当てに反映しました。",
  });
  assert.equal(applySummary(done, null), null);
});

test("dayLoads は未反映の提案のタスクを既存に数えない", () => {
  const items = [item(1, { date: "2026-10-16" })];
  const tasks = [
    task(1, { scheduled_date: "2026-10-16", estimate_minutes: 30 }),
    task(2, { scheduled_date: "2026-10-16", estimate_minutes: 60 }),
    task(3, {
      scheduled_date: "2026-10-16",
      estimate_minutes: 60,
      status: "done",
    }),
  ];
  assert.deepEqual(dayLoads(items, tasks), {
    "2026-10-16": { count: 1, est: 60 },
  });
});

test("groupItems は日付ごとにまとめ、合計6時間以上を多めにする", () => {
  const items = [
    item(1, { date: "2026-10-17", est: 30 }),
    item(2, { date: "2026-10-16", est: 120 }),
    item(3, { date: "2026-10-16", est: 120, accept: false }),
  ];
  const groups = groupItems(items, {
    "2026-10-16": { count: 3, est: 240 },
    "2026-10-17": { count: 0, est: 0 },
  });
  assert.deepEqual(
    groups.map((g) => [g.date, g.items.length, g.addCount, g.heavy]),
    [
      ["2026-10-16", 2, 1, true],
      ["2026-10-17", 1, 1, false],
    ],
  );
});
