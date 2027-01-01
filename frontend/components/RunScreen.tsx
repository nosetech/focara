"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
  type RefObject,
  type ReactNode,
} from "react";
import { DEFAULT_DAY_END_HOUR, apiFetch, fetchDayEndHour } from "@/lib/api";
import {
  SLOTS,
  SWIPE_THRESHOLD,
  SLOT_LABEL,
  buildRunView,
  completedSlots,
  currentSlot,
  canCancel,
  dragOffset,
  formatDateLabel,
  formatMinutes,
  formatNow,
  isDayOver,
  progressPercent,
  slotFinishedBanner,
  moveBody,
  postponeBody,
  restoreBody,
  somedayBody,
  tomorrowParam,
  toDateParam,
  type RunTask,
  type RunView,
  type TimeSlot,
} from "@/lib/run";
import { formatRange, overlappingIds } from "@/lib/fixed";
import { priorityLabel } from "@/lib/inbox";
import { TaskDetail } from "./TaskDetail";
import { Toast, type ToastMessage } from "./Toast";
import { ErrorState, LoadingState } from "./StateView";
import { HabitBadge } from "./HabitBadge";
import { ReadingBadge } from "./ReadingBadge";
import { TagChips } from "./TagChips";
import { RunProperties, type RunPropertiesHandle } from "./RunProperties";
import { useShell } from "./ShellContext";
import { RunReadingMemo, type RunReadingMemoHandle } from "./RunReadingMemo";
import Link from "next/link";
import { ThemeIconButton } from "./ThemeIconButton";
import { MarkdownView } from "./MarkdownView";
import styles from "./RunScreen.module.css";

type Load =
  | { state: "loading" }
  | { state: "error" }
  | { state: "ready"; tasks: RunTask[]; projects: Map<number, ProjectInfo> };

type ProjectInfo = { name: string; tags: string[] };

const MAX_UPCOMING = 6;
const TOAST_MS = 4000;
const TAP_SLOP = 8;
const MEMO_SAVE_FAILED = "メモを保存できませんでした";

function estimate(t: RunTask) {
  return t.estimate_minutes != null ? `${t.estimate_minutes}分` : "";
}

