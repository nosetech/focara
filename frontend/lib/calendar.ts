import { addDays, mondayOf } from "./organize.ts";
import { sortByOrder } from "./order.ts";
import { toDateParam, type TimeSlot } from "./run.ts";

/** カレンダーに出すタスク。fixed_at があれば日時が決まる予定。 */
export interface CalendarTask {
  id: number;
  title: string;
  status: string;
  project_id: number | null;
  estimate_minutes: number | null;
  scheduled_date: string | null;
  time_slot: TimeSlot | null;
  run_order: number | null;
  fixed_at: string | null;
  fixed_end_at: string | null;
  habit_id: number | null;
  /** 読書の章の子タスクなら本の id と読むページ範囲 */
  book_id: number | null;
  page_start: number | null;
  page_end: number | null;
}

/** 基準日を含む週(月〜日)の日付。 */
export const weekDays = (d: Date): Date[] => {
  const mon = mondayOf(d);
  return [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(mon, i));
};

/** 表示範囲の日付(日表示は1日、週表示は7日)。 */
export const rangeDays = (mode: "day" | "week", d: Date): Date[] =>
  mode === "week" ? weekDays(d) : [d];

/** 日付と枠でタスクを絞る。実行順(予定時刻ありは、その位置の中で開始時刻順)。 */
export function cellTasks(
  tasks: readonly CalendarTask[],
  day: string,
  slot: TimeSlot | null,
): CalendarTask[] {
  return sortByOrder(
    tasks.filter((t) => t.scheduled_date === day && t.time_slot === slot),
  );
}

/** 日の件数(時間帯未設定のタスクも含む)。 */
export const dayCount = (tasks: readonly CalendarTask[], day: string) =>
  tasks.filter((t) => t.scheduled_date === day).length;

/** カレンダー上で動かせるのは日時が決まっていないタスクだけ。 */
export const isMovable = (t: CalendarTask) => !t.fixed_at;

/** 週表示のセルに出す最大件数(予定を除く) */
export const WEEK_CELL_LIMIT = 3;

/** 表示範囲の日付(YYYY-MM-DD)をカンマで連ねた文字列。再取得の判定に使う。 */
export const rangeKey = (mode: "day" | "week", d: Date): string =>
  rangeDays(mode, d).map(toDateParam).join(",");
