/** 本の写真の読み取りとネット検索。デザインは project/BookSheet.dc.html。 */
import type { JobStatus } from "./aiSuggest";
import {
  hasSections,
  newChapter,
  type BookDraft,
  type ChapterDraft,
} from "./reading.ts";

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_IMAGES = 12;
export const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"];

export interface TocHeading {
  title: string;
  page_start: number | null;
}

export interface TocResult {
  /** 写真の読み取りだけが返す。読めなければ null */
  title?: string | null;
  author?: string | null;
  total_pages: number | null;
  chapters: (TocHeading & { sections?: TocHeading[] })[];
  sources: string[];
  warnings: string[];
}

/** ネット検索の入力。 */
export interface TocQuery {
  title: string;
  author: string;
  isbn: string;
}

export const emptyQuery = (): TocQuery => ({
  title: "",
  author: "",
  isbn: "",
});

export interface TocJob {
  id: number;
  /** ネット検索のジョブは query を持つ */
  params?: {
    query?: {
      title: string;
      author: string | null;
      isbn: string | null;
    };
  } | null;
  status: JobStatus;
  result: TocResult | null;
  error: string | null;
  started_at: string | null;
}

/** 上限まで足せる写真と、超えて足さなかった分の知らせ。 */
export function capImages<T>(
  count: number,
  files: readonly T[],
): { added: T[]; message: string } {
  const added = files.slice(0, Math.max(0, MAX_IMAGES - count));
  const over = files.length - added.length;
  return {
    added,
    message:
      over > 0
        ? `選べるのは${MAX_IMAGES}枚までです。${over}枚は追加していません`
        : "",
  };
}

/** 読み取れない写真の理由(読み取れるなら空)。 */
export function imageError(file: {
  name: string;
  type: string;
  size: number;
}): string {
  // type が空の端末があるため、そのときは拡張子で確かめる(中身は backend が確かめる)
  const supported = file.type
    ? IMAGE_TYPES.includes(file.type)
    : /\.(jpe?g|png|webp)$/i.test(file.name);
  if (!supported)
    return "この形式は読み取れません。JPEG・PNG・WebPの画像を選んでください";
  if (file.size > MAX_IMAGE_BYTES)
    return `10MBを超えています（${sizeText(file.size)}）。小さくしてから選んでください`;
  return "";
}

export const sizeText = (bytes: number) =>
  `${(bytes / 1024 / 1024).toFixed(1)}MB`;

/** 「読み取る」の下の補足と、押せるかどうか。 */
export function photoState(
  errors: readonly string[],
  hasResult: boolean,
): { blocked: boolean; reason: string } {
  if (errors.length === 0)
    return { blocked: true, reason: "写真を1枚以上選んでください" };
  if (errors.some(Boolean))
    return { blocked: true, reason: "読み取れない写真を外すと実行できます" };
  if (errors.length > MAX_IMAGES)
    return { blocked: true, reason: `写真は${MAX_IMAGES}枚までです` };
  return {
    blocked: false,
    reason: hasResult
      ? "読み取り済み · もう一度読み取ると下の内容は置き換わります"
      : `${errors.length}枚を読み取ります`,
  };
}

/** ジョブが検索したときの入力(写真の読み取りなら null)。 */
export function jobQuery(job: TocJob | null): TocQuery | null {
  const q = job?.params?.query;
  return q
    ? { title: q.title, author: q.author ?? "", isbn: q.isbn ?? "" }
    : null;
}

/** 「調べる」の下の補足と、押せるかどうか。 */
export function searchState(
  title: string,
  hasResult: boolean,
): { blocked: boolean; reason: string } {
  if (!title.trim())
    return { blocked: true, reason: "書名を入力すると調べられます" };
  return {
    blocked: false,
    reason: hasResult
      ? "調べ済み · もう一度調べると下の内容は置き換わります"
      : "",
  };
}

/**
 * 検索の結果を入力欄に入れる。AI は書名・著者を返さないので、検索に使った値を入れる。
 * 別の本を調べ直したときは、前の本の著者を残さない。
 */