export function RunScreen() {
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [now, setNow] = useState<Date | null>(null);

  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [busy, setBusy] = useState(false);
  const [detailId, setDetailId] = useState<number | null>(null);
  const [resumed, setResumed] = useState(false);
  const [dayEndHour, setDayEndHour] = useState(DEFAULT_DAY_END_HOUR);
  const [resched, setResched] = useState(false);
  const [addToday, setAddToday] = useState(false);
  const [propBlocked, setPropBlocked] = useState(false);
  const propsRef = useRef<RunPropertiesHandle>(null);
  const [memoBlocked, setMemoBlocked] = useState(false);
  const memoRef = useRef<RunReadingMemoHandle>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  /** 保存した読書メモ。保存より前に始めた取得の古い内容で上書きしないために使う。 */
  const memoWrites = useRef(
    new Map<number, { seq: number; memo: string | null }>(),
  );
  const memoSeq = useRef(0);

  const fetchAll = useCallback(async (silent = false) => {
    if (!silent) setLoad({ state: "loading" });
    const today = new Date();
    const startedAt = memoSeq.current;
    try {
      const [tasks, projects] = await Promise.all([
        apiFetch<RunTask[]>("/schedule", {
          query: { date: toDateParam(today), include_done: true },
        }),
        apiFetch<{ id: number; name: string; tags: string[] }[]>("/projects"),
      ]);
      setLoad({
        state: "ready",
        // キャンセルした習慣の子は実行画面に出さない
        tasks: tasks
          .filter((t) => t.status !== "cancelled")
          .map((t) => {
            const w = memoWrites.current.get(t.id);
            return w && w.seq > startedAt ? { ...t, memo: w.memo } : t;
          }),
        projects: new Map(
          projects.map((p) => [p.id, { name: p.name, tags: p.tags }]),
        ),
      });
    } catch {
      setLoad({ state: "error" });
    }
  }, []);

  const showToast = useCallback((next: ToastMessage) => {
    clearTimeout(toastTimer.current);
    setToast(next);
    toastTimer.current = setTimeout(() => setToast(null), TOAST_MS);
  }, []);

  /** 読書メモの保存結果を一覧にも反映する(入力欄が作り直されても古い値に戻らないように)。 */
  const onMemoSaved = useCallback((taskId: number, memo: string | null) => {
    memoWrites.current.set(taskId, { seq: ++memoSeq.current, memo });
    setLoad((l) =>
      l.state === "ready"
        ? {
            ...l,
            tasks: l.tasks.map((t) => (t.id === taskId ? { ...t, memo } : t)),
          }
        : l,
    );
  }, []);

  const onMemoLost = useCallback(
    () => showToast({ msg: MEMO_SAVE_FAILED }),
    [showToast],
  );

  /** 入力中の読書メモを保存する。保存できないときは知らせて false を返す。 */
  const flushMemo = useCallback(async () => {
    if (!memoRef.current || (await memoRef.current.flush())) return true;
    showToast({ msg: MEMO_SAVE_FAILED });
    return false;
  }, [showToast]);

  const complete = useCallback(
    async (task: RunTask) => {
      setBusy(true);
      try {
        // 入力中のプロパティの値を先に保存する。保存できないときは完了しない
        if (propsRef.current && !(await propsRef.current.flush())) {
          showToast({ msg: "プロパティの値を確認してください" });
          return;
        }
        if (!(await flushMemo())) return;
        await apiFetch(`/tasks/${task.id}/complete`, { method: "POST" });
        showToast({
          msg: "完了しました · 今日の記録に追加",
        });
        await fetchAll(true);
      } catch {
        showToast({ msg: "完了できませんでした。もう一度お試しください" });
      } finally {
        setBusy(false);
      }
    },
    [fetchAll, flushMemo, showToast],
  );

  /** 戻り値は成功したか(失敗時は呼び出し側でカードを元の位置に戻す)。 */
  const postpone = useCallback(
    async (task: RunTask): Promise<boolean> => {
      setBusy(true);
      try {
        // 次のタスクに切り替わると入力欄が消えるので、先に保存する
        if (!(await flushMemo())) return false;
        await apiFetch(`/tasks/${task.id}/postpone`, {
          method: "POST",
          body: postponeBody(new Date()),
        });
        showToast({
          msg: `「${task.title}」を後回しにしました`,
          undo: async () => {
            clearTimeout(toastTimer.current);
            setToast(null);
            try {
              await apiFetch(`/tasks/${task.id}`, {
                method: "PATCH",
                body: restoreBody(task),
              });
              await fetchAll(true);
            } catch {
              showToast({ msg: "元に戻せませんでした" });
            }
          },
        });
        await fetchAll(true);
        return true;
      } catch {
        showToast({ msg: "後回しにできませんでした。もう一度お試しください" });
        return false;
      } finally {
        setBusy(false);
      }
    },
    [fetchAll, flushMemo, showToast],
  );

  /** 習慣の子をキャンセルする。戻り値は成功したか。 */
  const cancelTask = useCallback(
    async (task: RunTask): Promise<boolean> => {
      setBusy(true);
      try {
        await apiFetch(`/tasks/${task.id}/transition`, {
          method: "POST",
          body: { status: "cancelled" },
        });
        showToast({
          msg: `「${task.title}」をキャンセルしました`,
          undo: async () => {
            clearTimeout(toastTimer.current);
            setToast(null);
            try {
              await apiFetch(`/tasks/${task.id}/transition`, {
                method: "POST",
                body: { status: "next" },
              });
              await fetchAll(true);
            } catch {
              showToast({ msg: "元に戻せませんでした" });
            }
          },
        });
        await fetchAll(true);
        return true;
      } catch {
        showToast({
          msg: "キャンセルできませんでした。もう一度お試しください",
        });
        return false;
      } finally {
        setBusy(false);
      }
    },
    [fetchAll, showToast],
  );

  /** 未完了タスクの予定を変える。date=翌日・別の日の午前中 / null=いつか。 */
  const reschedule = useCallback(
    async (task: RunTask, date: string | null) => {
      setBusy(true);
      try {
        if (date) {
          await apiFetch(`/tasks/${task.id}/postpone`, {
            method: "POST",
            body: moveBody(date),
          });
        } else {
          await apiFetch(`/tasks/${task.id}`, {
            method: "PATCH",
            body: somedayBody(),
          });
        }
        showToast({
          msg: date
            ? `「${task.title}」を${date === tomorrowParam(new Date()) ? "明日" : date}の午前中へ`
            : `「${task.title}」をいつかへ`,
        });
        await fetchAll(true);
      } catch {
        showToast({
          msg: "予定を変えられませんでした。もう一度お試しください",
        });
      } finally {
        setBusy(false);
      }
    },
    [fetchAll, showToast],
  );

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setNow(new Date());
    void fetchAll();
    void fetchDayEndHour().then(setDayEndHour);
    return () => clearTimeout(toastTimer.current);
  }, [fetchAll]);

  // 時計・時間帯を1分ごとに更新
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(id);
  }, []);

  const curTask =
    load.state === "ready" ? buildRunView(load.tasks).queue[0] : undefined;

  const curId = curTask?.id;
  const openDetail = useCallback(
    async (id: number) => {
      // いま着手のタスクは、詳細に最新のメモが出るように先に保存する
      if (id === curId && !(await flushMemo())) return;
      setDetailId(id);
    },
    [curId, flushMemo],
  );

  // デスクトップのショートカット: Enterで完了 / Sで後回し
  useEffect(() => {
    if (!curTask || busy || detailId != null) return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && /^(INPUT|TEXTAREA|SELECT|BUTTON|A)$/.test(el.tagName)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "Enter") {
        if (propBlocked || memoBlocked) return;
        e.preventDefault();
        void complete(curTask);
      } else if (e.key === "s" || e.key === "S") {
        e.preventDefault();
        void postpone(curTask);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [curTask, busy, detailId, complete, postpone, propBlocked, memoBlocked]);

  const slot: TimeSlot | null = now ? currentSlot(now) : null;
  const { openQuickAdd } = useShell();
  const headView = load.state === "ready" ? buildRunView(load.tasks) : null;
  const finishedSlots =
    load.state === "ready" ? completedSlots(load.tasks) : [];
  // 「いま着手」の画面を出しているか(出していなければ追加ボタンだけの下部バーを出す)
  const showsRun =
    !!headView &&
    headView.total > 0 &&
    headView.queue.length > 0 &&
    !(now && isDayOver(now, headView.queue.length, resumed, dayEndHour));

  return (
    <div className={styles.screen}>
      <header className={styles.header}>
        <Link
          href="/organize"
          className={styles.backLink}
          aria-label="整理画面に戻る"
        >
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M15 5l-7 7 7 7" />
          </svg>
          <span className={styles.backText}>整理画面</span>
        </Link>
        <span className={styles.vsep} />
        <div className={styles.date}>{now ? formatDateLabel(now) : ""}</div>
        <div className={styles.clock} suppressHydrationWarning>
          {now ? formatNow(now) : ""}
        </div>
        <div className={styles.slotMarks}>
          {SLOTS.map((s) => (
            <span
              key={s.key}
              data-on={s.key === slot ? "" : undefined}
              title={
                finishedSlots.includes(s.key)
                  ? `${s.label}の予定を終えました`
                  : s.key === slot
                    ? "現在の時間帯"
                    : undefined
              }
            >
              {finishedSlots.includes(s.key) && (
                <svg
                  className={styles.slotCheck}
                  width="10"
                  height="10"
                  viewBox="0 0 24 24"
                  fill="none"
                  strokeWidth="3"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M5 12.5l4.5 4.5L19 7.5" />
                </svg>
              )}
              {s.label}
              {finishedSlots.includes(s.key) && (
                <span className={styles.srOnly}>（終了）</span>
              )}
              {s.key === slot && (
                <span className={styles.srOnly}>（現在）</span>
              )}
            </span>
          ))}
        </div>
        <div className={styles.headSpacer} />
        {headView && headView.total > 0 && (
          <div className={styles.headProgress}>
            <span>
              <span className={styles.mono}>
                {headView.done.length}/{headView.total}
              </span>{" "}
              完了
            </span>
            <div className={styles.headBar}>
              <div
                style={{
                  width: `${progressPercent(headView.done.length, headView.total)}%`,
                }}
              />
            </div>
            <span>
              残り{" "}
              <span className={styles.mono}>
                {formatMinutes(headView.remainMinutes)}
              </span>
            </span>
          </div>
        )}
        <button
          type="button"
          className={styles.headAdd}
          onClick={openQuickAdd}
          aria-label="inboxに追加"
        >
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
          >
            <path d="M12 5v14M5 12h14" />
          </svg>
          inboxに追加
          <kbd>N</kbd>
        </button>
        <ThemeIconButton />
      </header>
      {load.state === "loading" && <LoadingState />}
      {load.state === "error" && (
        <ErrorState
          title="タスクを読み込めませんでした"
          onRetry={() => fetchAll()}
        />
      )}
      {load.state === "ready" && (
        <Ready
          tasks={load.tasks}
          projects={load.projects}
          slot={slot}
          busy={busy}
          propsRef={propsRef}
          propBlocked={propBlocked}
          onPropBlocked={setPropBlocked}
          memoRef={memoRef}
          memoBlocked={memoBlocked}
          onMemoBlocked={setMemoBlocked}
          onMemoSaved={onMemoSaved}
          onMemoLost={onMemoLost}
          onComplete={complete}
          onPostpone={postpone}
          onCancel={cancelTask}
          onOpenDetail={(id) => void openDetail(id)}
          now={now}
          resumed={resumed}
          dayEndHour={dayEndHour}
          onResume={() => setResumed(true)}
          onResched={() => setResched(true)}
          onAddToday={() => setAddToday(true)}
        />
      )}
      {resched && load.state === "ready" && (
        <ReschedSheet
          tasks={buildRunView(load.tasks).queue}
          busy={busy}
          onMove={reschedule}
          onClose={() => setResched(false)}
        />
      )}
      {addToday && (
        <AddTodaySheet
          initialSlot={slot ?? "morning"}
          onClose={() => setAddToday(false)}
          onAdded={() => {
            setAddToday(false);
            showToast({ msg: "今日の予定に追加しました" });
            void fetchAll(true);
          }}
        />
      )}
      {detailId != null && (
        <TaskDetail
          key={detailId}
          taskId={detailId}
          onClose={() => {
            setDetailId(null);
            void fetchAll(true);
          }}
        />
      )}
      {!showsRun && (
        <div className={styles.addOnlyBar}>
          <AddButton />
        </div>
      )}
      <Toast toast={toast} />
    </div>
  );
}

