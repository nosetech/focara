import { sortByOrder } from "./order.ts";
import type { TimeSlot } from "./run";

export interface AssignTask {
  id: number;
  title: string;
  status: string;
  project_id: number | null;
  estimate_minutes: number | null;
  scheduled_date: string | null;
  time_slot: TimeSlot | null;
  run_order: number | null;
  fixed_at: string | null;
  habit_id: number | null;
  /** 読書の章の子タスクなら本の id と読むページ範囲 */
  book_id: number | null;
  page_start: number | null;
  page_end: number | null;
  /** 曜日種別。null は未分類 */
  day_type: DayType | null;
}

/** タスクの曜日種別(平日 / 休日)。未分類は null。 */
export type DayType = "weekday" | "holiday";

export const DAY_TYPE_LABEL: Record<DayType, string> = {
  weekday: "平日",
  holiday: "休日",
};

/** タスク詳細の曜日種別の選択肢(未分類は null) */
export const DAY_TYPE_OPTIONS: { value: DayType | null; label: string }[] = [
  { value: "weekday", label: "平日" },
  { value: "holiday", label: "休日" },
  { value: null, label: "未分類" },
];

/** 未割り当て列の種別フィルタ。auto は選択日の平日/休日に合わせる。 */
export type DayFilter = "auto" | "weekday" | "holiday" | "unclassified" | "all";

export const DAY_FILTERS: { key: DayFilter; label: string }[] = [
  { key: "auto", label: "自動" },
  { key: "weekday", label: "平日" },
  { key: "holiday", label: "休日" },
  { key: "unclassified", label: "未分類" },
  { key: "all", label: "すべて" },
];

/** 割り当て先。none は未割り当て(候補)。 */
export type Column = TimeSlot | "none";

export const COLUMNS: { key: Column; label: string }[] = [
  { key: "none", label: "未割り当て" },
  { key: "morning", label: "午前中" },
  { key: "afternoon", label: "午後" },
  { key: "evening", label: "夜" },
];

/** 候補(次にやるタスクのうち日付未設定のもの) */
export const isCandidate = (t: AssignTask) =>
  t.status === "next" && !t.scheduled_date;

/** 枠の中のタスクを並べる(サーバーの並びと同じ: 実行順。予定時刻ありは、その位置の中で開始順) */
export function slotTasks(
  scheduled: readonly AssignTask[],
  slot: TimeSlot,
): AssignTask[] {
  return sortByOrder(scheduled.filter((t) => t.time_slot === slot));
}

/** 見積もりの合計(分) */
export const totalEstimate = (tasks: readonly AssignTask[]) =>
  tasks.reduce((sum, t) => sum + (t.estimate_minutes ?? 0), 0);

/** ドロップ後の枠内の並び。index は挿入位置(未指定なら末尾)。 */
export function insertAt(
  ids: readonly number[],
  id: number,
  index?: number,
): number[] {
  const rest = ids.filter((x) => x !== id);
  const i = index === undefined ? rest.length : Math.min(index, rest.length);
  return [...rest.slice(0, i), id, ...rest.slice(i)];
}

/** 選択日の日付あり・時間帯未設定のタスク(実行順。run_order 未設定は末尾) */
export function unslotted(scheduled: readonly AssignTask[]): AssignTask[] {
  return sortByOrder(
    scheduled.filter((t) => !!t.scheduled_date && t.time_slot === null),
  );
}

/** 3枠割り当てで動かせるのは、予定時刻のないタスクだけ。 */
export const isAssignable = (t: AssignTask) => !t.fixed_at;

/**
 * 指定日(YYYY-MM-DD)が休日か。土日と、登録済みの休日(祝日・独自休日)の日付を休日とする。
 * holidayDates は休日の日付の集合(取得できなかったときは空でよい。その場合は土日だけで判定する)。
 */
export function isHoliday(
  ymd: string,
  holidayDates: ReadonlySet<string> = new Set(),
): boolean {
  const [y, m, d] = ymd.split("-").map(Number);
  const wd = new Date(y, m - 1, d).getDay();
  return wd === 0 || wd === 6 || holidayDates.has(ymd);
}

/** タスクが種別フィルタに合うか。auto は休日なら休日+未分類、平日なら平日+未分類。 */
export function matchesDayFilter(
  t: Pick<AssignTask, "day_type">,
  filter: DayFilter,
  holiday: boolean,
): boolean {
  switch (filter) {
    case "all":
      return true;
    case "unclassified":
      return t.day_type === null;
    case "auto":
      return (
        t.day_type === null || t.day_type === (holiday ? "holiday" : "weekday")
      );
    default:
      return t.day_type === filter;
  }
}

/**
 * 「自動」選択中の補足。例: "10/17(土) · 休日と未分類を表示"、祝日なら "11/23(月) 勤労感謝の日 · 休日と未分類を表示"。
 * holidayName は登録済みの休日の名称(なければ省く)。
 */
export function autoFilterNote(
  ymd: string,
  holiday: boolean,
  holidayName?: string,
): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const wd = "日月火水木金土"[new Date(y, m - 1, d).getDay()];
  const name = holidayName ? ` ${holidayName}` : "";
  return `${m}/${d}(${wd})${name} · ${holiday ? "休日" : "平日"}と未分類を表示`;
}
