import type { DayType } from "./assign";
import type { TimeSlot } from "./run";

/**
 * AIによるいつやるかの提案(3枠割り当て)の表示ロジック。
 * デザインは Focara 整理画面.dc.html / AiSuggestSheet.dc.html(AI提案)に合わせる。
 */

export type JobStatus =
  "pending" | "running" | "succeeded" | "failed" | "cancelled";

export interface Suggestion {
  task_id: number;
  title: string;
  scheduled_date: string;
  time_slot: TimeSlot;
  reason: string;
}

export interface SuggestionWarning {
  task_id: number | null;
  message: string;
}

export interface SuggestionJob {
  id: number;
  kind: string;
  status: JobStatus;
  params: {
    today?: string;
    days?: number;
    targets?: { task_id: number }[];
  } | null;
  result: {
    suggestions?: Suggestion[];
    warnings?: SuggestionWarning[];
    applied?: Record<string, unknown>;
  } | null;
  error: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

/** 提案の表示に使うタスクの項目(GET /api/tasks の一部) */
export interface SuggestTask {
  id: number;
  title: string;
  status: string;
  project_id: number | null;
  priority: number | null;
  estimate_minutes: number | null;
  scheduled_date: string | null;
  time_slot: TimeSlot | null;
  fixed_at: string | null;
  habit_id: number | null;
  day_type: DayType | null;
}

export interface ApplyItemResult {
  task_id: number;
  ok: boolean;
  status_code?: number | null;
  detail?: string | null;
}

/** 提案パネルの状態。loading は過去の提案を開くときの読み込み中 */
export type Phase =
  | "loading"
  | "pending"
  | "running"
  | "review"
  | "empty"
  | "failed"
  | "cancelled";

export type ErrKind = "quota" | "timeout" | "interrupted" | "other";

/** 確認の1行(タスクごとの提案) */
export interface ReviewItem {
  taskId: number;
  title: string;
  meta: string;
  est: number;
  /** 予定時刻(HH:MM)。なければ空文字 */
  time: string;
  dayTag: string;
  curLabel: string;
  curExpired: boolean;
  date: string;
  slot: TimeSlot;
  origDate: string;
  origSlot: TimeSlot;
  accept: boolean;
  /** 予定時刻があるため日付・時間帯を変えられない */
  locked: boolean;
  reason: string;
  applied: boolean;
  failed: boolean;
  failReason: string;
}

export const AI_DAY_OPTIONS = [7, 14, 31] as const;
/** 期間の最大(バックエンドの MAX_DAYS と同じ) */
export const MAX_AI_DAYS = 31;
export const DEFAULT_AI_DAYS = 14;
/** 既存+提案の見積合計がこれ以上の日は「多め」 */
export const HEAVY_MINUTES = 360;
/** 状態のポーリング間隔(ミリ秒) */
export const POLL_MS = 2000;
/** 反映したカードをハイライトする時間(ミリ秒) */
export const HIGHLIGHT_MS = 2800;
/** 理由がこれより長ければ折りたたむ */
export const LONG_REASON = 58;

const TARGET_STATUSES = ["inbox", "next", "someday", "waiting"];
const STATUS_LABEL: Record<string, string> = {
  inbox: "inbox",
  someday: "いつか",
  waiting: "条件待ち",
};
const PRIORITY_LABEL: Record<number, string> = { 1: "高", 2: "中", 3: "低" };
export const SLOT_NAME: Record<TimeSlot, string> = {
  morning: "午前中",
  afternoon: "午後",
  evening: "夜",
};
const WD = "日月火水木金土";

const pad = (n: number) => String(n).padStart(2, "0");

const parseYmd = (ymd: string) => {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(y, m - 1, d);
};

const toYmd = (d: Date) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

export function addDaysYmd(ymd: string, n: number): string {
  const d = parseYmd(ymd);
  d.setDate(d.getDate() + n);
  return toYmd(d);
}

/** "10/15(木)" */
export function dayLabel(ymd: string): string {
  const d = parseYmd(ymd);
  return `${d.getMonth() + 1}/${d.getDate()}(${WD[d.getDay()]})`;
}

/** "10/15(木) 13:42"(ローカル時刻) */
export function createdLabel(iso: string): string {
  const d = new Date(iso);
  return `${dayLabel(toYmd(d))} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function scopeLabel(count: number, days: number): string {
  return `対象 ${count}件 · ${days}日間`;
}

/** 経過時間 "m:ss" */
export function elapsedLabel(startIso: string | null, now: number): string {
  const s = startIso
    ? Math.max(0, Math.floor((now - new Date(startIso).getTime()) / 1000))
    : 0;
  return `${Math.floor(s / 60)}:${pad(s % 60)}`;
}

export function formatLoad(m: number): string {
  if (!m) return "0分";
  return m >= 60
    ? `${Math.floor(m / 60)}時間${m % 60 ? `${m % 60}分` : ""}`
    : `${m}分`;
}

const clock = (iso: string) => {
  const d = new Date(iso);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

/**
 * 「日付・枠が未設定のタスク」に入るか(バックエンドの既定の対象と同じ条件)。
 * 未完了(習慣の子を除く)で、日付か枠が未設定、または予定日が過ぎたもの。
 * 予定時刻つきは、予定時刻の日付が期間内(今日〜days日)のものだけ。
 */
export function isAiTarget(t: SuggestTask, today: string, days: number) {
  if (!TARGET_STATUSES.includes(t.status) || t.habit_id != null) return false;
  if (t.scheduled_date && t.time_slot && t.scheduled_date >= today)
    return false;
  if (t.fixed_at) {
    const fixed = toYmd(new Date(t.fixed_at));
    if (fixed < today || fixed > addDaysYmd(today, days - 1)) return false;
  }
  return true;
}

/** 選択(チェック)したタスクのうち、提案の対象にできるもの(バックエンドで 422 にならないもの) */
export function selectableForAi(
  t: Pick<SuggestTask, "status" | "fixed_at">,
  today: string,
  days: number,
) {
  if (!TARGET_STATUSES.includes(t.status)) return false;
  if (t.fixed_at) {
    const fixed = toYmd(new Date(t.fixed_at));
    if (fixed < today || fixed > addDaysYmd(today, days - 1)) return false;
  }
  return true;
}

/** 現在の割り当て(「現在」の欄) */
export function currentLabel(
  t: Pick<SuggestTask, "scheduled_date" | "time_slot">,
): string {
  if (t.scheduled_date)
    return t.time_slot
      ? `${dayLabel(t.scheduled_date)} ${SLOT_NAME[t.time_slot]}`
      : `${dayLabel(t.scheduled_date)} 時間帯未設定`;
  return t.time_slot ? `日付未設定 · ${SLOT_NAME[t.time_slot]}` : "未設定";
}

export function jobPhase(job: SuggestionJob): Phase {
  switch (job.status) {
    case "pending":
      return "pending";
    case "running":
      return "running";
    case "failed":
      return "failed";
    case "cancelled":
      return "cancelled";
    default:
      return job.result?.suggestions?.length ? "review" : "empty";
  }
}

/** ジョブの error(例外名: メッセージ)からエラーの種類を決める */
export function errorKind(error: string | null): ErrKind {
  const e = error ?? "";
  if (e.startsWith("AIRateLimitError")) return "quota";
  if (e.startsWith("AITimeoutError")) return "timeout";
  if (e.startsWith("中断されました")) return "interrupted";
  return "other";
}

export const ERROR_TEXT: Record<ErrKind, { title: string; text: string }> = {
  quota: {
    title: "AIの利用上限に達しました",
    text: "AIの利用上限に達したため、提案を作成できませんでした。しばらく時間をおいてから再実行してください。",
  },
  timeout: {
    title: "時間内に提案を作成できませんでした",
    text: "処理に時間がかかりすぎたため打ち切りました。対象を減らすか、期間を短くして再実行してください。",
  },
  interrupted: {
    title: "提案の作成が中断されました",
    text: "サーバー側の都合で処理が止まりました。タスクは変わっていません。再実行してください。",
  },
  other: {
    title: "提案を作成できませんでした",
    text: "予期しないエラーが起きました。時間をおいて再実行してください。",
  },
};

/** 自分より前に待っている・実行中のAIジョブの数(順番待ちの表示) */
export function queueAhead(
  jobId: number,
  jobs: readonly { id: number; status: JobStatus }[],
): number {
  return jobs.filter(
    (j) => j.id < jobId && (j.status === "pending" || j.status === "running"),
  ).length;
}

/** ジョブの結果と現在のタスクから、確認の行を作る(反映済みの記録も反映する) */
export function buildItems(
  job: SuggestionJob,
  tasks: readonly SuggestTask[],
  projectName: (id: number | null) => string,
  today: string,
): ReviewItem[] {
  const byId = new Map(tasks.map((t) => [t.id, t] as const));
  const applied = job.result?.applied ?? {};
  return (job.result?.suggestions ?? []).map((s) => {
    const t = byId.get(s.task_id);
    const meta = t
      ? [
          projectName(t.project_id) || "プロジェクトなし",
          STATUS_LABEL[t.status] ?? "",
          t.priority != null && PRIORITY_LABEL[t.priority]
            ? `優先度 ${PRIORITY_LABEL[t.priority]}`
            : "",
          t.estimate_minutes ? formatLoad(t.estimate_minutes) : "",
        ]
          .filter(Boolean)
          .join(" · ")
      : "";
    const isApplied = String(s.task_id) in applied;
    return {
      taskId: s.task_id,
      title: t?.title ?? s.title,
      meta,
      est: t?.estimate_minutes ?? 0,
      time: t?.fixed_at ? clock(t.fixed_at) : "",
      dayTag:
        t?.day_type === "weekday"
          ? "平日"
          : t?.day_type === "holiday"
            ? "休日"
            : "",
      curLabel: t ? currentLabel(t) : "未設定",
      curExpired: !!t?.scheduled_date && t.scheduled_date < today,
      date: s.scheduled_date,
      slot: s.time_slot,
      origDate: s.scheduled_date,
      origSlot: s.time_slot,
      // 期間が過ぎて提案の日付が過去になった行は、既定で却下にする
      accept: s.scheduled_date >= today,
      locked: !!t?.fixed_at,
      reason: s.reason,
      applied: isApplied,
      failed: false,
      failReason: "",
    };
  });
}

export const isEdited = (i: ReviewItem) =>
  i.date !== i.origDate || i.slot !== i.origSlot;

/** 反映を待っている採用済みの行 */
export const pendingAccepted = (items: readonly ReviewItem[]) =>
  items.filter((i) => i.accept && !i.applied);

export function applyPayload(items: readonly ReviewItem[]) {
  return pendingAccepted(items).map((i) => ({
    task_id: i.taskId,
    scheduled_date: i.date,
    time_slot: i.slot,
  }));
}

/** 反映済みとして記録されていて、反映できなかった(別の画面などで先に反映した) */
const alreadyApplied = (r: ApplyItemResult) =>
  r.status_code === 409 && (r.detail ?? "").includes("反映済み");

/** 反映APIの結果を行に反映する。成功(と反映済み)は反映済み、失敗は理由つき */
export function mergeApplyResults(
  items: readonly ReviewItem[],
  results: readonly ApplyItemResult[],
): ReviewItem[] {
  const byId = new Map(results.map((r) => [r.task_id, r] as const));
  return items.map((i) => {
    const r = byId.get(i.taskId);
    if (!r) return i;
    return r.ok || alreadyApplied(r)
      ? { ...i, applied: true, failed: false, failReason: "" }
      : { ...i, failed: true, failReason: r.detail || "反映できませんでした" };
  });
}

export interface DayLoad {
  count: number;
  est: number;
}

/**
 * 提案の日付ごとの既存の割り当て(件数・見積合計)。
 * まだ反映していない提案のタスクは、既存に数えない。
 */
export function dayLoads(
  items: readonly ReviewItem[],
  tasks: readonly SuggestTask[],
): Record<string, DayLoad> {
  const pending = new Set(items.filter((i) => !i.applied).map((i) => i.taskId));
  const out: Record<string, DayLoad> = {};
  for (const d of new Set(items.map((i) => i.date))) {
    const ts = tasks.filter(
      (t) =>
        t.scheduled_date === d &&
        t.status !== "done" &&
        t.status !== "cancelled" &&
        !pending.has(t.id),
    );
    out[d] = {
      count: ts.length,
      est: ts.reduce((a, t) => a + (t.estimate_minutes ?? 0), 0),
    };
  }
  return out;
}

export interface ReviewGroup {
  date: string;
  items: ReviewItem[];
  load: DayLoad;
  /** この日に加わる(採用・未反映の)提案の件数 */
  addCount: number;
  heavy: boolean;
}

/** 日付ごとにまとめる(日付順) */
export function groupItems(
  items: readonly ReviewItem[],
  loads: Record<string, DayLoad>,
): ReviewGroup[] {
  const dates = [...new Set(items.map((i) => i.date))].sort();
  return dates.map((date) => {
    const rows = items.filter((i) => i.date === date);
    const load = loads[date] ?? { count: 0, est: 0 };
    const adds = rows.filter((i) => i.accept && !i.applied);
    const addEst = adds.reduce((a, i) => a + i.est, 0);
    return {
      date,
      items: rows,
      load,
      addCount: adds.length,
      heavy: load.est + addEst >= HEAVY_MINUTES,
    };
  });
}

/** 反映後の要約。全件反映済みなら完了、失敗があれば一部失敗 */
export function applySummary(
  items: readonly ReviewItem[],
  doneCount: number | null,
): { ok: boolean; text: string } | null {
  if (doneCount === null) return null;
  const failed = items.filter((i) => i.failed && !i.applied).length;
  const applied = items.filter((i) => i.applied).length;
  if (failed)
    return {
      ok: false,
      text: `${doneCount}件を反映、${failed}件は反映できませんでした。反映できなかった行は、日付・時間帯を直して再反映できます。`,
    };
  if (applied > 0 && pendingAccepted(items).length === 0)
    return { ok: true, text: `${applied}件を3枠割り当てに反映しました。` };
  return null;
}