export function applySearchResult(
  draft: BookDraft,
  result: TocResult,
  query: TocQuery,
): BookDraft {
  // 書名が空なら、手で入れた著者として残す
  const sameBook = !draft.title || draft.title === query.title;
  const author = query.author || (sameBook ? draft.author : "");
  // 検索条件の値は手で入力した値として扱う
  return {
    ...applyTocResult(draft, result),
    title: query.title,
    author,
    aiTitle: undefined,
    aiAuthor: undefined,
  };
}

/** 書名・著者。手で入れた値は残し、空欄と前の読み取りで入れた欄だけを置き換える。 */
function readField(
  current: string,
  previous: string | undefined,
  read: string | null | undefined,
): { value: string; ai: string | undefined } {
  const typed = current === previous ? "" : current;
  return typed
    ? { value: typed, ai: undefined }
    : { value: read ?? "", ai: read ?? undefined };
}

/**
 * 読み取った案を入力欄に入れる。手で入れた書名・著者は残し、章は置き換える
 * (章が読めなかった場合は変えない)。
 */
export function applyTocResult(draft: BookDraft, result: TocResult): BookDraft {
  let key = draft.nextKey;
  const heading = (title: string, page: number | null): ChapterDraft => ({
    ...newChapter(key++, page === null ? "" : String(page)),
    title,
  });
  const chapters = result.chapters.map((c) => {
    const first = c.sections?.[0];
    const chapter = heading(c.title, c.page_start ?? first?.page_start ?? null);
    if (!c.sections?.length) return chapter;
    // 最初の節の開始ページは章の開始ページを使うので持たない
    return {
      ...chapter,
      sections: c.sections.map((s, i) =>
        heading(s.title, i === 0 ? null : s.page_start),
      ),
    };
  });
  const aiTotal =
    result.total_pages === null ? undefined : String(result.total_pages);
  // 手で入れた値は残し、前の読み取りで入れた値は引き継がない
  const typed = draft.total === draft.aiTotal ? "" : draft.total;
  const title = readField(draft.title, draft.aiTitle, result.title);
  const author = readField(draft.author, draft.aiAuthor, result.author);
  // 章が読めなかったときは章を残すので、その終了ページに使う総ページ数も消さない
  const keepTotal = chapters.length === 0 && aiTotal === undefined;
  const book = {
    ...draft,
    title: title.value,
    aiTitle: title.ai,
    author: author.value,
    aiAuthor: author.ai,
    total: keepTotal ? draft.total : (aiTotal ?? typed),
    aiTotal: keepTotal ? draft.aiTotal : aiTotal,
  };
  if (chapters.length === 0) return book;
  return {
    ...book,
    chapters,
    nextKey: key,
    unit: hasSections(chapters) ? "section" : "chapter",
    dirty: false,
    snapshot: null,
  };
}

/** ジョブの error(例外名: メッセージ)から、失敗の表示を決める。 */
export function failText(
  error: string | null,
  search = false,
): {
  title: string;
  text: string;
} {
  const e = error ?? "";
  if (e.startsWith("AIRateLimitError"))
    return {
      title: "AIの利用上限に達しました",
      text: "しばらく時間をおいてから再実行してください。手入力ならすぐに登録できます。",
    };
  if (e.startsWith("AITimeoutError"))
    return {
      title: "時間内に終わりませんでした",
      text: search
        ? "混み合っているか、調べるのに時間がかかりすぎた可能性があります。もう一度調べるか、手入力で登録してください。"
        : "混み合っているか、写真が多すぎた可能性があります。もう一度実行するか、手入力で登録してください。",
    };
  if (e.startsWith("TocNotFoundError"))
    return {
      title: search
        ? "目次が見つかりませんでした"
        : "本の情報が読み取れませんでした",
      text: search
        ? "この書名では目次を見つけられませんでした。著者やISBNを足して調べ直すか、手入力で登録してください。"
        : "表紙・裏表紙・目次が写っているか確認してください。ページの一部だけでも読み取れることがあります。",
    };
  return {
    title: "うまく処理できませんでした",
    text: "通信状態を確認して、もう一度実行してください。",
  };
}

/** 経過時間(m:ss)。 */
export function elapsedText(startedAt: string | null, now: number): string {
  const s = startedAt
    ? Math.max(0, Math.floor((now - Date.parse(startedAt)) / 1000))
    : 0;
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