/** モバイルの下部バーのinbox追加ボタン(デスクトップはヘッダーにある)。 */
function AddButton() {
  const { openQuickAdd } = useShell();
  return (
    <button
      type="button"
      className={styles.addBtn}
      onClick={openQuickAdd}
      aria-label="inboxに追加"
    >
      <svg
        width="24"
        height="24"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
      >
        <path d="M12 5v14M5 12h14" />
      </svg>
    </button>
  );
}

function Ready({
  tasks,
  projects,
  slot,
  busy,
  propsRef,
  propBlocked,
  onPropBlocked,
  memoRef,
  memoBlocked,
  onMemoBlocked,
  onMemoSaved,
  onMemoLost,
  onComplete,
  onPostpone,
  onCancel,
  onOpenDetail,
  now,
  resumed,
  dayEndHour,
  onResume,
  onResched,
  onAddToday,
}: {
  tasks: RunTask[];
  projects: Map<number, ProjectInfo>;
  slot: TimeSlot | null;
  busy: boolean;
  propsRef: RefObject<RunPropertiesHandle | null>;
  propBlocked: boolean;
  onPropBlocked: (blocked: boolean) => void;
  memoRef: RefObject<RunReadingMemoHandle | null>;
  memoBlocked: boolean;
  onMemoBlocked: (blocked: boolean) => void;
  onMemoSaved: (taskId: number, memo: string | null) => void;
  onMemoLost: () => void;
  onComplete: (t: RunTask) => Promise<void>;
  onPostpone: (t: RunTask) => Promise<boolean>;
  onCancel: (t: RunTask) => Promise<boolean>;
  onOpenDetail: (id: number) => void;
  now: Date | null;
  resumed: boolean;
  dayEndHour: number;
  onResume: () => void;
  onResched: () => void;
  onAddToday: () => void;
}) {
  const [keyboard, setKeyboard] = useState(0);
  const view = buildRunView(tasks);
  const cur = view.queue[0];
  const curProject =
    cur?.project_id != null ? projects.get(cur.project_id) : undefined;

  if (now && isDayOver(now, view.queue.length, resumed, dayEndHour)) {
    return (
      <div className={styles.runLayout}>
        <div className={styles.runMain}>
          <DayOver view={view} onResume={onResume} onResched={onResched} />
        </div>
        <Flow
          tasks={tasks}
          slot={slot}
          curId={null}
          onOpenDetail={onOpenDetail}
        />
      </div>
    );
  }

  if (view.total === 0) {
    return <RunEmpty onAddToday={onAddToday} />;
  }

  if (!cur) {
    return (
      <div className={styles.message}>
        <div className={styles.eyebrow}>夜の枠が終わりました</div>
        <h1>今日の予定をすべて終えました</h1>
        <div className={styles.counts}>
          <div>
            <b>{view.done.length}</b>
            <span>完了</span>
          </div>
          <div>
            <b className={styles.dim}>0</b>
            <span>未完了</span>
          </div>
        </div>
        <p>おつかれさまでした。やったことは今日の記録に残っています。</p>
      </div>
    );
  }

  const finished = slotFinishedBanner(tasks);
  const rest = view.queue.slice(1);
  const shown = rest.slice(0, MAX_UPCOMING);
  const pct = Math.round((view.done.length / view.total) * 100);
  const overlaps = overlappingIds(view.queue);
  const chips: {
    label: string;
    accent?: boolean;
    mono?: boolean;
    danger?: boolean;
  }[] = [];
  if (cur.fixed_at)
    chips.push({
      label: formatRange(cur.fixed_at, cur.fixed_end_at),
      accent: true,
      mono: true,
    });
  if (overlaps.has(cur.id))
    chips.push({ label: "他の予定と重なっています", danger: true });
  if (cur.time_slot) chips.push({ label: SLOT_LABEL[cur.time_slot] });
  const priLabel = priorityLabel(cur.priority);
  if (priLabel) chips.push({ label: `優先度 ${priLabel}` });
  if (cur.estimate_minutes != null) chips.push({ label: estimate(cur) });
  const reading = cur.book_id != null;
  // 読書の子はメモの入力欄がカードに出るので、「メモあり」は出さない
  if (cur.memo && !reading) chips.push({ label: "メモあり" });

  const upcoming: React.ReactNode[] = [];
  let prev = cur.time_slot;
  shown.forEach((t) => {
    if (t.time_slot !== prev) {
      prev = t.time_slot;
      upcoming.push(
        <div key={`h${t.id}`} className={styles.slotHeader}>
          {t.time_slot ? SLOT_LABEL[t.time_slot] : "時間帯なし"}
          <span />
        </div>,
      );
    }
    upcoming.push(
      <div
        key={t.id}
        className={styles.upRow}
        style={{ opacity: t === shown[0] ? 0.82 : 0.46 }}
      >
        <span
          className={styles.upTitle}
          data-reading={t.book_id != null ? "" : undefined}
        >
          {t.book_id != null ? (
            <>
              <span className={styles.titleText}>{t.title}</span>
              <ReadingBadge variant="list" />
            </>
          ) : (
            t.title
          )}
          {t.habit_id != null && <HabitBadge icon />}
        </span>
        {t.fixed_at && (
          <span
            className={styles.mono}
            style={{
              color: overlaps.has(t.id) ? "var(--danger)" : "var(--accent)",
            }}
            title={overlaps.has(t.id) ? "他の予定と重なっています" : undefined}
          >
            {formatRange(t.fixed_at, t.fixed_end_at)}
          </span>
        )}
        <span className={styles.est}>{estimate(t)}</span>
      </div>,
    );
  });

  return (
    <div className={styles.runLayout}>
      <div
        className={styles.runMain}
        data-banner={finished ? "" : undefined}
        data-keyboard={keyboard ? "" : undefined}
        style={{ "--keyboard": `${keyboard}px` } as CSSProperties}
      >
        <div className={styles.progress}>
          <div className={styles.bar}>
            <div style={{ width: `${pct}%` }} />
          </div>
          <div className={styles.progressText}>
            <span>
              <span className={styles.mono}>
                {view.done.length}/{view.total}
              </span>{" "}
              完了
            </span>
            <span>
              残り{" "}
              <span className={styles.mono}>
                約{formatMinutes(view.remainMinutes)}
              </span>
            </span>
          </div>
        </div>

        {finished && (
          <div className={styles.slotBanner} role="status">
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              strokeWidth="2.4"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M5 12.5l4.5 4.5L19 7.5" />
            </svg>
            <span>
              {SLOT_LABEL[finished.slot]}の予定を終えました
              <span className={styles.sep} aria-hidden="true">
                ·
              </span>
              <span className={styles.mono}>{finished.done}</span>件完了
              {finished.cancelled > 0 && (
                <>
                  <span className={styles.sep} aria-hidden="true">
                    ·
                  </span>
                  <span className={styles.mono}>{finished.cancelled}</span>
                  件キャンセル
                </>
              )}
            </span>
          </div>
        )}

        <div
          className={styles.now}
          data-after-banner={finished ? "" : undefined}
        >
          <span className={styles.dot} />
          いま着手
        </div>
        <SwipeCard
          key={cur.id}
          disabled={busy}
          onSwiped={() => onPostpone(cur)}
          onCancelSwiped={canCancel(cur) ? () => onCancel(cur) : undefined}
          onTap={() => onOpenDetail(cur.id)}
        >
          <div className={styles.project}>
            <span className={styles.box} />
            {curProject?.name ?? "未分類"}
            {curProject && curProject.tags.length > 0 && (
              <>
                <span className={styles.tagsNarrow}>
                  <TagChips tags={curProject.tags} max={2} size="run-sm" />
                </span>
                <span className={styles.tagsWide}>
                  <TagChips tags={curProject.tags} max={3} size="run-md" />
                </span>
              </>
            )}
            {cur.habit_id != null && <HabitBadge />}
            {reading && <ReadingBadge variant="card" />}
          </div>
          <h1 className={styles.title}>{cur.title}</h1>
          <div className={styles.chips}>
            {chips.map((c) => (
              <span
                key={c.label}
                className={styles.chip}
                data-accent={c.accent ? "" : undefined}
                data-mono={c.mono ? "" : undefined}
                data-danger={c.danger ? "" : undefined}
              >
                {c.label}
              </span>
            ))}
          </div>
          {cur.memo && !reading && <RunMemo key={cur.id} memo={cur.memo} />}
          {reading && (
            <RunReadingMemo
              key={cur.id}
              taskId={cur.id}
              memo={cur.memo}
              pageStart={cur.page_start}
              pageEnd={cur.page_end}
              handleRef={memoRef}
              onSaved={onMemoSaved}
              onLostSave={onMemoLost}
              onBlockedChange={onMemoBlocked}
              onKeyboardInset={setKeyboard}
            />
          )}
        </SwipeCard>

        {/* 値の入力欄はスワイプ・タップ判定の外(カードの下)に置く。現在タスクのみ */}
        <RunProperties
          key={`props-${cur.id}`}
          taskId={cur.id}
          handleRef={propsRef}
          onBlockedChange={onPropBlocked}
        />

        <div className={styles.actions}>
          <button
            className={styles.complete}
            disabled={busy || propBlocked || memoBlocked}
            data-memo-blocked={memoBlocked ? "" : undefined}
            title={
              memoBlocked
                ? "メモが保存できていません。再試行してから完了してください"
                : undefined
            }
            onClick={() => void onComplete(cur)}
          >
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
            >
              <path d="M5 12.5l4.5 4.5L19 7.5" />
            </svg>
            {busy ? "処理中" : "完了"}
            <kbd>Enter</kbd>
          </button>
          <button
            className={styles.postpone}
            disabled={busy}
            onClick={() => void onPostpone(cur)}
          >
            後回し
            <kbd>S</kbd>
          </button>
          {canCancel(cur) && (
            <button
              className={styles.cancelBtn}
              disabled={busy}
              onClick={() => void onCancel(cur)}
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
              >
                <path d="M6 6l12 12M18 6L6 18" />
              </svg>
              キャンセル
            </button>
          )}
          <button
            className={styles.openDetail}
            onClick={() => onOpenDetail(cur.id)}
          >
            詳細を開く
          </button>
          <AddButton />
        </div>

        <div className={styles.hint}>
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
          >
            <path d="M20 12H6M11 6l-6 6 6 6" />
          </svg>
          {canCancel(cur)
            ? "左で後回し · 右でキャンセル · タップで詳細"
            : "左へスワイプで後回し · タップで詳細"}
        </div>

        <section className={styles.after}>
          <div className={styles.afterLabel}>このあと</div>
          {upcoming}
          {rest.length > MAX_UPCOMING && (
            <div className={styles.more}>
              ほか {rest.length - MAX_UPCOMING} 件
            </div>
          )}
          {rest.length === 0 && (
            <div className={styles.last}>これが今日の最後のタスクです</div>
          )}
        </section>

        <div className={styles.nextUp}>
          {rest[0] ? (
            <>
              <span className={styles.afterLabel}>次は</span>
              <span className={styles.nextTitle}>{rest[0].title}</span>
              <span className={styles.est}>{estimate(rest[0])}</span>
            </>
          ) : (
            "これが今日の最後のタスクです"
          )}
        </div>
      </div>

      <Flow
        tasks={tasks}
        slot={slot}
        curId={cur.id}
        onOpenDetail={onOpenDetail}
      />
    </div>
  );
}

