"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, apiFetch } from "@/lib/api";
import {
  POLL_MS,
  addDaysYmd,
  applyPayload,
  buildItems,
  createdLabel,
  dayLoads,
  errorKind,
  jobPhase,
  mergeApplyResults,
  pendingAccepted,
  queueAhead,
  scopeLabel,
  type ApplyItemResult,
  type JobStatus,
  type ReviewItem,
  type SuggestTask,
  type SuggestionJob,
} from "@/lib/aiSuggest";
import type { AiPanelView } from "./AiSuggestPanel";

/** 作成した提案ジョブ(画面を移動・再読み込みしても開けるように保存する) */
const STORAGE_KEY = "focara.aiScheduleJob";

interface Saved {
  id: number;
  /** null は「日付・枠が未設定のタスク」(全件) */
  taskIds: number[] | null;
  days: number;
}

function readSaved(): Saved | null {
  try {
    const v = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");
    return v && typeof v.id === "number" ? (v as Saved) : null;
  } catch {
    return null;
  }
}

function writeSaved(v: Saved | null) {
  try {
    if (v) localStorage.setItem(STORAGE_KEY, JSON.stringify(v));
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    // 保存できなくても、この画面の中では使える
  }
}

const done = (s: JobStatus) => s !== "pending" && s !== "running";

/**
 * 3枠割り当ての「AIに提案してもらう」の状態(ジョブの作成・ポーリング・確認・反映)。
 * today は YYYY-MM-DD。onApplied は反映に成功したタスクの id を受け取る。
 */
