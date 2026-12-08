import type { TimeSlot } from "./run";
import { SLOT_LABEL } from "./run.ts";

/** AI登録の確認画面(`GET /api/ai/registrations`)の1件 */
export interface AiRegistration {
  id: number;
  title: string;
  memo: string | null;
  project_id: number | null;
  scheduled_date: string | null;
  time_slot: TimeSlot | null;
  created_at: string;
}

export type ReviewResult = "ok" | "not_found" | "already_reviewed";
export type RevertResult = "ok" | "not_found" | "not_revertable";

export interface ReviewItem {
  task_id: number;
  result: ReviewResult;
}

export interface RevertItem {
  task_id: number;
  result: RevertResult;
  reason?: string | null;
}

export type ReviewKind = "approve" | "revert";

/** 項目ごとの結果(承認・取り消しで共通の形) */
export interface ItemResult {
  taskId: number;
  ok: boolean;
  /** 失敗の理由(画面に出す日本語)。成功なら null */
  reason: string | null;
}

/** backend が返す取り消せない理由を、画面に出す文言へ直す。未知の理由はそのまま添える。 */
const REVERT_REASONS: Record<string, string> = {
  "AI が登録したタスクではありません":
    "AIが登録したタスクではないため取り消せません",
  習慣から生成されたタスクです: "習慣のタスクは取り消せません",
  確認済みです: "すでに確認済みのため取り消せません",
  登録後にステータスが変更されています:
    "登録後にステータスが変更されているため取り消せません",
  登録後に編集されています: "登録後に編集されているため取り消せません",
};

export function revertReason(reason: string | null | undefined): string {
  if (!reason) return "取り消せません";
  return REVERT_REASONS[reason] ?? `取り消せません(${reason})`;
}

export function reviewResults(items: readonly ReviewItem[]): ItemResult[] {
  return items.map((i) => ({
    taskId: i.task_id,
    ok: i.result === "ok",
    reason:
      i.result === "ok"
        ? null
        : i.result === "already_reviewed"
          ? "すでに確認済みです"
          : "タスクが見つかりません",
  }));
}

export function revertResults(items: readonly RevertItem[]): ItemResult[] {
  return items.map((i) => ({
    taskId: i.task_id,
    ok: i.result === "ok",
    reason:
      i.result === "ok"
        ? null
        : i.result === "not_found"
          ? "タスクが見つかりません"
          : revertReason(i.reason),
  }));
}

export interface ResultSummary {
  kind: ReviewKind;
  ok: number;
  ng: number;
}

/** 項目ごとの結果の集計。一部が失敗していれば ng が1以上になる。 */
export function summarize(
  kind: ReviewKind,
  results: readonly ItemResult[],
): ResultSummary {
  const ok = results.filter((r) => r.ok).length;
  return { kind, ok, ng: results.length - ok };
}

/** 一部失敗の要約バナーの文言。失敗がなければ null。 */
export function summaryText(s: ResultSummary): string | null {
  if (s.ng === 0) return null;
  const verb = s.kind === "approve" ? "承認" : "取り消し";
  const failed =
    s.kind === "approve" ? "承認できませんでした" : "取り消せませんでした";
  return `${s.ok}件を${verb}、${s.ng}件は${failed}。理由は各行に表示しています。`;
}

/** 実行後のトースト。成功が0件なら null。 */
export function toastText(s: ResultSummary): string | null {
  if (s.ok === 0) return null;
  return `${s.ok}件を${s.kind === "approve" ? "承認しました" : "取り消しました"}`;
}

/** 失敗した行の理由。成功した項目は理由を消す。 */
export function applyFailures(
  prev: Readonly<Record<number, string>>,
  ids: readonly number[],
  results: readonly ItemResult[],
): Record<number, string> {
  const next = { ...prev };
  for (const id of ids) delete next[id];
  for (const r of results) if (!r.ok && r.reason) next[r.taskId] = r.reason;
  return next;
}

/**
 * 表示する行。取り直した一覧に、失敗して理由が付いている行を(一覧から消えていても)残す。
 * 登録が新しい順に並べる。
 */
export function mergeRows(
  fresh: readonly AiRegistration[],
  previous: readonly AiRegistration[],
  fail: Readonly<Record<number, string>>,
): AiRegistration[] {
  const ids = new Set(fresh.map((t) => t.id));
  const kept = previous.filter((t) => fail[t.id] && !ids.has(t.id));
  return [...fresh, ...kept].sort(
    (a, b) => b.created_at.localeCompare(a.created_at) || b.id - a.id,
  );
}

/** 選択を、いま表示している行に残るものだけにする。 */
export function pruneSelection(
  selected: readonly number[],
  rows: readonly { id: number }[],
): number[] {
  const ids = new Set(rows.map((r) => r.id));
  return selected.filter((id) => ids.has(id));
}

export function toggleSelection(
  selected: readonly number[],
  id: number,
): number[] {
  return selected.includes(id)
    ? selected.filter((x) => x !== id)
    : [...selected, id];
}

export function isAllSelected(
  selected: readonly number[],
  rows: readonly { id: number }[],
): boolean {
  return rows.length > 0 && rows.every((r) => selected.includes(r.id));
}

/** すべて選択 / すべて解除 */
export function toggleAll(
  selected: readonly number[],
  rows: readonly { id: number }[],
): number[] {
  return isAllSelected(selected, rows) ? [] : rows.map((r) => r.id);
}

const pad = (n: number) => String(n).padStart(2, "0");

/** 登録からの経過を「3分前」「2時間前」「昨日」「3日前」で表す。 */
export function relativeAgo(iso: string, now: Date): string {
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return "";
  const m = Math.max(0, Math.floor((now.getTime() - t) / 60000));
  if (m < 1) return "たった今";
  if (m < 60) return `${m}分前`;
  if (m < 1440) return `${Math.floor(m / 60)}時間前`;
  if (m < 2880) return "昨日";
  return `${Math.floor(m / 1440)}日前`;
}

/** ツールチップ用の登録日時(例: 10/15 13:42 にAIが登録) */
export function registeredAt(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())} にAIが登録`;
}

const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];

/** 予定日と枠の表示(例: 予定 10/16(金) 午後 / 予定 未設定) */
export function whenLabel(t: {
  scheduled_date: string | null;
  time_slot: TimeSlot | null;
}): { text: string; unset: boolean } {
  if (!t.scheduled_date) return { text: "予定 未設定", unset: true };
  const [y, mo, d] = t.scheduled_date.split("-").map(Number);
  const date = new Date(y, mo - 1, d);
  const day = `${mo}/${d}(${WEEKDAYS[date.getDay()]})`;
  return {
    text: `予定 ${day} ${t.time_slot ? SLOT_LABEL[t.time_slot] : "· 枠は未設定"}`,
    unset: false,
  };
}

/** 取り消しの確認ダイアログの文言。1件のときはタイトルを添える。 */
export function confirmCopy(targets: readonly { title: string }[]): {
  title: string;
  text: string;
  item: string | null;
} {
  if (targets.length === 1) {
    return {
      title: "このタスクを取り消しますか？",
      text: "AIが登録したこのタスクを削除します。削除すると元に戻せません。",
      item: targets[0].title,
    };
  }
  return {
    title: `${targets.length}件のタスクを取り消しますか？`,
    text: `${targets.length}件のタスクを取り消します。削除すると元に戻せません。`,
    item: null,
  };
}