/** デスクトップの「今日の流れ」(完了済みを含め時間帯ごと)。 */
function Flow({
  tasks,
  slot,
  curId,
  onOpenDetail,
}: {
  tasks: RunTask[];
  slot: TimeSlot | null;
  curId: number | null;
  onOpenDetail: (id: number) => void;
}) {
  const flow = SLOTS.map((s) => ({
    ...s,
    tasks: tasks.filter((t) => t.time_slot === s.key),
  })).filter((s) => s.tasks.length);
  const overlaps = overlappingIds(buildRunView(tasks).queue);
  return (
    <aside className={styles.flow} aria-label="今日の流れ">
      <div className={styles.afterLabel}>今日の流れ</div>
      {flow.map((s) => {
        const remain = s.tasks
          .filter((t) => t.status !== "done")
          .reduce((a, t) => a + (t.estimate_minutes ?? 0), 0);
        const on = s.key === slot;
        return (
          <div key={s.key}>
            <div className={styles.flowHeader} data-on={on ? "" : undefined}>
              <span>{s.label}</span>
              <i />
              <span className={styles.mono}>
                {s.tasks.every((t) => t.status === "done")
                  ? "完了"
                  : `残り ${formatMinutes(remain)}`}
              </span>
            </div>
            {s.tasks.map((t) => {
              const isDone = t.status === "done";
              const isCur = t.id === curId;
              return (
                <div
                  key={t.id}
                  className={styles.flowRow}
                  data-cur={isCur ? "" : undefined}
                  data-done={isDone ? "" : undefined}
                  onClick={() => onOpenDetail(t.id)}
                >
                  <span className={styles.flowMark} />
                  <span
                    className={styles.flowTitle}
                    data-reading={t.book_id != null ? "" : undefined}
                  >
                    {t.book_id != null ? (
                      <>
                        <span className={styles.titleText}>{t.title}</span>
                        <ReadingBadge variant="list" />
                      </>
                    ) : (
                      t.title
                    )}
                    {t.habit_id != null && <HabitBadge icon />}
                  </span>
                  {t.fixed_at && (
                    <span
                      className={styles.flowTime}
                      data-danger={overlaps.has(t.id) ? "" : undefined}
                      title={
                        overlaps.has(t.id)
                          ? "他の予定と重なっています"
                          : undefined
                      }
                    >
                      {formatRange(t.fixed_at, t.fixed_end_at)}
                    </span>
                  )}
                  <span className={styles.est}>{estimate(t)}</span>
                </div>
              );
            })}
          </div>
        );
      })}
    </aside>
  );
}