export function useAiSuggestion({
  today,
  projectName,
  onApplied,
}: {
  today: string;
  projectName: (id: number | null) => string;
  onApplied: (taskIds: number[]) => void;
}) {
  const [saved, setSaved] = useState<Saved | null>(null);
  const [job, setJob] = useState<SuggestionJob | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [items, setItems] = useState<ReviewItem[]>([]);
  const [tasks, setTasks] = useState<SuggestTask[]>([]);
  const [queue, setQueue] = useState(0);
  const [connLost, setConnLost] = useState(false);
  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState(false);
  const [applyDone, setApplyDone] = useState<number | null>(null);
  // 画面のプロジェクト名などが変わってもポーリングを張り直さない
  const ref = useRef({ today, projectName, onApplied });
  useEffect(() => {
    ref.current = { today, projectName, onApplied };
  });

  const loadTasks = useCallback(async () => {
    const ts = await apiFetch<SuggestTask[]>("/tasks");
    setTasks(ts);
    return ts;
  }, []);

  const clear = useCallback(() => {
    writeSaved(null);
    setSaved(null);
    setJob(null);
    setItems([]);
    setConnLost(false);
    setApplying(false);
    setApplyError(false);
    setApplyDone(null);
    setRestoring(false);
  }, []);

  /** ジョブが終わったら、確認の行を作る(stale なら捨てる。別のジョブに替わった後に書かないため) */
  const settle = useCallback(
    async (j: SuggestionJob, stale: () => boolean) => {
      if (j.status !== "succeeded") return;
      const ts = await loadTasks();
      if (stale()) return;
      const { today: t, projectName: pn } = ref.current;
      setItems(buildItems(j, ts, pn, t));
    },
    [loadTasks],
  );

  // 保存してあるジョブを開き直す(反映し終えた・空・キャンセルしたものは捨てる)
  useEffect(() => {
    const s = readSaved();
    if (!s) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSaved(s);
    setRestoring(true);
    let stop = false;
    apiFetch<SuggestionJob>(`/ai/jobs/${s.id}`)
      .then(async (j) => {
        if (stop) return;
        const sugs = j.result?.suggestions ?? [];
        const applied = j.result?.applied ?? {};
        const jobToday = j.params?.today;
        // 提案の期間が過ぎたジョブは、日付が過去になっているので開き直さない
        const expired =
          !!jobToday &&
          addDaysYmd(jobToday, (j.params?.days ?? 14) - 1) < ref.current.today;
        const finished =
          expired ||
          j.status === "cancelled" ||
          (j.status === "succeeded" &&
            sugs.every((x) => String(x.task_id) in applied));
        if (finished) {
          clear();
          return;
        }
        await settle(j, () => stop);
        if (stop) return;
        setJob(j);
        setRestoring(false);
      })
      .catch((e) => {
        if (stop) return;
        if (e instanceof ApiError && e.status === 404) clear();
        else setRestoring(false);
      });
    return () => {
      stop = true;
    };
  }, [clear, settle]);

  // 待機中・実行中はポーリングで状態を取る(SSEは使わない)
  const jobId = saved?.id ?? null;
  const active = jobId !== null && (!job || !done(job.status)) && !restoring;
  useEffect(() => {
    if (!active || jobId === null) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        const j = await apiFetch<SuggestionJob>(`/ai/jobs/${jobId}`);
        if (stop) return;
        if (j.status === "pending") {
          const all = await apiFetch<{ id: number; status: JobStatus }[]>(
            "/ai/jobs",
            { query: { limit: 100 } },
          ).catch(() => []);
          if (!stop) setQueue(queueAhead(jobId, all));
        }
        if (done(j.status)) await settle(j, () => stop);
        if (stop) return;
        setConnLost(false);
        setJob(j);
        if (done(j.status)) return;
      } catch (e) {
        if (stop) return;
        if (e instanceof ApiError && e.status === 404) {
          clear();
          return;
        }
        setConnLost(true);
      }
      timer = setTimeout(tick, POLL_MS);
    };
    void tick();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [active, jobId, settle, clear]);

  /** 提案ジョブを作る。失敗したらエラーメッセージを返す */
  const start = useCallback(
    async (taskIds: number[] | null, days: number): Promise<string | null> => {
      try {
        const res = await apiFetch<{ job_id: number; target_count: number }>(
          "/ai/suggestions/schedule",
          {
            method: "POST",
            body: taskIds ? { task_ids: taskIds, days } : { days },
          },
        );
        const s = { id: res.job_id, taskIds, days };
        clear();
        writeSaved(s);
        setSaved(s);
        setQueue(0);
        return null;
      } catch (e) {
        return e instanceof ApiError && e.status < 500
          ? e.message
          : "提案を作成できませんでした。もう一度お試しください";
      }
    },
    [clear],
  );

  const cancel = useCallback(async () => {
    if (jobId === null) return;
    try {
      setJob(
        await apiFetch<SuggestionJob>(`/ai/jobs/${jobId}/cancel`, {
          method: "POST",
        }),
      );
    } catch {
      // すでに実行中になった(409)などは、次のポーリングで最新の状態になる
    }
  }, [jobId]);

  const retry = useCallback(async () => {
    if (!saved) return null;
    return start(saved.taskIds, saved.days);
  }, [saved, start]);

  const patch = useCallback((taskId: number, p: Partial<ReviewItem>) => {
    setItems((xs) =>
      xs.map((i) =>
        i.taskId === taskId
          ? // 編集し直した行は、失敗の表示を消す
            { ...i, ...p, failed: false, failReason: "" }
          : i,
      ),
    );
  }, []);

  const setAll = useCallback((accept: boolean) => {
    setItems((xs) => xs.map((i) => (i.applied ? i : { ...i, accept })));
  }, []);

  const apply = useCallback(async () => {
    if (jobId === null || applying) return;
    const body = applyPayload(items);
    if (!body.length) return;
    setApplying(true);
    setApplyError(false);
    try {
      const res = await apiFetch<{ results: ApplyItemResult[] }>(
        `/ai/suggestions/schedule/${jobId}/apply`,
        { method: "POST", body: { items: body } },
      );
      const ok = res.results.filter((r) => r.ok).map((r) => r.task_id);
      setItems((xs) => mergeApplyResults(xs, res.results));
      setApplyDone((n) => (n ?? 0) + ok.length);
      if (ok.length) ref.current.onApplied(ok);
      void loadTasks().catch(() => {});
    } catch {
      setApplyError(true);
    } finally {
      setApplying(false);
    }
  }, [jobId, applying, items, loadTasks]);

  const phase = restoring
    ? "loading"
    : job
      ? jobPhase(job)
      : jobId !== null
        ? "pending"
        : null;
  const days = job?.params?.days ?? saved?.days ?? 14;
  const jobToday = job?.params?.today ?? today;
  const minDate = jobToday > today ? jobToday : today;
  const targets = job?.params?.targets?.length;

  const view: AiPanelView | null = phase
    ? {
        phase,
        createdLabel: job ? createdLabel(job.created_at) : "",
        scopeLabel: targets != null ? scopeLabel(targets, days) : "",
        today,
        minDate,
        maxDate: [addDaysYmd(jobToday, days - 1), minDate].sort()[1],
        queueAhead: queue,
        startedAt: job?.started_at ?? null,
        errKind: errorKind(job?.error ?? null),
        errDetail: job?.error ?? "",
        warnings: (job?.result?.warnings ?? []).map((w) => w.message),
        items,
        loads: dayLoads(items, tasks),
        applyDone,
        applying,
        applyError,
        connLost,
      }
    : null;

  return {
    jobId,
    view,
    busy: phase === "pending" || phase === "running",
    pendingCount: phase === "review" ? pendingAccepted(items).length : 0,
    tasks,
    loadTasks,
    start,
    cancel,
    retry,
    clear,
    patch,
    setAll,
    apply,
  };
}
