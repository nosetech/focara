/** 読書(本と章の子タスク)の型と計算。デザインは project/Focara 読書画面.dc.html と project/BookSheet.dc.html。 */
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
  /** 節の単位で登録した本。件数は「章」ではなく「件」で表す */
  has_sections: boolean;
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
  /** 節のタスクが属する章の名前。章の単位のタスクは null */
  chapter_title: string | null;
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

/** 件数の単位。節のある本は、章ではなくタスクの数を数える。 */
export const countUnit = (b: Pick<Book, "has_sections">) =>
  b.has_sections ? "件" : "章";

export function progressText(b: Book): string {
  const pages = b.total_pages
    ? `${b.done_pages} / ${b.total_pages}ページ`
    : `${b.done_pages}ページ（総ページ数 未設定）`;
  return `${b.done_chapters} / ${b.total_chapters}${countUnit(b)}・${pages}`;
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
  const unit = tasks.some((t) => t.chapter_title) ? "件" : "章";
  return `残りの見積 ${sum ? `約${formatEstimate(sum)}` : "—"}${
    unknown ? `（見積なし ${unknown}${unit}を除く）` : ""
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

/** 節の行のタイトル。「書名: 章タイトル / 節タイトル」から節タイトルを取り出す。 */
export function sectionTitle(t: BookTask, bookTitle: string): string {
  const name = chapterTitle(t.title, bookTitle);
  const prefix = `${t.chapter_title} / `;
  return t.chapter_title && name.startsWith(prefix)
    ? name.slice(prefix.length)
    : name;
}

export interface TaskGroup {
  /** 章の通し番号(1 始まり) */
  no: number;
  /** 節のある章の名前。章のまま1件のタスクは null */
  chapter: string | null;
  tasks: BookTask[];
}

/** 読む順のタスクを章ごとにまとめる。 */
export function groupTasks(tasks: readonly BookTask[]): TaskGroup[] {
  const groups: TaskGroup[] = [];
  for (const t of tasks) {
    const last = groups.at(-1);
    if (t.chapter_title && last?.chapter === t.chapter_title)
      last.tasks.push(t);
    else
      groups.push({
        no: groups.length + 1,
        chapter: t.chapter_title,
        tasks: [t],
      });
  }
  return groups;
}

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
  b: Pick<
    BookDetail,
    "summary_generated_at" | "summary_memo_count" | "has_sections"
  >,
) =>
  [
    `生成 ${summaryDate(b.summary_generated_at)}`,
    b.summary_memo_count
      ? `${b.summary_memo_count}${countUnit(b)}のメモから`
      : "",
  ]
    .filter(Boolean)
    .join(" · ");

/* ---- 登録・確認シート ---- */

/** 登録の単位(章ごと / セクションごと) */
export type Unit = "chapter" | "section";

/** 章、または節の入力。 */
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
  /** 章の節。章ごとの単位でも保持する */
  sections?: ChapterDraft[];
}

export interface BookDraft {
  title: string;
  author: string;
  /** 写真の読み取りで入れた書名・著者(次の読み取りで置き換える) */
  aiTitle?: string;
  aiAuthor?: string;
  total: string;
  /** 写真の読み取りで入れた総ページ数(次の読み取りで分からなければ消す) */
  aiTotal?: string;
  mpp: string;
  projectId: number | null;
  chapters: ChapterDraft[];
  nextKey: number;
  unit: Unit;
  /** 今の単位に切り替えてから章・節を編集したか */
  dirty: boolean;
  /** 編集する前の章。単位を切り替えるときに戻す */
  snapshot: ChapterDraft[] | null;
}

export const hasSections = (chapters: readonly ChapterDraft[]) =>
  chapters.some((c) => c.sections?.length);

/** 画面と登録に使う単位。節がなければ章ごと。 */
export const draftUnit = (d: BookDraft): Unit =>
  hasSections(d.chapters) ? d.unit : "chapter";

/** 章・節の編集を反映する。単位を切り替えるときに戻せるよう、編集前を残す。 */
const edit = (draft: BookDraft, chapters: ChapterDraft[]): BookDraft => ({
  ...draft,
  chapters,
  dirty: true,
  snapshot: draft.dirty ? draft.snapshot : draft.chapters,
});

/** 単位を切り替える。今の単位で編集した内容は取り消す(呼ぶ前に確認する)。 */
export const switchUnit = (draft: BookDraft, unit: Unit): BookDraft => ({
  ...draft,
  unit,
  chapters: draft.dirty && draft.snapshot ? draft.snapshot : draft.chapters,
  dirty: false,
  snapshot: null,
});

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
  unit: "chapter",
  dirty: false,
  snapshot: null,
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

/** 子タスク1件になる項目。 */
export interface Item {
  /** 節の単位の最初の節は、開始ページが章の開始ページになる */
  draft: ChapterDraft;
  /** chapter: 章ごと / section: 節 / solo: 節の単位の、節のない章 */
  kind: "chapter" | "section" | "solo";
  chapter: ChapterDraft;
  /** 章の最初の節 */
  first: boolean;
  /** 結合できる次の項目がない(章の最後の節、最後の章) */
  last: boolean;
}

export function draftItems(draft: BookDraft): Item[] {
  const unit = draftUnit(draft);
  return draft.chapters.flatMap((c, i): Item[] => {
    if (unit === "chapter")
      return [
        {
          draft: c,
          kind: "chapter",
          chapter: c,
          first: false,
          last: i === draft.chapters.length - 1,
        },
      ];
    if (!c.sections?.length)
      return [{ draft: c, kind: "solo", chapter: c, first: false, last: true }];
    return c.sections.map((s, j) => ({
      draft: j === 0 ? { ...s, start: c.start } : s,
      kind: "section",
      chapter: c,
      first: j === 0,
      last: j === c.sections!.length - 1,
    }));
  });
}

export interface ChapterRow extends Item {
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
  /** 見積が出ない項目の数 */
  unknown: number;
  /** 節のある章の見出しのエラー(章の key ごと) */
  headErrors: Map<number, string>;
  /** 登録できない理由(登録できるなら空) */
  reason: string;
}

/** 終了ページの初期値: 次の項目の開始ページ − 1(開始より前にはしない)、最後の項目は総ページ数。 */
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

/** ページ数の合計。複数の項目が含むページは1回だけ数える(backend の進捗と同じ)。 */
function unionPages(rows: readonly ChapterRow[]): number {
  const ranges = rows
    .filter((r) => r.pages !== null)
    .map((r) => [r.start!, r.end!])
    .sort((a, b) => a[0] - b[0]);
  let sum = 0;
  let counted = 0;
  for (const [start, end] of ranges) {
    sum += Math.max(0, end - Math.max(start - 1, counted));
    counted = Math.max(counted, end);
  }
  return sum;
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

  const items = draftItems(draft);
  const drafts = items.map((x) => x.draft);
  const unit = draftUnit(draft);
  // 直前までの章の、分かっている最後のページ(backend の確認と同じ)
  let last = 0;
  const rows = items.map((item, i): ChapterRow => {
    const c = item.draft;
    const start = toNumber(c.start);
    const end = effectiveEnd(drafts, i, total);
    let error = "";
    let errorField: ChapterRow["errorField"] = null;
    const fail = (msg: string, field: ChapterRow["errorField"]) => {
      error = msg;
      errorField = field;
    };
    const first = start ?? end;
    if (!c.title.trim() && c.touched)
      fail(
        item.kind === "section"
          ? "節タイトルを入力してください"
          : "章タイトルを入力してください",
        "title",
      );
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
        `前の${unit === "section" ? "項目" : "章"}（p.${last}まで）より前から始まっています`,
        start !== null ? "start" : "end",
      );
    for (const p of [start, end])
      if (p !== null && inRange(p, MAX_PAGE)) last = Math.max(last, p);
    const pages =
      !error && start !== null && end !== null ? end - start + 1 : null;
    return {
      ...item,
      start,
      end,
      auto: c.endAuto && end !== null,
      pages,
      estimate: pages === null ? null : pages * minutesPerPage,
      error,
      errorField,
    };
  });

  const heads =
    unit === "section" ? draft.chapters.filter((c) => c.sections?.length) : [];
  const headErrors = new Map(
    heads
      .filter((c) => !c.title.trim() && c.touched)
      .map((c) => [c.key, "章タイトルを入力してください"]),
  );
  const noun = unit === "section" ? "行" : "章";

  const reason = !draft.title.trim()
    ? "書名を入力すると登録できます"
    : totalError || mppError
      ? totalError || mppError
      : rows.length === 0
        ? "章を1つ以上入れてください"
        : rows.length > MAX_CHAPTERS
          ? `${unit === "section" ? "タスク" : "章"}は${MAX_CHAPTERS}件までです`
          : rows.some((r) => r.error)
            ? `エラーのある${noun}を直すと登録できます`
            : [...rows.map((r) => r.draft), ...heads].some(
                  (c) => !c.title.trim(),
                )
              ? unit === "section"
                ? "タイトルが空の行があります"
                : "章タイトルが空の章があります"
              : "";

  return {
    rows,
    totalError,
    mppError,
    minutesPerPage,
    pageSum: unionPages(rows),
    estimateSum: rows.reduce((a, r) => a + (r.estimate ?? 0), 0),
    unknown: rows.filter((r) => r.estimate === null).length,
    headErrors,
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
      chapter_title: r.kind === "section" ? r.chapter.title.trim() : null,
      page_start: r.start,
      page_end: r.end,
    })),
  };
}

/** key の章・節を含む並びを fn で置き換える。 */
function mapSiblings(
  chapters: ChapterDraft[],
  key: number,
  fn: (list: ChapterDraft[], i: number) => ChapterDraft[],
): ChapterDraft[] {
  const i = chapters.findIndex((c) => c.key === key);
  if (i >= 0) return fn(chapters, i);
  return chapters.map((c) => {
    const j = c.sections?.findIndex((s) => s.key === key) ?? -1;
    return j < 0 ? c : { ...c, sections: fn(c.sections!, j) };
  });
}

export const updateChapter = (
  draft: BookDraft,
  key: number,
  patch: Partial<ChapterDraft>,
): BookDraft =>
  edit(
    draft,
    mapSiblings(draft.chapters, key, (list, i) =>
      list.map((c, j) => (j === i ? { ...c, ...patch } : c)),
    ),
  );

/** 開始ページ順に並べる。ページが分からないものは、直前の後ろの位置を保つ。 */
function byStart(list: readonly ChapterDraft[]): ChapterDraft[] {
  const head: ChapterDraft[] = [];
  const groups: { page: number; items: ChapterDraft[] }[] = [];
  for (const c of list) {
    const page = toNumber(c.start);
    if (page !== null) groups.push({ page, items: [c] });
    else if (groups.length) groups[groups.length - 1].items.push(c);
    else head.push(c);
  }
  groups.sort((a, b) => a.page - b.page);
  return [...head, ...groups.flatMap((g) => g.items)];
}

export const sortChapters = (draft: BookDraft): BookDraft => ({
  ...draft,
  chapters: byStart(draft.chapters),
});

/** 章の節を開始ページ順に並べる。最初の節は章の開始ページから始まるので動かさない。 */
export const sortSections = (draft: BookDraft, chapter: number): BookDraft => ({
  ...draft,
  chapters: draft.chapters.map((c) => {
    if (c.key !== chapter || !c.sections) return c;
    const [first, ...rest] = c.sections;
    return { ...c, sections: [first, ...byStart(rest)] };
  }),
});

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
    ...edit(draft, [...draft.chapters, newChapter(draft.nextKey, start)]),
    nextKey: draft.nextKey + 1,
  };
}

/** 章に節を足す。章ごとの単位からは、セクションごとに切り替える。 */
export function addSection(draft: BookDraft, chapter: number): BookDraft {
  const target = draft.chapters.find((c) => c.key === chapter);
  if (!target) return draft;
  const switching = draftUnit(draft) === "chapter";
  const sections = target.sections ?? [];
  let added = newChapter(draft.nextKey);
  if (sections.length === 0) {
    // 最初の節は章と同じ範囲にする
    added = { ...added, end: target.end, endAuto: target.endAuto };
  } else {
    const end = deriveDraft({ ...draft, unit: "section" })
      .rows.filter((r) => r.chapter.key === chapter)
      .at(-1)?.end;
    added = { ...added, start: end ? String(end) : "" };
  }
  const chapters = draft.chapters.map((c) =>
    c.key === chapter ? { ...c, sections: [...sections, added] } : c,
  );
  const next = switching
    ? {
        ...draft,
        unit: "section" as const,
        chapters,
        dirty: false,
        snapshot: null,
      }
    : edit(draft, chapters);
  return { ...next, nextKey: draft.nextKey + 1 };
}

export const removeChapter = (draft: BookDraft, key: number): BookDraft =>
  edit(
    draft,
    mapSiblings(draft.chapters, key, (list, i) =>
      list.filter((_, j) => j !== i),
    ),
  );

/** 次の章(節は同じ章の次の節)と結合する。タイトルと開始ページは前、終了ページは後ろを引き継ぐ。 */
export function mergeWithNext(draft: BookDraft, key: number): BookDraft {
  let merged = false;
  const chapters = mapSiblings(draft.chapters, key, (list, i) => {
    const next = list[i + 1];
    if (!next) return list;
    merged = true;
    const joined = { ...list[i], end: next.end, endAuto: next.endAuto };
    // 章の結合では両方の節を残す。後ろの章の最初の節は、その章の開始ページを持たせる
    const sections = [
      ...(joined.sections ?? []),
      ...(next.sections ?? []).map((s, k) =>
        k === 0 ? { ...s, start: next.start } : s,
      ),
    ];
    if (sections.length) joined.sections = sections;
    return list.flatMap((c, j) =>
      j === i ? [joined] : j === i + 1 ? [] : [c],
    );
  });
  return merged ? edit(draft, chapters) : draft;
}

/** 分割できるページの範囲(開始 + 1 〜 終了)。分割できない章は null。 */
export const splitRange = (row: ChapterRow) =>
  row.start !== null && row.end !== null && row.end > row.start
    ? { min: row.start + 1, max: row.end }
    : null;

/** page から後ろを新しい章(節は新しい節)にする。 */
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
  const chapters = mapSiblings(draft.chapters, key, (list, i) => {
    const former = { ...list[i], end: String(page - 1), endAuto: false };
    const latter = { ...added };
    if (former.sections) {
      // 節は開始ページで分ける(分からない節は直前の節と同じ側。最初の節は前の章)
      let moved = false;
      const keep: ChapterDraft[] = [];
      const move: ChapterDraft[] = [];
      former.sections.forEach((s, k) => {
        const start = k === 0 ? null : toNumber(s.start);
        if (start !== null) moved = start >= page;
        (moved ? move : keep).push(s);
      });
      former.sections = keep;
      if (move.length) latter.sections = move;
    }
    return list.flatMap((x, j) => (j === i ? [former, latter] : [x]));
  });
  return { ...edit(draft, chapters), nextKey: draft.nextKey + 1 };
}