/** 今日の予定が空のときの表示。inboxの未整理件数を出し、整理か今日への追加へ誘導する。 */
function RunEmpty({ onAddToday }: { onAddToday: () => void }) {
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    apiFetch<unknown[]>("/tasks", { query: { status: "inbox" } })
      .then((r) => setCount(r.length))
      .catch(() => setCount(null));
  }, []);
  return (
    <div className={styles.empty}>
      <h1>
        今日の予定は
        <br className={styles.emptyBr} />
        ありません
      </h1>
      <p>
        {count != null && count > 0 ? (
          <>
            inboxに未整理のタスクが <span className={styles.mono}>{count}</span>{" "}
            件あります。
          </>
        ) : null}
        今日やるものを選びましょう。
      </p>
      <div className={styles.emptyActions}>
        <Link href="/organize/inbox" className={styles.dayPrimary}>
          inboxを整理する
        </Link>
        <button className={styles.dayGhost} onClick={onAddToday}>
          今日の予定を追加
        </button>
      </div>
    </div>
  );
}

/** 今日の予定に直接追加するシート(時間帯を選ぶ)。 */
function AddTodaySheet({
  initialSlot,
  onClose,
  onAdded,
}: {
  initialSlot: TimeSlot;
  onClose: () => void;
  onAdded: () => void;
}) {
  const [title, setTitle] = useState("");
  const [slot, setSlot] = useState<TimeSlot>(initialSlot);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => ref.current?.focus(), []);

  const submit = async () => {
    const t = title.trim();
    if (!t || saving) return;
    setSaving(true);
    setError(false);
    try {
      const task = await apiFetch<{ id: number }>("/tasks", {
        method: "POST",
        body: { title: t },
      });
      await apiFetch(`/tasks/${task.id}/schedule`, {
        method: "PUT",
        body: { scheduled_date: toDateParam(new Date()), time_slot: slot },
      });
      onAdded();
    } catch {
      setError(true);
      setSaving(false);
    }
  };

  return (
    <div className={styles.sheetRoot}>
      <div className={styles.sheetBackdrop} onClick={onClose} />
      <div
        className={styles.sheet}
        role="dialog"
        aria-modal="true"
        aria-label="今日の予定を追加"
      >
        <div className={styles.grabber} />
        <p className={styles.addHeading}>今日の予定に追加</p>
        <textarea
          ref={ref}
          className={styles.addInput}
          value={title}
          rows={3}
          placeholder="思いついたことを書く"
          onChange={(e) => setTitle(e.target.value)}
        />
        <div className={styles.slotPicker}>
          {SLOTS.map((o) => (
            <button
              key={o.key}
              type="button"
              data-on={o.key === slot ? "" : undefined}
              onClick={() => setSlot(o.key)}
            >
              {o.label}
            </button>
          ))}
        </div>
        {error && (
          <p className={styles.addError} role="alert">
            追加できませんでした。もう一度お試しください
          </p>
        )}
        <button
          className={styles.dayPrimary}
          style={{ marginTop: 20, opacity: title.trim() ? 1 : 0.4 }}
          disabled={saving || !title.trim()}
          onClick={() => void submit()}
        >
          {saving ? "追加中" : "今日に追加"}
        </button>
      </div>
    </div>
  );
}

