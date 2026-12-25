/** 目次の写真の読み取り。デザインは project/feature/issue-248-book-sheet.dc.html。 */
import type { JobStatus } from "./aiSuggest";
import { newChapter, type BookDraft } from "./reading.ts";

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_IMAGES = 10;
export const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"];

export interface TocResult {
  total_pages: number | null;
  chapters: { title: string; page_start: number | null }[];
  sources: string[];
  warnings: string[];
}

export interface TocJob {
  id: number;
  status: JobStatus;
  result: TocResult | null;
  error: string | null;
  started_at: string | null;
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

/** 読み取った案を入力欄に入れる。書名・著者などの入力は残し、章は置き換える。 */
export function applyTocResult(draft: BookDraft, result: TocResult): BookDraft {
  let key = draft.nextKey;
  const chapters = result.chapters.map((c) => ({
    ...newChapter(key++, c.page_start === null ? "" : String(c.page_start)),
    title: c.title,
  }));
  const aiTotal =
    result.total_pages === null ? undefined : String(result.total_pages);
  // 手で入れた値は残し、前の読み取りで入れた値は引き継がない
  const typed = draft.total === draft.aiTotal ? "" : draft.total;
  return {
    ...draft,
    total: aiTotal ?? typed,
    aiTotal,
    chapters,
    nextKey: key,
  };
}

/** ジョブの error(例外名: メッセージ)から、失敗の表示を決める。 */
export function failText(error: string | null): {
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
      text: "混み合っているか、写真が多すぎた可能性があります。もう一度実行するか、手入力で登録してください。",
    };
  if (e.startsWith("TocNotFoundError"))
    return {
      title: "目次が見つかりませんでした",
      text: "写真に目次のページが写っているか確認してください。ページの一部だけでも読み取れることがあります。",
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
