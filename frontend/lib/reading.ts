/** 読書(本と章の子タスク)の型と計算。デザインは project/feature/issue-248-*.dc.html。 */
import { slotName } from "./habits.ts";
import { formatEstimate } from "./inbox.ts";
import type { TimeSlot } from "./run.ts";

export interface Book {
  id: number;
  title: string;
  author: string | null;
  total_pages: number | null;
  minutes_per_page: number;
  project_id: number | null;
  summary: string | null;
  summary_generated_at: string | null;
  total_chapters: number;
  done_chapters: number;
  done_pages: number;
}

export interface BookTask {
  id: number;
  title: string;
  status: string;
  estimate_minutes: number | null;
  memo: string | null;
  scheduled_date: string | null;
  time_slot: TimeSlot | null;
  page_start: number | null;
  page_end: number | null;
}

export interface SummaryJob {
  id: number;
  status: "pending" | "running" | "succeeded" | "failed" | "cancelled";
  error: string | null;
  started_at: string | null;
}

export interface BookDetail extends Book {
  tasks: BookTask[];
  summary_job: SummaryJob | null;
  summary_memo_count: number | null;
}

export const DEFAULT_MINUTES_PER_PAGE = 2;
export const MAX_MINUTES_PER_PAGE = 60;
export const MAX_PAGE = 100_000;
export const MAX_CHAPTERS = 500;

export const isFinished = (b: Book) =>
  b.total_chapters > 0 && b.done_chapters === b.total_chapters;

export const chapterRatio = (b: Book) =>
  b.total_chapters ? Math.round((b.done_chapters / b.total_chapters) * 100) : 0;

export function progressText(b: Book): string {
  const pages = b.total_pages
    ? `${b.done_pages} / ${b.total_pages}ページ`
    : `${b.done_pages}ページ（総ページ数 未設定）`;
  return `${b.done_chapters} / ${b.total_chapters}章・${pages}`;
}

/** 見出しの補足。「読書中」は読了していない本の数。 */
export const booksSub = (books: readonly Book[]) =>
  books.length
    ? `${books.length}冊 · 読書中 ${books.filter((b) => !isFinished(b)).length}`
    : "";

export function remainingText(tasks: readonly BookTask[]): string {
  if (tasks.length === 0) return "章のタスクはありません";
  const rest = tasks.filter((t) => t.status !== "done");
  if (rest.length === 0) return "すべての章を読み終えました";
  const sum = rest.reduce((a, t) => a + (t.estimate_minutes ?? 0), 0);
  const unknown = rest.filter((t) => !t.estimate_minutes).length;
  return `残りの見積 ${sum ? `約${formatEstimate(sum)}` : "—"}${
    unknown ? `（見積なし ${unknown}章を除く）` : ""
  }`;
}

const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];
const STATUS_NAMES: Record<string, string> = {
  inbox: "inbox",
  next: "次にやる",
  someday: "いつか",
  waiting: "条件待ち",
};

/** 章の状態の表示。日付があれば予定日と枠、完了は「完了 · M/D」。 */
export function chapterStatus(t: BookTask): string {
  const d = t.scheduled_date ? new Date(`${t.scheduled_date}T00:00:00`) : null;
  const md = d ? `${d.getMonth() + 1}/${d.getDate()}` : "";
  if (t.status === "done") return md ? `完了 · ${md}` : "完了";
  if (d) {
    const slot = t.time_slot ? ` ${slotName(t.time_slot)}` : "";
    return `${md}（${WEEKDAYS[d.getDay()]}）${slot}`;
  }
  return STATUS_NAMES[t.status] ?? t.status;
}

export const pageRange = (start: number | null, end: number | null) =>
  start && end ? `p.${start}–${end}` : "ページ未設定";

/** 章タイトル。子タスクのタイトル「書名: 章タイトル」から書名を外す(編集されていればそのまま)。 */
export const chapterTitle = (taskTitle: string, bookTitle: string) =>
  taskTitle.startsWith(`${bookTitle}: `)
    ? taskTitle.slice(bookTitle.length + 2)
    : taskTitle;