/** 1日の予定を終えた画面。未完了タスクを「やる」か「予定を変える」かを選ぶ。 */
function DayOver({
  view,
  onResume,
  onResched,
}: {
  view: RunView;
  onResume: () => void;
  onResched: () => void;
}) {
  return (
    <div className={styles.dayOver}>
      <div className={styles.eyebrow}>夜の枠が終わりました</div>
      <h1>今日の予定を終えました</h1>
      <div className={styles.counts}>
        <div>
          <b>{view.done.length}</b>
          <span>完了</span>
        </div>
        <div>
          <b className={styles.dim}>{view.queue.length}</b>
          <span>未完了</span>
        </div>
      </div>
      {view.queue.length > 0 && (
        <p className={styles.dayHint}>
          終わっていないタスクは右の「今日の流れ」に残っています。続けるか、行き先を決めましょう。
        </p>
      )}
      <div className={styles.leftList}>
        {view.queue.map((t) => (
          <div key={t.id} className={styles.leftRow}>
            <span>{t.title}</span>
            <span className={styles.mono}>{estimate(t)}</span>
          </div>
        ))}
      </div>
      {view.queue.length === 0 && (
        <p className={styles.dayHint} data-always="">
          おつかれさまでした。やったことは今日の記録に残っています。
        </p>
      )}
      <div className={styles.dayActions}>
        <button className={styles.dayPrimary} onClick={onResume}>
          終わっていないタスクをやる
        </button>
        <button className={styles.dayGhost} onClick={onResched}>
          予定を変える
        </button>
      </div>
    </div>
  );
}

