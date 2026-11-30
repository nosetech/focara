"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch } from "@/lib/api";
import { arrangeFixed } from "@/lib/order";
import {
  COLUMNS,
  DAY_FILTERS,
  DAY_TYPE_LABEL,
  autoFilterNote,
  insertAt,
  isAssignable,
  isCandidate,
  isHoliday,
  matchesDayFilter,
  slotTasks,
  totalEstimate,
  unslotted,
  type AssignTask,
  type Column,
  type DayFilter,
} from "@/lib/assign";
import type { Holiday } from "@/lib/holidays";
import { formatEstimate } from "@/lib/inbox";
import { formatClock, toDateParam, type TimeSlot } from "@/lib/run";
import { useOrganize } from "./OrganizeContext";
import { TaskDetailHost } from "./TaskDetailHost";
import { useTaskDetailSync } from "./useTaskDetailSync";
import { OrganizeError, OrganizeLoading } from "./OrganizeStates";
import { TASK_ADDED_EVENT } from "./QuickAdd";
import { HabitBadge } from "./HabitBadge";
import styles from "./AssignScreen.module.css";

type Load = "loading" | "error" | "ready";

/** 整理画面の3枠割り当て。候補を午前中・午後・夜へドラッグ(またはボタン)で割り当て、枠内で並べ替える。 */
export function AssignScreen() {
  // 今日の日付はハイドレーション後に決まる。それまでは読み込み中として扱う
  const { date } = useOrganize();
  if (!date) return <OrganizeLoading />;
  return <AssignScreenBody date={date} />;
}

