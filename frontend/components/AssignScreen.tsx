"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { apiFetch } from "@/lib/api";
import {
  DEFAULT_AI_DAYS,
  HIGHLIGHT_MS,
  MAX_AI_DAYS,
  isAiTarget,
  selectableForAi,
} from "@/lib/aiSuggest";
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
import { consumeAiLaunch } from "@/lib/estimate";
import type { Holiday } from "@/lib/holidays";
import { formatEstimate } from "@/lib/inbox";
import { formatClock, toDateParam, type TimeSlot } from "@/lib/run";
import { useOrganize } from "./OrganizeContext";
import { TaskDetailHost, useIsDesktop } from "./TaskDetailHost";
import { AiSuggestPanel } from "./AiSuggestPanel";
import { AiSuggestButton, AiSuggestLauncher } from "./AiSuggestLauncher";
import { useAiSuggestion } from "./useAiSuggestion";
import { useTaskDetailSync } from "./useTaskDetailSync";
import { OrganizeError, OrganizeLoading } from "./OrganizeStates";
import { TASK_ADDED_EVENT } from "./QuickAdd";
import { HabitBadge } from "./HabitBadge";
import { ReadingBadge } from "./ReadingBadge";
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
  const { projects, refreshCounts, showToast, toolbarEl, panelEl } =
    useOrganize();
  const day = toDateParam(date);
  const desktop = useIsDesktop();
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
  // 未割り当て列の種別フィルタ。日付を変えたら既定(auto)に戻す(A→B→A と往復しても戻ったまま)
  const [filter, setFilter] = useState<DayFilter>("auto");
  const [filterDay, setFilterDay] = useState(day);
  // 未割り当て列でチェックしたタスク(AIに提案してもらう対象)。日付を変えたら外す
  const [checked, setChecked] = useState<number[]>([]);
  if (filterDay !== day) {
    setFilterDay(day);
    setFilter("auto");
    setChecked([]);
  }
  const [aiOpen, setAiOpen] = useState(false);
  const [popOpen, setPopOpen] = useState(false);
  const [popAnchor, setPopAnchor] = useState<DOMRect | null>(null);
  const [aiScope, setAiScope] = useState<"all" | "sel">("all");
  const [aiDays, setAiDays] = useState(DEFAULT_AI_DAYS);
  // 起動ポップオーバーの件数の読み込み状態
  const [tasksLoad, setTasksLoad] = useState<"loading" | "error" | "ready">(
    "loading",
  );
  const [starting, setStarting] = useState(false);
  // 反映したタスクのカードを短くハイライトする
  const [hl, setHl] = useState<number[]>([]);
  const hlTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(hlTimer.current), []);
  const aiButton = useRef<HTMLButtonElement>(null);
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

  const today = toDateParam(new Date());
  const ai = useAiSuggestion({
    today,
    projectName,
    onApplied: (ids) => {
      clearTimeout(hlTimer.current);
      setHl(ids);
      hlTimer.current = setTimeout(() => setHl([]), HIGHLIGHT_MS);
      showToast({ msg: `${ids.length}件を3枠割り当てに反映しました` });
      void fetchAll(false);
      refreshCounts();
    },
  });

  const openPop = () => {
    setPopAnchor(aiButton.current?.getBoundingClientRect() ?? null);
    setPopOpen(true);
    setTasksLoad("loading");
    ai.loadTasks()
      .then(() => setTasksLoad("ready"))
      // 件数を出せなくても作成はできる(対象はバックエンドが決める)
      .catch(() => setTasksLoad("error"));
  };

  // チェックのうち、いま未割り当て列にあるもの(割り当て済みになったものは数えない)
  const unassignedIds = new Set(
    [...candidates, ...unslotted(scheduled)].map((t) => t.id),
  );
  const byId = new Map(
    [...candidates, ...scheduled].map((t) => [t.id, t] as const),
  );
  // 予定時刻が選んだ期間の外・過去のタスクはバックエンドで対象にできない(422)ので除く
  const selected = checked.filter((id) => {
    const t = byId.get(id);
    return unassignedIds.has(id) && !!t && selectableForAi(t, today, aiDays);
  });

  const startAi = async () => {
    const ids = aiScope === "sel" && selected.length ? selected : null;
    setStarting(true);
    const err = await ai.start(ids, aiDays);
    setStarting(false);
    if (err) {
      showToast({ msg: err });
      return;
    }
    setPopOpen(false);
    setSelId(null);
    setAiOpen(true);
    if (ids) {
      setChecked([]);
      setAiScope("all");
    }
  };

  const closePop = useCallback(() => setPopOpen(false), []);

  const retryAi = async () => {
    const err = await ai.retry();
    if (err) showToast({ msg: err });
  };

  const recreateAi = () => {
    ai.clear();
    setAiOpen(false);
    openPop();
  };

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

  // 「見積・優先度」の「AIに提案してもらう」から来たときは、ボタンを押した状態にする
  useEffect(() => {
    if (load === "loading" || !toolbarEl || !consumeAiLaunch()) return;
    if (load === "ready")
      requestAnimationFrame(() => aiButton.current?.click());
  }, [load, toolbarEl]);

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

  const toggleCheck = (id: number) =>
    setChecked((xs) =>
      xs.includes(id) ? xs.filter((x) => x !== id) : [...xs, id],
    );

  const checkbox = (t: AssignTask) => {
    const on = checked.includes(t.id);
    return (
      <button
        role="checkbox"
        aria-checked={on}
        aria-label={`「${t.title}」を選択`}
        draggable={false}
        className={styles.check}
        data-on={on ? "" : undefined}
        data-any={checked.length > 0 ? "" : undefined}
        onClick={(e) => {
          e.stopPropagation();
          toggleCheck(t.id);
        }}
      >
        <span className={styles.checkBox}>
          {on && (
            <svg
              width="11"
              height="11"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="3.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M5 12.5l4.5 4.5L19 7.5" />
            </svg>
          )}
        </span>
      </button>
    );
  };

  const renderCard = (t: AssignTask, i: number, key: Column) => {
    const canCheck =
      // 習慣の子はAI提案の対象にしない(バックエンドの既定の対象と同じ)
      key === "none" &&
      t.habit_id == null &&
      selectableForAi(t, today, MAX_AI_DAYS) &&
      t.status !== "done" &&
      t.status !== "cancelled";
    return (
      <div
        key={t.id}
        className={styles.card}
        data-checkable={canCheck ? "" : undefined}
        data-hl={hl.includes(t.id) ? "" : undefined}
        draggable={isAssignable(t)}
        title={
          isAssignable(t)
            ? undefined
            : "予定時刻のあるタスクは動かせません。日付はタスク詳細で変更します"
        }
        data-drag={dragId === t.id ? "" : undefined}
        data-selected={selId === t.id ? "" : undefined}
        onClick={() => {
          setSelId(t.id);
          setAiOpen(false);
        }}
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
        {canCheck && desktop && checkbox(t)}
        <div className={styles.titleRow}>
          {canCheck && !desktop && checkbox(t)}
          <div className={styles.title}>
            {t.title}
            {t.habit_id != null && <HabitBadge />}
          </div>
        </div>
        <div className={styles.meta}>
          {t.book_id != null && (
            // 完了の取り消し線がバッジの文字に及ばないように、1段包む
            <span>
              <ReadingBadge />
            </span>
          )}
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
  };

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
                {selected.length > 0 && (
                  <div
                    role="region"
                    aria-label="選択中のタスク"
                    className={styles.selBar}
                  >
                    <span aria-live="polite" className={styles.selCount}>
                      <span className={styles.selNum}>{selected.length}</span>
                      件選択中
                    </span>
                    <button
                      className={styles.selAi}
                      onClick={() => {
                        setAiScope("sel");
                        openPop();
                      }}
                    >
                      <svg
                        width="13"
                        height="13"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.8"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <path d="M11 3.5l1.7 4.6 4.6 1.7-4.6 1.7L11 16.1l-1.7-4.6L4.7 9.8l4.6-1.7z" />
                        <path d="M18 14.5l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z" />
                      </svg>
                      AIに提案
                    </button>
                    <span aria-hidden="true" className={styles.selDot}>
                      ·
                    </span>
                    <button
                      className={styles.selClear}
                      onClick={() => setChecked([])}
                    >
                      選択解除
                    </button>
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
      {toolbarEl &&
        createPortal(
          <AiSuggestButton
            buttonRef={aiButton}
            busy={ai.busy}
            pendingCount={ai.pendingCount}
            expanded={popOpen || (aiOpen && !!ai.view)}
            onClick={() => {
              if (ai.view) {
                setSelId(null);
                setAiOpen(true);
              } else openPop();
            }}
          />,
          toolbarEl,
        )}
      {popOpen && (
        <AiSuggestLauncher
          anchor={popAnchor}
          desktop={desktop}
          allCount={
            tasksLoad === "ready"
              ? ai.tasks.filter((t) => isAiTarget(t, today, aiDays)).length
              : null
          }
          loading={tasksLoad === "loading"}
          selCount={selected.length}
          scope={aiScope}
          days={aiDays}
          starting={starting}
          onScope={setAiScope}
          onDays={setAiDays}
          onStart={() => void startAi()}
          onClose={closePop}
        />
      )}
      {aiOpen &&
        ai.view &&
        (() => {
          const panel = (
            <AiSuggestPanel
              key={ai.jobId ?? undefined}
              variant={desktop ? "panel" : "sheet"}
              view={ai.view}
              onPatch={ai.patch}
              onAll={ai.setAll}
              onApply={() => void ai.apply()}
              onCancel={() => void ai.cancel()}
              onRetry={() => void retryAi()}
              onRecreate={recreateAi}
              onClose={() => setAiOpen(false)}
            />
          );
          if (!desktop) return panel;
          return panelEl && createPortal(panel, panelEl);
        })()}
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