/** 未完了タスクごとに、明日の午前中・別の日・いつかを選ぶボトムシート。 */
function ReschedSheet({
  tasks,
  busy,
  onMove,
  onClose,
}: {
  tasks: RunTask[];
  busy: boolean;
  onMove: (t: RunTask, date: string | null) => Promise<void>;
  onClose: () => void;
}) {
  const tomorrow = tomorrowParam(new Date());
  return (
    <div className={styles.sheetRoot}>
      <div className={styles.sheetBackdrop} onClick={onClose} />
      <div
        className={styles.sheet}
        role="dialog"
        aria-modal="true"
        aria-label="予定を変える"
      >
        <div className={styles.grabber} />
        <h2>予定を変える</h2>
        <p>終わっていないタスクの行き先を決めます。</p>
        <div className={styles.reschedList}>
          {tasks.length === 0 && (
            <div className={styles.leftRow}>未完了のタスクはありません</div>
          )}
          {tasks.map((t) => (
            <div key={t.id} className={styles.reschedRow}>
              <span className={styles.reschedTitle}>{t.title}</span>
              <button disabled={busy} onClick={() => void onMove(t, tomorrow)}>
                明日の午前中
              </button>
              <input
                type="date"
                aria-label={`${t.title}の日付を選ぶ`}
                min={tomorrow}
                disabled={busy}
                onChange={(e) =>
                  e.target.value && void onMove(t, e.target.value)
                }
              />
              <button disabled={busy} onClick={() => void onMove(t, null)}>
                いつか
              </button>
            </div>
          ))}
        </div>
        <button className={styles.closeBtn} onClick={onClose}>
          閉じる
        </button>
      </div>
    </div>
  );
}