function AssignScreenBody({ date }: { date: Date }) {
  const { projects, refreshCounts, showToast } = useOrganize();
  const day = toDateParam(date);
  const [candidates, setCandidates] = useState<AssignTask[]>([]);
  const [scheduled, setScheduled] = useState<AssignTask[]>([]);
  const [load, setLoad] = useState<Load>("loading");
  const [dragId, setDragId] = useState<number | null>(null);
  const [over, setOver] = useState<{ col: Column; index?: number } | null>(
    null,
  );
  const [selId, setSelId] = useState<number | null>(null);
  // 選択日の休日(祝日・独自休日)。取得できないときは空のまま(土日だけで判定する)
  const [dayHolidays, setDayHolidays] = useState<Holiday[]>([]);
  // 未割り当て列の種別フィルタ。日付を変えたら既定(auto)に戻すため、選んだ日と組で持つ
  const [picked, setPicked] = useState<DayFilter>("auto");
  const [pickedDay, setPickedDay] = useState(day);
  const filter = pickedDay === day ? picked : "auto";
  const setFilter = (f: DayFilter) => {
    setPicked(f);
    setPickedDay(day);
  };
  const busy = useRef(false);

  const fetchAll = useCallback(
    async (initial: boolean) => {
      if (initial) setLoad("loading");
      try {
        const [next, onDay, hols] = await Promise.all([
          apiFetch<AssignTask[]>("/tasks", { query: { status: "next" } }),
          apiFetch<AssignTask[]>("/schedule", {
            query: { date: day, include_done: true },
          }),
          // 休日の取得に失敗しても画面は出す(土日だけで判定する)
          apiFetch<Holiday[]>("/holidays", {
            query: { start: day, end: day },
          }).catch(() => [] as Holiday[]),
        ]);
        setCandidates(next.filter(isCandidate));
        setDayHolidays(hols);
        // キャンセルした習慣の子は出さない
        setScheduled(onDay.filter((t) => t.status !== "cancelled"));
        setLoad("ready");
      } catch {
        if (initial) setLoad("error");
        else showToast({ msg: "更新できませんでした。もう一度お試しください" });
      }
    },
    [day, showToast],
  );

  const { onSaved, refreshNow } = useTaskDetailSync(() => {
    void fetchAll(false);
    refreshCounts();
  });

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void fetchAll(true);
  }, [fetchAll]);

  useEffect(() => {
    const onAdded = () => void fetchAll(false);
    window.addEventListener(TASK_ADDED_EVENT, onAdded);
    return () => window.removeEventListener(TASK_ADDED_EVENT, onAdded);
  }, [fetchAll]);

  const projectName = (id: number | null) =>
    projects.find((p) => p.id === id)?.name ?? "";

  const move = useCallback(
    async (task: AssignTask, target: Column, index?: number) => {
      if (busy.current) return;
      busy.current = true;
      try {
        if (target === "none") {
          if (isCandidate(task)) return;
          await apiFetch(`/tasks/${task.id}/schedule`, { method: "DELETE" });
        } else {
          const slot = slotTasks(scheduled, target);
          const here = slot.map((t) => t.id);
          // 予定時刻ありのタスクは、その位置の中で開始時刻順に直してから送る
          const arranged = (ids: number[]) => {
            const byId = new Map(
              [...slot, task].map((t) => [t.id, t] as const),
            );
            return arrangeFixed(
              ids.map((id) => byId.get(id) as AssignTask),
            ).map((t) => t.id);
          };
          const inSlot =
            task.scheduled_date === day && task.time_slot === target;
          if (!inSlot) {
            await apiFetch(`/tasks/${task.id}/schedule`, {
              method: "PUT",
              body: { scheduled_date: day, time_slot: target },
            });
            here.push(task.id);
          }
          await apiFetch("/schedule/order", {
            method: "PUT",
            body: {
              scheduled_date: day,
              time_slot: target,
              task_ids: arranged(insertAt(here, task.id, index)),
            },
          });
        }
        refreshCounts();
      } catch {
        showToast({ msg: "割り当てできませんでした。もう一度お試しください" });
      } finally {
        busy.current = false;
        await fetchAll(false);
      }
    },
    [day, scheduled, fetchAll, refreshCounts, showToast],
  );

  if (load === "loading") return <OrganizeLoading />;
  if (load === "error")
    return (
      <OrganizeError label="3枠割り当て" onRetry={() => void fetchAll(true)} />
    );

  const all = [...candidates, ...scheduled];
  const dragged = all.find((t) => t.id === dragId);
  const noSlot = unslotted(scheduled);
  const holiday = isHoliday(day, new Set(dayHolidays.map((h) => h.date)));
  // 種別で絞り込むのは候補だけ(この日・時間帯未設定はその日に予定したものなので常に出す)
  const shown = candidates.filter((t) => matchesDayFilter(t, filter, holiday));
  const hiddenCount = candidates.length - shown.length;
  const columns = COLUMNS.map((c) => ({
    ...c,
    tasks:
      c.key === "none"
        ? [...noSlot, ...shown]
        : slotTasks(scheduled, c.key as TimeSlot),
  }));

  const renderCard = (t: AssignTask, i: number, key: Column) => (
    <div
      key={t.id}
      className={styles.card}
      draggable={isAssignable(t)}
      title={
        isAssignable(t)
          ? undefined
          : "予定時刻のあるタスクは動かせません。日付はタスク詳細で変更します"
      }
      data-drag={dragId === t.id ? "" : undefined}
      data-selected={selId === t.id ? "" : undefined}
      onClick={() => setSelId(t.id)}
      data-drop={
        over?.col === key && over.index === i && dragId !== t.id
          ? ""
          : undefined
      }
      style={
        t.status === "done"
          ? { textDecoration: "line-through", opacity: 0.5 }
          : undefined
      }
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", String(t.id));
        setDragId(t.id);
      }}
      onDragEnd={() => {
        setDragId(null);
        setOver(null);
      }}
      onDragOver={(e) => {
        if (key === "none") return;
        e.preventDefault();
        e.stopPropagation();
        setOver({ col: key, index: i });
      }}
      onDrop={key === "none" ? undefined : drop(key, i)}
    >
      <div className={styles.title}>
        {t.title}
        {t.habit_id != null && <HabitBadge />}
      </div>
      <div className={styles.meta}>
        {key === "none" && isCandidate(t) && t.day_type && (
          <span className={styles.tag} title="曜日種別">
            {DAY_TYPE_LABEL[t.day_type]}
          </span>
        )}
        <span>{projectName(t.project_id) || "プロジェクトなし"}</span>
        <span className={styles.mono}>
          {t.fixed_at && `${formatClock(t.fixed_at)} · `}
          {formatEstimate(t.estimate_minutes)}
        </span>
      </div>
      {key === "none" && (
        <div className={styles.slotBtns}>
          {COLUMNS.filter((x) => x.key !== "none").map((s) => (
            <button
              key={s.key}
              className={styles.slotBtn}
              onClick={(e) => {
                e.stopPropagation();
                void move(t, s.key);
              }}
            >
              {s.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );

  const drop = (col: Column, index?: number) => (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setOver(null);
    setDragId(null);
    if (dragged) void move(dragged, col, index);
  };

  return (
    <>
      <div className={styles.grid}>
        {columns.map((c) => (
          <div
            key={c.key}
            className={styles.col}
            data-none={c.key === "none" ? "" : undefined}
            data-dragging={dragId !== null ? "" : undefined}
            data-over={over?.col === c.key ? "" : undefined}
            onDragOver={(e) => {
              e.preventDefault();
              setOver((o) => (o?.col === c.key ? o : { col: c.key }));
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node))
                setOver(null);
            }}
            onDrop={drop(c.key)}
          >
            <div className={styles.head}>
              <span className={styles.name}>{c.label}</span>
              <span className={styles.count}>
                {c.tasks.length}件 · 合計{" "}
                <span className={styles.mono}>
                  {formatEstimate(
                    totalEstimate(c.tasks.filter((t) => t.status !== "done")),
                  ) || "0分"}
                </span>
              </span>
            </div>
            {c.key === "none" && (
              <div className={styles.filter}>
                <div
                  className={styles.filterSeg}
                  role="group"
                  aria-label="候補の曜日種別"
                >
                  {DAY_FILTERS.map((f) => (
                    <button
                      key={f.key}
                      aria-pressed={filter === f.key}
                      data-on={filter === f.key ? "" : undefined}
                      onClick={() => setFilter(f.key)}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
                {filter === "auto" && (
                  <div className={styles.filterNote}>
                    <span className={styles.tag}>
                      {holiday ? "休日" : "平日"}
                    </span>
                    <span className={styles.filterText}>
                      {autoFilterNote(day, holiday, dayHolidays[0]?.name)}
                    </span>
                  </div>
                )}
              </div>
            )}
            {c.key === "none" && noSlot.length > 0 && (
              <>
                <div className={styles.unslotGroup}>
                  <div className={styles.groupHead}>
                    <span>この日・時間帯未設定</span>
                    <span className={styles.count}>
                      <span className={styles.mono}>{noSlot.length}</span>件
                    </span>
                  </div>
                  {noSlot.map((t, i) => renderCard(t, i, c.key))}
                </div>
                <div className={styles.groupHead} data-candidate="">
                  <span>候補</span>
                  <span className={styles.count}>
                    <span className={styles.mono}>{shown.length}</span>件
                  </span>
                </div>
              </>
            )}
            {(c.key === "none" ? shown : c.tasks).map((t, i) =>
              renderCard(t, i, c.key),
            )}
            {c.key === "none" &&
              candidates.length > 0 &&
              shown.length === 0 && (
                <div className={styles.filteredEmpty}>
                  この種別の候補はありません
                </div>
              )}
            {c.key === "none" && hiddenCount > 0 && (
              <button
                className={styles.showAll}
                title="曜日種別の絞り込みを「すべて」にする"
                onClick={() => setFilter("all")}
              >
                他の種別 <span className={styles.mono}>{hiddenCount}</span>件
              </button>
            )}
            {(c.key === "none"
              ? noSlot.length === 0 && candidates.length === 0
              : c.tasks.length === 0) && (
              <div className={styles.empty}>
                {c.key === "none"
                  ? "未割り当てのタスクはありません"
                  : "ここにドラッグして割り当て"}
              </div>
            )}
          </div>
        ))}
      </div>
      <TaskDetailHost
        taskId={selId}
        onClose={() => {
          setSelId(null);
          refreshNow();
        }}
        onSaved={onSaved}
      />
    </>
  );
}
