import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addChapter,
  booksSub,
  chapterStatus,
  chapterTitle,
  deriveDraft,
  digits,
  memoCount,
  mergeWithNext,
  newBookDraft,
  progressText,
  registerBody,
  remainingText,
  sortChapters,
  splitChapter,
  summaryFailText,
  summaryMeta,
  summaryPhase,
  type Book,
  type BookDraft,
  type BookTask,
  type ChapterDraft,
} from "./reading.ts";

const ch = (
  key: number,
  start: string,
  extra: Partial<ChapterDraft> = {},
): ChapterDraft => ({
  key,
  title: `章${key}`,
  start,
  end: "",
  endAuto: true,
  ...extra,
});

const draft = (
  chapters: ChapterDraft[],
  extra: Partial<BookDraft> = {},
): BookDraft => ({
  ...newBookDraft(),
  title: "本",
  total: "100",
  chapters,
  nextKey: 10,
  ...extra,
});

const ranges = (d: BookDraft) =>
  deriveDraft(d).rows.map((r) => [r.start, r.end]);

test("終了ページは次の章の開始 − 1、最後の章は総ページ数", () => {
  assert.deepEqual(ranges(draft([ch(1, "1"), ch(2, "30"), ch(3, "61")])), [
    [1, 29],
    [30, 60],
    [61, 100],
  ]);
});

test("同じページから始まる章の終了は開始ページ、次の開始が不明なら空", () => {
  const d = draft([ch(1, "5"), ch(2, "5"), ch(3, "")]);
  assert.deepEqual(ranges(d), [
    [5, 5],
    [5, null],
    [null, null],
  ]);
  const r = deriveDraft(d);
  assert.equal(r.unknown, 2);
  assert.equal(r.estimateSum, 2);
  assert.equal(r.reason, "");
});

test("見積はページ数 × 分/ページ。空欄は2分", () => {
  const d = draft([ch(1, "1")], { total: "10", mpp: "" });
  assert.equal(deriveDraft(d).estimateSum, 20);
  assert.equal(deriveDraft({ ...d, mpp: "3" }).estimateSum, 30);
});

test("登録できない条件", () => {
  const reason = (d: BookDraft) => deriveDraft(d).reason;
  const rowError = (d: BookDraft, i = 0) => deriveDraft(d).rows[i].error;
  assert.match(reason(draft([ch(1, "1")], { title: " " })), /書名/);
  assert.match(reason(draft([])), /1つ以上/);
  assert.match(reason(draft([ch(1, "1", { title: "" })])), /章タイトル/);
  assert.match(reason(draft([ch(1, "1")], { mpp: "61" })), /1〜60/);
  assert.match(reason(draft([ch(1, "1")], { total: "0" })), /総ページ数/);
  assert.match(rowError(draft([ch(1, "0")])), /1〜/);
  assert.match(
    rowError(draft([ch(1, "10", { end: "9", endAuto: false })])),
    /開始ページより前/,
  );
  assert.match(rowError(draft([ch(1, "101")])), /超えています/);
  assert.match(
    rowError(
      draft([ch(1, "1", { end: "40", endAuto: false }), ch(2, "30")]),
      1,
    ),
    /前の章/,
  );
  // 前の章の終了ページと同じページからは始められる
  assert.equal(
    reason(draft([ch(1, "1", { end: "30", endAuto: false }), ch(2, "30")])),
    "",
  );
});

test("開始ページ順に並べ、ページ不明の章は直前の章の後ろを保つ", () => {
  const d = draft([ch(1, ""), ch(2, "50"), ch(3, ""), ch(4, "10")]);
  assert.deepEqual(
    sortChapters(d).chapters.map((c) => c.key),
    [1, 4, 2, 3],
  );
});

test("章の追加は前の章の終了の次のページから", () => {
  const d = draft([ch(1, "1", { end: "20", endAuto: false })]);
  assert.equal(addChapter(d).chapters.at(-1)?.start, "21");
  // 終了が自動(総ページ数)の章の後ろは空にする
  const auto = addChapter(draft([ch(1, "1")]));
  assert.equal(auto.chapters.at(-1)?.start, "");
  assert.equal(deriveDraft(auto).rows[1].error, "");
  // 総ページ数を超える値は入れない
  const full = draft([ch(1, "1", { end: "100", endAuto: false })]);
  assert.equal(addChapter(full).chapters.at(-1)?.start, "");
});