/**
 * 現在タスクのメモ(Markdown表示)。モバイルは約4行(92px)で折りたたみ、あふれるときだけ
 * 「続きを表示」で開閉する(デスクトップは常に全文)。スワイプ・タップ判定の対象外にして、
 * リンク操作とコード・表の横スクロールを妨げない。
 */
function RunMemo({ memo }: { memo: string }) {
  const [open, setOpen] = useState(false);
  const [over, setOver] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const measure = () => {
      if (open) return;
      setOver(el.scrollHeight > el.clientHeight + 2);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [memo, open]);

  return (
    <div className={styles.memo} onPointerDown={(e) => e.stopPropagation()}>
      <div
        ref={bodyRef}
        className={styles.memoBody}
        data-open={open ? "" : undefined}
      >
        <MarkdownView source={memo} />
      </div>
      {over && !open && <div className={styles.memoFade} aria-hidden="true" />}
      {(over || open) && (
        <button
          type="button"
          className={styles.memoToggle}
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          {open ? "閉じる" : "続きを表示"}
          <svg
            width="12"
            height="12"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            style={{ transform: open ? "rotate(180deg)" : undefined }}
          >
            <path d="M6 9l6 6 6-6" />
          </svg>
        </button>
      )}
    </div>
  );
}

/** 左スワイプで後回し、右スワイプ(習慣の子のみ)でキャンセル。タッチ・マウス・ペンはPointer Eventsで共通に扱う。 */
function SwipeCard({
  children,
  disabled,
  onSwiped,
  onCancelSwiped,
  onTap,
}: {
  children: ReactNode;
  disabled: boolean;
  onSwiped: () => Promise<boolean>;
  /** 右スワイプでキャンセル(習慣の子のみ。無ければ右スワイプは出さない) */
  onCancelSwiped?: () => Promise<boolean>;
  onTap: () => void;
}) {
  const [dx, setDx] = useState(0);
  const [dragging, setDragging] = useState(false);
  const startX = useRef<number | null>(null);
  const moved = useRef(false);

  const onDown = (e: PointerEvent<HTMLElement>) => {
    if (disabled || e.button > 0) return;
    startX.current = e.clientX;
    moved.current = false;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
  };
  const onMove = (e: PointerEvent<HTMLElement>) => {
    if (startX.current == null) return;
    const d = e.clientX - startX.current;
    if (Math.abs(d) > TAP_SLOP) moved.current = true;
    setDx(dragOffset(d, !!onCancelSwiped));
  };
  const onUp = async () => {
    if (startX.current == null) return;
    startX.current = null;
    setDragging(false);
    if (onCancelSwiped && dx > SWIPE_THRESHOLD) {
      setDx(420);
      if (!(await onCancelSwiped())) setDx(0);
      return;
    }
    if (dx > -SWIPE_THRESHOLD) {
      setDx(0);
      if (!moved.current) onTap();
      return;
    }
    setDx(-420);
    // 成功すると次のタスクに差し替わりこのカードごと消える。失敗時だけ戻す
    if (!(await onSwiped())) setDx(0);
  };

  const armed = dx < -SWIPE_THRESHOLD;
  const cancelArmed = !!onCancelSwiped && dx > SWIPE_THRESHOLD;
  return (
    <div className={styles.swipe}>
      {onCancelSwiped && (
        <div
          className={styles.revealCancel}
          data-armed={cancelArmed ? "" : undefined}
          style={{ opacity: Math.min(1, Math.max(0, dx / 60)) }}
          aria-hidden="true"
        >
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
          >
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
          キャンセル
        </div>
      )}
      <div
        className={styles.reveal}
        data-armed={armed ? "" : undefined}
        style={{ opacity: Math.min(1, Math.max(0, -dx / 60)) }}
        aria-hidden="true"
      >
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
        >
          <path d="M4 12h14M13 6l6 6-6 6" />
        </svg>
        後回し
      </div>
      <article
        className={styles.card}
        data-dragging={dragging ? "" : undefined}
        style={{ transform: `translateX(${dx}px)` }}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={() => void onUp()}
        onPointerCancel={() => {
          moved.current = true;
          void onUp();
        }}
      >
        {children}
      </article>
    </div>
  );
}