/** メモの先頭の抜粋用に、Markdown の記号を外して1行にする。 */
export const plainMemo = (md: string) =>
  md
    .split("\n")
    .map((l) =>
      l
        .replace(/^\s*(#{1,6}\s+|[-*+]\s+(\[[ xX]\]\s+)?|\d+[.)]\s+|>\s?)/, "")
        .replace(/\*\*|__|\*|`/g, "")
        .trim(),
    )
    .filter(Boolean)
    .join(" / ");

/* ---- 要約 ---- */

export type SummaryPhase = "none" | "queued" | "running" | "done" | "failed";

export function summaryPhase(
  b: Pick<BookDetail, "summary" | "summary_job">,
): SummaryPhase {
  const status = b.summary_job?.status;
  if (status === "pending") return "queued";
  if (status === "running") return "running";
  if (status === "failed") return "failed";
  // キャンセルは、取り消す前の状態に戻す
  return b.summary ? "done" : "none";
}

export const memoCount = (tasks: readonly BookTask[]) =>
  tasks.filter((t) => t.memo?.trim()).length;

export function summaryFailText(error: string | null): string {
  if (error?.startsWith("AIRateLimitError"))
    return "AIの利用上限に達しました。しばらく時間をおいてから再試行してください。";
  if (error?.startsWith("AITimeoutError"))
    return "時間内に終わりませんでした。混み合っている可能性があります。もう一度お試しください。";
  return "うまく処理できませんでした。もう一度お試しください。";
}

/** 生成日時 "M/D HH:mm"(端末の時刻) */
export function summaryDate(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export const summaryMeta = (
  b: Pick<BookDetail, "summary_generated_at" | "summary_memo_count">,
) =>
  [
    `生成 ${summaryDate(b.summary_generated_at)}`,
    b.summary_memo_count ? `${b.summary_memo_count}章のメモから` : "",
  ]
    .filter(Boolean)
    .join(" · ");

/* ---- 登録・確認シート ---- */

export interface ChapterDraft {
  key: number;
  title: string;
  /** 入力中の文字列(空は未入力) */
  start: string;
  end: string;
  /** true の間は、終了ページを次の章・総ページ数から自動で入れる */
  endAuto: boolean;
  /** タイトルを一度でも編集したか(空のエラーを出す条件) */
  touched?: boolean;
}

export interface BookDraft {
  title: string;
  author: string;
  total: string;
  /** 写真の読み取りで入れた総ページ数(次の読み取りで分からなければ消す) */
  aiTotal?: string;
  mpp: string;
  projectId: number | null;
  chapters: ChapterDraft[];
  nextKey: number;
}

export const newChapter = (key: number, start = ""): ChapterDraft => ({
  key,
  title: "",
  start,
  end: "",
  endAuto: true,
});

export const newBookDraft = (): BookDraft => ({
  title: "",
  author: "",
  total: "",
  mpp: String(DEFAULT_MINUTES_PER_PAGE),
  projectId: null,
  chapters: [newChapter(1, "1")],
  nextKey: 2,
});

const halfWidth = (v: string) =>
  v.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));

/** 数字の入力欄に残す文字(全角数字は半角にする) */
export const digits = (v: string) => halfWidth(v).replace(/[^0-9]/g, "");

/** 空欄は null。 */
export const toNumber = (v: string): number | null =>
  v.trim() === "" ? null : Number(halfWidth(v.trim()));

const inRange = (n: number | null, max: number) =>
  n === null || (Number.isInteger(n) && n >= 1 && n <= max);

export interface ChapterRow {
  draft: ChapterDraft;
  start: number | null;
  end: number | null;
  /** 終了ページが自動で入っている */
  auto: boolean;
  pages: number | null;
  estimate: number | null;
  error: string;
  errorField: "title" | "start" | "end" | null;
}

export interface DraftResult {
  rows: ChapterRow[];
  totalError: string;
  mppError: string;
  minutesPerPage: number;
  pageSum: number;
  estimateSum: number;
  /** 見積が出ない章の数 */
  unknown: number;
  /** 登録できない理由(登録できるなら空) */
  reason: string;
}

/** 終了ページの初期値: 次の章の開始ページ − 1(開始より前にはしない)、最後の章は総ページ数。 */
function effectiveEnd(
  chapters: readonly ChapterDraft[],
  i: number,
  total: number | null,
): number | null {
  const c = chapters[i];
  if (!c.endAuto) return toNumber(c.end);
  const start = toNumber(c.start);
  if (start === null) return null;
  const next = chapters[i + 1];
  if (!next) return total !== null && total >= start ? total : null;
  const nextStart = toNumber(next.start);
  return nextStart === null ? null : Math.max(start, nextStart - 1);
}

export function deriveDraft(draft: BookDraft): DraftResult {
  const rawTotal = toNumber(draft.total);
  const totalError = inRange(rawTotal, MAX_PAGE)
    ? ""
    : `総ページ数は 1〜${MAX_PAGE} で入力してください`;
  const total = totalError ? null : rawTotal;
  const rawMpp = toNumber(draft.mpp);
  const mppError = inRange(rawMpp, MAX_MINUTES_PER_PAGE)
    ? ""
    : `1ページあたりは 1〜${MAX_MINUTES_PER_PAGE}分で入力してください`;
  const minutesPerPage =
    !mppError && rawMpp !== null ? rawMpp : DEFAULT_MINUTES_PER_PAGE;

  // 直前までの章の、分かっている最後のページ(backend の確認と同じ)
  let last = 0;
  const rows = draft.chapters.map((c, i): ChapterRow => {
    const start = toNumber(c.start);
    const end = effectiveEnd(draft.chapters, i, total);
    let error = "";
    let errorField: ChapterRow["errorField"] = null;
    const fail = (msg: string, field: ChapterRow["errorField"]) => {
      error = msg;
      errorField = field;
    };
    const first = start ?? end;
    if (!c.title.trim() && c.touched)
      fail("章タイトルを入力してください", "title");
    else if (!inRange(start, MAX_PAGE))
      fail(`ページは 1〜${MAX_PAGE} で入力してください`, "start");
    else if (!inRange(end, MAX_PAGE))
      fail(`ページは 1〜${MAX_PAGE} で入力してください`, "end");
    else if (start !== null && end !== null && end < start)
      fail("終了ページが開始ページより前です", "end");
    else if (total !== null && start !== null && start > total)
      fail(`総ページ数（${total}）を超えています`, "start");
    else if (total !== null && end !== null && end > total)
      fail(`総ページ数（${total}）を超えています`, "end");
    else if (first !== null && first < last)
      fail(
        `前の章（p.${last}まで）より前から始まっています`,
        start !== null ? "start" : "end",
      );
    for (const p of [start, end])
      if (p !== null && inRange(p, MAX_PAGE)) last = Math.max(last, p);
    const pages =
      !error && start !== null && end !== null ? end - start + 1 : null;
    return {
      draft: c,
      start,
      end,
      auto: c.endAuto && end !== null,
      pages,
      estimate: pages === null ? null : pages * minutesPerPage,
      error,
      errorField,
    };
  });

  const reason = !draft.title.trim()
    ? "書名を入力すると登録できます"
    : totalError || mppError
      ? totalError || mppError
      : rows.length === 0
        ? "章を1つ以上入れてください"
        : rows.length > MAX_CHAPTERS
          ? `章は${MAX_CHAPTERS}件までです`
          : rows.some((r) => r.error)
            ? "エラーのある章を直すと登録できます"
            : rows.some((r) => !r.draft.title.trim())
              ? "章タイトルが空の章があります"
              : "";

  return {
    rows,
    totalError,
    mppError,
    minutesPerPage,
    pageSum: rows.reduce((a, r) => a + (r.pages ?? 0), 0),
    estimateSum: rows.reduce((a, r) => a + (r.estimate ?? 0), 0),
    unknown: rows.filter((r) => r.estimate === null).length,
    reason,
  };
}

/** POST /api/books の本文。 */
export function registerBody(draft: BookDraft) {
  const { rows } = deriveDraft(draft);
  return {
    title: draft.title.trim(),
    author: draft.author.trim() || null,
    total_pages: toNumber(draft.total),
    minutes_per_page: toNumber(draft.mpp),
    project_id: draft.projectId,
    chapters: rows.map((r) => ({
      title: r.draft.title.trim(),
      page_start: r.start,
      page_end: r.end,
    })),
  };
}

export const updateChapter = (
  draft: BookDraft,
  key: number,
  patch: Partial<ChapterDraft>,
): BookDraft => ({
  ...draft,
  chapters: draft.chapters.map((c) => (c.key === key ? { ...c, ...patch } : c)),
});

/** 開始ページ順に並べる。ページが分からない章は、直前の章の後ろの位置を保つ。 */
export function sortChapters(draft: BookDraft): BookDraft {
  const head: ChapterDraft[] = [];
  const groups: { page: number; items: ChapterDraft[] }[] = [];
  for (const c of draft.chapters) {
    const page = toNumber(c.start);
    if (page !== null) groups.push({ page, items: [c] });
    else if (groups.length) groups[groups.length - 1].items.push(c);
    else head.push(c);
  }
  groups.sort((a, b) => a.page - b.page);
  return { ...draft, chapters: [...head, ...groups.flatMap((g) => g.items)] };
}

/** 開始ページは、前の章の終了を手入力しているときだけ「終了 + 1」を入れる。 */
export function addChapter(draft: BookDraft): BookDraft {
  const { rows } = deriveDraft(draft);
  const last = rows.at(-1);
  const total = toNumber(draft.total);
  // 自動の終了は総ページ数まで伸びているので、その次は指せない
  const next =
    last && !last.draft.endAuto && last.end !== null ? last.end + 1 : null;
  const start =
    next !== null && (total === null || next <= total) ? String(next) : "";
  return {
    ...draft,
    chapters: [...draft.chapters, newChapter(draft.nextKey, start)],
    nextKey: draft.nextKey + 1,
  };
}

export const removeChapter = (draft: BookDraft, key: number): BookDraft => ({
  ...draft,
  chapters: draft.chapters.filter((c) => c.key !== key),
});

/** 次の章と結合する。タイトルと開始ページは前の章、終了ページは後ろの章を引き継ぐ。 */
export function mergeWithNext(draft: BookDraft, key: number): BookDraft {
  const i = draft.chapters.findIndex((c) => c.key === key);
  const next = draft.chapters[i + 1];
  if (i < 0 || !next) return draft;
  const merged = {
    ...draft.chapters[i],
    end: next.end,
    endAuto: next.endAuto,
  };
  return {
    ...draft,
    chapters: draft.chapters.flatMap((c, j) =>
      j === i ? [merged] : j === i + 1 ? [] : [c],
    ),
  };
}

/** 分割できるページの範囲(開始 + 1 〜 終了)。分割できない章は null。 */
export const splitRange = (row: ChapterRow) =>
  row.start !== null && row.end !== null && row.end > row.start
    ? { min: row.start + 1, max: row.end }
    : null;

/** page から後ろを新しい章にする。 */
export function splitChapter(
  draft: BookDraft,
  key: number,
  page: number,
): BookDraft {
  const row = deriveDraft(draft).rows.find((r) => r.draft.key === key);
  const range = row && splitRange(row);
  if (!row || !range || page < range.min || page > range.max) return draft;
  const c = row.draft;
  const added: ChapterDraft = {
    key: draft.nextKey,
    title: c.title ? `${c.title}（続き）` : "",
    start: String(page),
    end: c.endAuto ? "" : c.end,
    endAuto: c.endAuto,
  };
  return {
    ...draft,
    chapters: draft.chapters.flatMap((x) =>
      x.key === key
        ? [{ ...x, end: String(page - 1), endAuto: false }, added]
        : [x],
    ),
    nextKey: draft.nextKey + 1,
  };
}
