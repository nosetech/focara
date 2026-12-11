/** 対応期限(YYYY-MM-DD)の判定と表示。 */

const WD = "日月火水木金土";

/** 期限が today より前。期限なしは期限切れではない。 */
export const isOverdue = (due: string | null | undefined, today: string) =>
  !!due && due < today;

function parts(date: string) {
  const [y, m, d] = date.split("-").map(Number);
  return { m, d, wd: WD[new Date(y, m - 1, d).getDay()] };
}

/** 一覧の表示(例: 10/17(土)) */
export function formatDue(date: string): string {
  const { m, d, wd } = parts(date);
  return `${m}/${d}(${wd})`;
}

/** 予定日が期限より後のときの注意文。該当しなければ null(保存は妨げない)。 */
export function dueWarning(scheduled: string, due: string): string | null {
  if (!scheduled || !due || scheduled <= due) return null;
  const label = (date: string) => {
    const { m, d, wd } = parts(date);
    return `${m}/${d}（${wd}）`;
  };
  return `予定日（${label(scheduled)}）が対応期限（${label(due)}）より後です。このままでも保存されます。`;
}

/**
 * 日付入力の値を保存してよいか。年をキーボードで打つ途中の値(0002年、0020年など)は保存しない。
 * 空は解除。
 */
export const isCompleteDate = (value: string) =>
  value === "" || value >= "1000";
