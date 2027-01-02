import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addChapter,
  addSection,
  booksSub,
  chapterStatus,
  chapterTitle,
  deriveDraft,
  draftUnit,
  groupTasks,
  digits,
  memoCount,
  mergeWithNext,
  newBookDraft,
  progressText,
  registerBody,
  remainingText,
  removeChapter,
  sectionTitle,
  sortChapters,
  splitChapter,
  switchUnit,
  updateChapter,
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
    { title: "章1", chapter_title: null, page_start: 1, page_end: 12 },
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
  has_sections: false,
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
  chapter_title: null,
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
    summaryMeta({
      summary_generated_at: at,
      summary_memo_count: 3,
      has_sections: false,
    }),
    "生成 10/4 09:05 · 3章のメモから",
  );
  assert.equal(
    summaryMeta({
      summary_generated_at: at,
      summary_memo_count: null,
      has_sections: false,
    }),
    "生成 10/4 09:05",
  );
});

// はじめに / 第1章(節3つ。後ろの2つは同じページ) / おわりに
const sectioned = () =>
  draft(
    [
      ch(1, "1"),
      ch(2, "10", {
        sections: [ch(3, ""), ch(4, "30"), ch(5, "30")],
      }),
      ch(6, "61"),
    ],
    { unit: "section" },
  );

test("節の単位: 最初の節は章の開始から、終了は次の項目の開始 − 1", () => {
  const r = deriveDraft(sectioned());
  assert.deepEqual(
    r.rows.map((x) => [x.kind, x.start, x.end]),
    [
      ["solo", 1, 9],
      ["section", 10, 29],
      ["section", 30, 30],
      ["section", 30, 60],
      ["solo", 61, 100],
    ],
  );
  // 同じページは1回だけ数える
  assert.equal(r.pageSum, 100);
  assert.equal(r.reason, "");
  assert.deepEqual(
    registerBody(sectioned()).chapters.map((c) => [c.title, c.chapter_title]),
    [
      ["章1", null],
      ["章3", "章2"],
      ["章4", "章2"],
      ["章5", "章2"],
      ["章6", null],
    ],
  );
});

test("章ごとの単位は節を保持したまま、章だけを登録する", () => {
  const d = switchUnit(sectioned(), "chapter");
  assert.deepEqual(ranges(d), [
    [1, 9],
    [10, 60],
    [61, 100],
  ]);
  assert.equal(d.chapters[1].sections?.length, 3);
  assert.equal(deriveDraft(switchUnit(d, "section")).rows.length, 5);
});

test("単位を切り替えると、その単位で編集した内容は戻る", () => {
  const d = removeChapter(updateChapter(sectioned(), 4, { title: "改" }), 5);
  assert.equal(d.dirty, true);
  const back = switchUnit(d, "chapter");
  assert.deepEqual(back.chapters, sectioned().chapters);
  assert.equal(back.dirty, false);
});

test("節の結合は同じ章の中だけ、分割は節を増やす", () => {
  const d = sectioned();
  assert.equal(mergeWithNext(d, 5), d);
  // 次の節も p.30 から始まるので、自動の終了は p.29
  assert.deepEqual(ranges(mergeWithNext(d, 3))[1], [10, 29]);
  assert.deepEqual(ranges(splitChapter(d, 3, 20)).slice(1, 3), [
    [10, 19],
    [20, 29],
  ]);
});

test("節を足すとセクションごとになり、節がなくなると章ごとに戻る", () => {
  const d = draft([ch(1, "1"), ch(2, "40", { end: "50", endAuto: false })]);
  assert.equal(draftUnit(d), "chapter");
  const added = addSection(d, 2);
  assert.equal(draftUnit(added), "section");
  // 最初の節は章と同じ範囲
  assert.deepEqual(ranges(added), [
    [1, 39],
    [40, 50],
  ]);
  assert.match(deriveDraft(added).reason, /タイトルが空/);
  const key = added.chapters[1].sections![0].key;
  assert.equal(draftUnit(removeChapter(added, key)), "chapter");
});

test("節のある章は、章のタイトルも必要", () => {
  const d = updateChapter(sectioned(), 2, { title: "", touched: true });
  assert.equal(deriveDraft(d).headErrors.size, 1);
  assert.match(deriveDraft(d).reason, /タイトルが空/);
});

test("タスクは章ごとにまとめる", () => {
  const groups = groupTasks([
    task({ id: 1 }),
    task({ id: 2, chapter_title: "第1章", title: "本: 第1章 / 節A" }),
    task({ id: 3, chapter_title: "第1章", title: "本: 第1章 / 節B" }),
    task({ id: 4 }),
  ]);
  assert.deepEqual(
    groups.map((g) => [g.no, g.chapter, g.tasks.length]),
    [
      [1, null, 1],
      [2, "第1章", 2],
      [3, null, 1],
    ],
  );
  assert.equal(sectionTitle(groups[1].tasks[0], "本"), "節A");
  assert.equal(
    progressText({ ...book, has_sections: true }),
    "3 / 8件・92 / 240ページ",
  );
});

test("章の結合と分割は、節を失わない", () => {
  const d = switchUnit(
    draft([
      ch(1, "1", { sections: [ch(2, ""), ch(3, "10")] }),
      ch(4, "20", { sections: [ch(5, ""), ch(6, "30")] }),
    ]),
    "chapter",
  );
  const starts = (x: BookDraft) =>
    deriveDraft(switchUnit({ ...x, dirty: false }, "section")).rows.map((r) => [
      r.chapter.key,
      r.draft.key,
      r.start,
    ]);
  assert.deepEqual(starts(mergeWithNext(d, 1)), [
    [1, 2, 1],
    [1, 3, 10],
    [1, 5, 20],
    [1, 6, 30],
  ]);
  assert.deepEqual(starts(splitChapter(d, 4, 25)), [
    [1, 2, 1],
    [1, 3, 10],
    [4, 5, 20],
    [10, 6, 25],
  ]);
});
