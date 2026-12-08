// 休日(祝日・独自休日)の一覧の整形と判定。API呼び出しは画面側で行う。

export type HolidayKind = "national" | "custom";

export interface Holiday {
  id: number;
  /** YYYY-MM-DD */
  date: string;
  name: string;
  kind: HolidayKind;
}

export interface ImportResult {
  added: number;
  updated: number;
  unchanged: number;
}

export interface ImportLineError {
  line: number;
  message: string;
}

export const KIND_LABEL: Record<HolidayKind, string> = {
  national: "祝日",
  custom: "独自",
};

/** 内閣府「国民の祝日」CSVの配布元 */
export const CAO_CSV_URL =
  "https://www8.cao.go.jp/chosei/shukujitsu/syukujitsu.csv";

/** 取り込みエラーの表示件数の上限(超えた分は件数だけ出す) */
export const MAX_SHOWN_ERRORS = 5;

const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];

/** "YYYY-MM-DD" をローカル日付として読む(UTCとして読むと日付がずれるため) */
export function parseYmd(ymd: string): Date {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(y, m - 1, d);
}

export function toYmd(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** 一覧の日付表示。例: "1月12日（月）" */
export function formatHolidayDate(ymd: string): string {
  const d = parseYmd(ymd);
  return `${d.getMonth() + 1}月${d.getDate()}日（${WEEKDAYS[d.getDay()]}）`;
}

/** 日付順(同じ日は祝日→独自)に並べ、月ごとにまとめる。 */
export function groupByMonth(
  holidays: readonly Holiday[],
): { month: number; items: Holiday[] }[] {
  const sorted = [...holidays].sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      (a.kind === b.kind ? a.id - b.id : a.kind === "national" ? -1 : 1),
  );
  const groups: { month: number; items: Holiday[] }[] = [];
  for (const h of sorted) {
    const month = Number(h.date.slice(5, 7));
    const last = groups.at(-1);
    if (last && last.month === month) last.items.push(h);
    else groups.push({ month, items: [h] });
  }
  return groups;
}

/** 見出しの件数。例: "2026年 · 祝日16日 · 独自3日" */
export function holidaySummary(
  year: number,
  holidays: readonly Holiday[],
): string {
  const n = (kind: HolidayKind) =>
    holidays.filter((h) => h.kind === kind).length;
  return `${year}年 · 祝日${n("national")}日 · 独自${n("custom")}日`;
}

/** 休日の日付の集合。同じ日に祝日と独自休日があっても1日として数える。 */
export function holidayDates(holidays: readonly Holiday[]): Set<string> {
  return new Set(holidays.map((h) => h.date));
}

/** 指定日が休日(祝日・独自休日のどちらか)か。 */
export function isHolidayDate(
  holidays: readonly Holiday[],
  ymd: string,
): boolean {
  return holidays.some((h) => h.date === ymd);
}

/** 同じ日付に別の独自休日があるか(編集中の自分自身は除く)。 */
export function hasCustomOn(
  holidays: readonly Holiday[],
  ymd: string,
  excludeId: number | null,
): boolean {
  return holidays.some(
    (h) => h.kind === "custom" && h.date === ymd && h.id !== excludeId,
  );
}

/** 追加・編集フォームの検証。問題がなければ null。 */
export function validateHoliday(
  form: { date: string; name: string },
  holidays: readonly Holiday[],
  editingId: number | null,
): { date?: string; name?: string } | null {
  const errors: { date?: string; name?: string } = {};
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.date))
    errors.date = "日付を入力してください";
  else if (hasCustomOn(holidays, form.date, editingId))
    errors.date = "同じ日付の休日がすでに登録されています";
  if (!form.name.trim()) errors.name = "名称を入力してください";
  return Object.keys(errors).length ? errors : null;
}

/** 取り込み結果の表示。例: "追加 12件 · 更新 1件 · 変更なし 1,040件" */
export function formatImportResult(r: ImportResult): string {
  const f = (n: number) => n.toLocaleString("ja-JP");
  return `追加 ${f(r.added)}件 · 更新 ${f(r.updated)}件 · 変更なし ${f(r.unchanged)}件`;
}

/** 取り込みAPIのエラー本文({detail: {message, errors}} または {detail: "..."})を読む。 */
export function parseImportError(body: unknown): {
  message: string;
  errors: ImportLineError[];
  /** backend がエラーを打ち切ったか(実際のエラーは errors より多い) */
  truncated: boolean;
} {
  const fallback = {
    message: "取り込めませんでした。もう一度お試しください",
    errors: [],
    truncated: false,
  };
  if (typeof body !== "object" || body === null || !("detail" in body))
    return fallback;
  const detail = (body as { detail: unknown }).detail;
  if (typeof detail === "string")
    return { message: detail, errors: [], truncated: false };
  if (typeof detail !== "object" || detail === null) return fallback;
  const d = detail as {
    message?: unknown;
    errors?: unknown;
    truncated?: unknown;
  };
  const errors = Array.isArray(d.errors)
    ? d.errors.filter(
        (e): e is ImportLineError =>
          typeof e === "object" &&
          e !== null &&
          typeof (e as ImportLineError).line === "number" &&
          typeof (e as ImportLineError).message === "string",
      )
    : [];
  return {
    message: typeof d.message === "string" ? d.message : fallback.message,
    errors,
    truncated: d.truncated === true,
  };
}

/** 行番号付きのエラー表示。行番号0はファイル全体のエラー。 */
export function formatLineError(e: ImportLineError): string {
  return e.line > 0 ? `${e.line}行目: ${e.message}` : e.message;
}
