/** 実行画面の読書メモ入力欄の表示と計算。デザインは project/feature/issue-248-run.dc.html。 */

export type MemoStatus = "idle" | "editing" | "saving" | "saved" | "error";

const STATUS_LABEL: Record<MemoStatus, string> = {
  idle: "保存済み",
  editing: "入力中",
  saving: "保存中…",
  saved: "保存済み",
  error: "保存できませんでした",
};

/** 保存状態の表示。まだ何も書いていないときは、自動保存であることを伝える。 */
export const memoStatusLabel = (status: MemoStatus, text: string): string =>
  status === "idle" && !text.trim()
    ? "自動で保存されます"
    : STATUS_LABEL[status];

/** 読むページ範囲(「p.12–38（27ページ）」)。 */
export const readRangeText = (
  start: number | null,
  end: number | null,
): string =>
  start && end
    ? `p.${start}–${end}（${end - start + 1}ページ）`
    : "ページ未設定";

/**
 * ソフトウェアキーボードが画面下部を覆っている高さ(px)。
 * アドレスバーの伸縮などの小さな差は、キーボードとみなさない。
 */
export function keyboardInset(
  layoutHeight: number,
  viewportHeight: number,
  offsetTop: number,
): number {
  const inset = Math.round(layoutHeight - viewportHeight - offsetTop);
  return inset > 100 ? inset : 0;
}
