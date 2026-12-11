/** 「見積・優先度」画面(整理画面)の判定・集計・保存(デザインの pe*)。 */
import type { InboxTask } from "./inbox.ts";

export interface EstimateTask extends InboxTask {
  habit_id?: number | null;
}

/** 一覧の行内で編集できる項目と、その値の型 */
export interface EstimateValues {
  priority: number | null;
  estimate_minutes: number | null;
  due_date: string | null;
}

export type EstimateField = keyof EstimateValues;

export const FIELD_LABEL: Record<EstimateField, string> = {
  priority: "優先度",
  estimate_minutes: "見積",
  due_date: "対応期限",
};

export const QUICK_ESTIMATES = [
  { value: 15, label: "15分" },
  { value: 30, label: "30分" },
  { value: 60, label: "1時間" },
  { value: 120, label: "2時間" },
] as const;

const TARGET_STATUSES = ["inbox", "next", "someday", "waiting"];

/** 未完了で、習慣の子ではないタスク(AI提案の対象条件と揃える) */
export const isEstimateTarget = (t: {
  status: string;
  habit_id?: number | null;
}) => TARGET_STATUSES.includes(t.status) && t.habit_id == null;

/** 優先度か見積のどちらかが未設定。見積の 0 分は未設定として扱う。対応期限は任意なので見ない。 */
export const isUnset = (t: {
  priority?: number | null;
  estimate_minutes?: number | null;
}) => t.priority == null || !t.estimate_minutes;

export function summarize(tasks: readonly EstimateTask[]) {
  const total = tasks.length;
  const unset = tasks.filter(isUnset).length;
  const pri = (v: number | null) =>
    tasks.filter((t) => t.priority === v).length;
  return {
    total,
    unset,
    set: total - unset,
    percent: total ? Math.round(((total - unset) / total) * 100) : 0,
    estimateTotal: tasks.reduce((a, t) => a + (t.estimate_minutes ?? 0), 0),
    priority: { high: pri(1), middle: pri(2), low: pri(3), none: pri(null) },
    estimateUnset: tasks.filter((t) => !t.estimate_minutes).length,
  };
}

/** 入力欄の文字列を数字3桁までにする(全角数字は半角にする) */
export const sanitizeEstimate = (raw: string) =>
  raw
    .normalize("NFKC")
    .replace(/[^0-9]/g, "")
    .slice(0, 3);

/** 入力値を保存する値にする。空と 0 は未設定。 */
export const parseEstimate = (raw: string): number | null =>
  Number.parseInt(raw, 10) || null;

/**
 * 表示中の行を、入力中に消したり並び替えたりしないための一覧。
 * 前回出していた行は(対象である限り)そのままの順で残し、新しく条件に合った行は末尾に足す。
 */
export function mergeView(
  previous: readonly number[],
  matching: readonly number[],
  present: ReadonlySet<number>,
): number[] {
  const kept = previous.filter((id) => present.has(id));
  const seen = new Set(kept);
  return [...kept, ...matching.filter((id) => !seen.has(id))];
}

type Value = EstimateValues[EstimateField];

interface Pending {
  count: number;
  latest: Value;
  confirmed: Value;
  failed: boolean;
}

/**
 * 行内の値の保存。画面へは先に反映し、同じタスクの保存は順番に送る。
 * 失敗して後続の保存がなければ、最後に保存できた値へ戻す。
 */
export function createFieldSaver(hooks: {
  send: (id: number, patch: Partial<EstimateValues>) => unknown;
  apply: (id: number, field: EstimateField, value: Value) => void;
  saving: (id: number, saving: boolean) => void;
  failed: (id: number, field: EstimateField) => void;
  saved: () => void;
}) {
  const chains = new Map<number, Promise<void>>();
  const pending = new Map<number, Map<EstimateField, Pending>>();

  return {
    save<F extends EstimateField>(
      id: number,
      field: F,
      value: EstimateValues[F],
      current: EstimateValues[F],
    ) {
      const fields = pending.get(id) ?? new Map<EstimateField, Pending>();
      pending.set(id, fields);
      const p = fields.get(field) ?? {
        count: 0,
        latest: current,
        confirmed: current,
        failed: false,
      };
      fields.set(field, p);
      p.count += 1;
      p.latest = value;
      hooks.apply(id, field, value);
      hooks.saving(id, true);

      const next = (chains.get(id) ?? Promise.resolve()).then(async () => {
        try {
          await hooks.send(id, { [field]: value });
          p.confirmed = value;
          p.failed = false;
        } catch {
          p.failed = true;
        }
        p.count -= 1;
        if (p.count > 0) return;
        fields.delete(field);
        if (p.failed) {
          hooks.apply(id, field, p.confirmed);
          hooks.failed(id, field);
        }
        if (fields.size === 0) {
          pending.delete(id);
          hooks.saving(id, false);
          hooks.saved();
        }
      });
      chains.set(id, next);
      return next;
    },
    /** 取り直した一覧に、保存中の値を重ねる(古い値で画面が戻らないように) */
    overlay<T extends EstimateTask>(task: T): T {
      const fields = pending.get(task.id);
      if (!fields) return task;
      const out = { ...task };
      for (const [field, p] of fields)
        Object.assign(out, { [field]: p.latest });
      return out;
    },
  };
}

// 「AIに提案してもらう」は3枠割り当てに移ってから開く(AI提案の画面がそこにあるため)
let aiLaunchRequested = false;

export const requestAiLaunch = () => {
  aiLaunchRequested = true;
};

/** 起動の依頼があれば true を返して取り消す */
export function consumeAiLaunch(): boolean {
  const requested = aiLaunchRequested;
  aiLaunchRequested = false;
  return requested;
}