test("結合は後ろの章の終了を引き継ぎ、分割は指定ページで分ける", () => {
  const d = draft([ch(1, "1"), ch(2, "30"), ch(3, "61")]);
  assert.deepEqual(ranges(mergeWithNext(d, 1)), [
    [1, 60],
    [61, 100],
  ]);
  const split = splitChapter(d, 2, 45);
  assert.deepEqual(ranges(split), [
    [1, 29],
    [30, 44],
    [45, 60],
    [61, 100],
  ]);
  assert.equal(split.chapters[2].title, "章2（続き）");
  assert.equal(splitChapter(d, 2, 30), d);
  assert.equal(mergeWithNext(d, 3), d);
});

test("登録の本文は空欄を null にし、自動の終了ページを含める", () => {
  const body = registerBody(
    draft([ch(1, "1")], { author: " ", mpp: "", total: "12" }),
  );
  assert.equal(body.author, null);
  assert.equal(body.minutes_per_page, null);
  assert.deepEqual(body.chapters, [
    { title: "章1", page_start: 1, page_end: 12 },
  ]);
});

test("数字の入力欄は全角を半角にする", () => {
  assert.equal(digits("１２a3"), "123");
});

const book: Book = {
  id: 1,
  title: "本",
  author: null,
  total_pages: 240,
  minutes_per_page: 2,
  project_id: null,
  summary: null,
  summary_generated_at: null,
  total_chapters: 8,
  done_chapters: 3,
  done_pages: 92,
};

const task = (extra: Partial<BookTask>): BookTask => ({
  id: 1,
  title: "本: 章",
  status: "next",
  estimate_minutes: 30,
  memo: null,
  scheduled_date: null,
  time_slot: null,
  page_start: 1,
  page_end: 15,
  ...extra,
});

test("進捗・見出し・残りの見積・章の状態", () => {
  assert.equal(progressText(book), "3 / 8章・92 / 240ページ");
  assert.equal(
    progressText({ ...book, total_pages: null }),
    "3 / 8章・92ページ（総ページ数 未設定）",
  );
  assert.equal(
    booksSub([book, { ...book, done_chapters: 8 }]),
    "2冊 · 読書中 1",
  );
  assert.equal(
    remainingText([
      task({ estimate_minutes: 90 }),
      task({ estimate_minutes: null }),
      task({ status: "done" }),
    ]),
    "残りの見積 約1時間30分（見積なし 1章を除く）",
  );
  assert.equal(chapterStatus(task({})), "次にやる");
  assert.equal(
    chapterStatus(task({ scheduled_date: "2026-10-16", time_slot: "morning" })),
    "10/16（金） 午前中",
  );
  assert.equal(
    chapterStatus(task({ status: "done", scheduled_date: "2026-10-11" })),
    "完了 · 10/11",
  );
  assert.equal(chapterTitle("本: はじめに", "本"), "はじめに");
  assert.equal(chapterTitle("改題した章", "本"), "改題した章");
});

const job = (status: "pending" | "running" | "failed" | "cancelled") => ({
  id: 1,
  status,
  error: null,
  started_at: null,
});

test("要約の状態は直近のジョブと保存済みの要約から決める", () => {
  const phase = (summary: string | null, status?: Parameters<typeof job>[0]) =>
    summaryPhase({ summary, summary_job: status ? job(status) : null });
  assert.equal(phase(null), "none");
  assert.equal(phase("要約"), "done");
  assert.equal(phase(null, "pending"), "queued");
  assert.equal(phase("要約", "running"), "running");
  assert.equal(phase("要約", "failed"), "failed");
  // 取り消したら、前の表示に戻る
  assert.equal(phase("要約", "cancelled"), "done");
  assert.equal(phase(null, "cancelled"), "none");
});

test("空白だけのメモは数えない", () => {
  const tasks = [null, "", " \n", "学び"].map((memo) => ({ memo }) as BookTask);
  assert.equal(memoCount(tasks), 1);
});

test("要約の失敗は種類ごとに説明する", () => {
  assert.match(summaryFailText("AIRateLimitError: x"), /利用上限/);
  assert.match(summaryFailText("AITimeoutError: x"), /時間内/);
  assert.match(summaryFailText(null), /うまく処理できませんでした/);
});

test("要約の補足には生成日時とメモの数を出す", () => {
  const at = new Date(2026, 9, 4, 9, 5).toISOString();
  assert.equal(
    summaryMeta({ summary_generated_at: at, summary_memo_count: 3 }),
    "生成 10/4 09:05 · 3章のメモから",
  );
  assert.equal(
    summaryMeta({ summary_generated_at: at, summary_memo_count: null }),
    "生成 10/4 09:05",
  );
});
