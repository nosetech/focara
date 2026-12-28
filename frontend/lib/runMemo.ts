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

/**
 * メモの保存の制御。保存は直列にし(後の保存が先の保存より先に終わらないように)、
 * 失敗した入力は残して、次の save / flush で再試行する。
 */
export function createMemoSaver({
  initial,
  draft,
  put,
  onStatus,
}: {
  initial: string;
  /** 前回保存に失敗して残っている入力 */
  draft?: string;
  put: (text: string) => Promise<void>;
  onStatus: (status: MemoStatus) => void;
}) {
  let value = draft ?? initial;
  let saved = initial;
  let status: MemoStatus = draft === undefined ? "idle" : "error";
  let chain: Promise<boolean> = Promise.resolve(true);
  const setStatus = (next: MemoStatus) => {
    status = next;
    onStatus(next);
  };

  const run = async (): Promise<boolean> => {
    const text = value;
    if (text === saved) {
      if (status === "editing" || status === "error") setStatus("idle");
      return true;
    }
    setStatus("saving");
    try {
      await put(text);
    } catch {
      setStatus("error");
      return false;
    }
    saved = text;
    setStatus(value === text ? "saved" : "editing");
    return true;
  };

  const save = (): Promise<boolean> => (chain = chain.then(run, run));

  return {
    value: () => value,
    edit(text: string) {
      value = text;
      setStatus("editing");
    },
    save,
    /** 保存中に入力が進んだ分も保存してから返す。 */
    async flush() {
      let ok = await save();
      while (ok && value !== saved) ok = await save();
      return ok;
    },
    /** 別の場所で変わった内容を取り込む。未保存の入力があるときは何もしない(null)。 */
    sync(text: string): string | null {
      if (value !== saved) return null;
      value = saved = text;
      return text;
    },
  };
}
