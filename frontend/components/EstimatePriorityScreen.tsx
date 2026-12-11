"use client";

import { useRouter } from "next/navigation";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { apiFetch } from "@/lib/api";
import {
  FIELD_LABEL,
  QUICK_ESTIMATES,
  createFieldSaver,
  isEstimateTarget,
  isUnset,
  mergeView,
  parseEstimate,
  requestAiLaunch,
  sanitizeEstimate,
  summarize,
  type EstimateField,
  type EstimateTask,
  type EstimateValues,
} from "@/lib/estimate";
import { formatDue, isOverdue } from "@/lib/due";
import { toDateParam } from "@/lib/run";
import {
  PRIORITIES,
  filterInbox,
  formatEstimate,
  priorityLabel,
} from "@/lib/inbox";
import { DueDateInput } from "./DueDateInput";
import { useOrganize } from "./OrganizeContext";
import { TASK_ADDED_EVENT } from "./QuickAdd";
import { WarnIcon } from "./WarnIcon";
import { TaskDetailHost, useIsDesktop } from "./TaskDetailHost";
import { useTaskDetailSync } from "./useTaskDetailSync";
import styles from "./EstimatePriorityScreen.module.css";

type Load = "loading" | "error" | "ready";

const STATUS_LABEL: Record<string, string> = {
  inbox: "inbox",
  next: "次にやる",
  someday: "いつか",
  waiting: "条件待ち",
};

const SKELETON_WIDTHS = ["52%", "38%", "64%", "46%", "58%", "34%"];

const KEY_HINTS = [
  { keys: ["J", "K"], label: "移動" },
  { keys: ["1", "2", "3"], label: "高・中・低（もう一度で解除）" },
  { keys: ["E"], label: "見積を入力" },
  { keys: ["D"], label: "期限を入力" },
  { keys: ["Enter"], label: "詳細を開く · 入力中は保存して次の行へ" },
  { keys: ["Esc"], label: "入力を抜ける" },
];

const Sparkle = () => (
  <svg
    width="15"
    height="15"
    viewBox="0 0 24 24"
    fill="none"
    strokeWidth="1.6"
    strokeLinejoin="round"
    aria-hidden="true"
    className={styles.sparkle}
  >
    <path d="M11 3.5l1.7 4.6 4.6 1.7-4.6 1.7L11 16.1l-1.7-4.6L4.7 9.8l4.6-1.7z" />
    <path d="M18 14.5l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z" />
  </svg>
);

const Check = ({ size }: { size: number }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="3"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M5 12.5l4.5 4.5L19 7.5" />
  </svg>
);

function SaveStatus({ saving, error }: { saving: boolean; error: boolean }) {
  return (
    <>
      {saving && (
        <span role="status" className={styles.saving}>
          <i aria-hidden="true" />
          保存中…
        </span>
      )}
      {error && (
        <span role="alert" className={styles.saveError}>
          <svg
            width="12"
            height="12"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <circle cx="12" cy="12" r="9" />
            <path d="M12 7.5v5.5M12 16.5h.01" />
          </svg>
          保存できませんでした
        </span>
      )}
    </>
  );
}

const CalendarIcon = ({ size }: { size: number }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    aria-hidden="true"
  >
    <rect x="4" y="5.5" width="16" height="14.5" rx="2" />
    <path d="M4 10h16M8.5 3.5v4M15.5 3.5v4" />
  </svg>
);

function PrioritySegments({
  value,
  large,
  onPick,
}: {
  value: number | null;
  large?: boolean;
  onPick: (v: number) => void;
}) {
  return (
    <div
      role="group"
      aria-label="優先度"
      className={styles.segments}
      data-large={large ? "" : undefined}
      data-unset={value == null ? "" : undefined}
    >
      {PRIORITIES.map((p) => (
        <button
          key={p.value}
          aria-pressed={value === p.value}
          aria-label={`優先度 ${p.label}${
            value === p.value ? "（選択中・もう一度押すと未設定）" : ""
          }`}
          onClick={() => onPick(p.value)}
        >
          {p.label}
        </button>
      ))}
    </div>
  );
}

function QuickChips({
  value,
  onPick,
}: {
  value: number | null;
  onPick: (v: number) => void;
}) {
  return (
    <>
      {QUICK_ESTIMATES.map((c) => (
        <button
          key={c.value}
          className={styles.chip}
          aria-pressed={value === c.value}
          onClick={() => onPick(c.value)}
        >
          {c.label}
        </button>
      ))}
    </>
  );
}

/** 整理画面の「見積・優先度」。未完了タスクの優先度・作業時間見積・対応期限を一覧のまま設定する。 */
export function EstimatePriorityScreen() {
  const { filters, clearFilters, projects, refreshCounts, showToast } =
    useOrganize();
  const router = useRouter();
  const desktop = useIsDesktop();
  const [tasks, setTasks] = useState<EstimateTask[]>([]);
  const [load, setLoad] = useState<Load>("loading");
  const [onlyUnset, setOnlyUnset] = useState(false);
  const [view, setView] = useState<number[]>([]);
  const [focus, setFocus] = useState(0);
  const [selId, setSelId] = useState<number | null>(null);
  const [sheetId, setSheetId] = useState<number | null>(null);
  const [drafts, setDrafts] = useState<Record<number, string>>({});
  const [saving, setSaving] = useState<Record<number, boolean>>({});
  const [errors, setErrors] = useState<Record<number, boolean>>({});
  // blur が古い state を読んで二重に保存しないよう、下書きは ref にも持つ
  const draftRef = useRef<Record<number, string>>({});
  const tasksRef = useRef<EstimateTask[]>([]);
  const viewKey = useRef("");
  const estInputs = useRef(new Map<number, HTMLInputElement>());
  const dueInputs = useRef(new Map<number, HTMLInputElement>());
  const rowEls = useRef(new Map<number, HTMLElement>());

  const projectName = useCallback(
    (id: number | null) => projects.find((p) => p.id === id)?.name ?? "",
    [projects],
  );

  const updateTasks = useCallback(
    (fn: (ts: EstimateTask[]) => EstimateTask[]) => {
      tasksRef.current = fn(tasksRef.current);
      setTasks(tasksRef.current);
    },
    [],
  );

  // 順番待ちの状態を持つので、画面で1つだけ作る(描画中には触らない)
  const saverRef = useRef<ReturnType<typeof createFieldSaver>>(null);
  const getSaver = useCallback(
    () =>
      (saverRef.current ??= createFieldSaver({
        send: (id, patch) =>
          apiFetch(`/tasks/${id}`, { method: "PATCH", body: patch }),
        apply: (id, field, value) =>
          updateTasks((ts) =>
            ts.map((t) => (t.id === id ? { ...t, [field]: value } : t)),
          ),
        saving: (id, v) => setSaving((s) => ({ ...s, [id]: v })),
        failed: (id, field) => {
          setErrors((e) => ({ ...e, [id]: true }));
          const title = tasksRef.current.find((t) => t.id === id)?.title ?? "";
          showToast({
            msg: `「${title}」の${FIELD_LABEL[field]}を保存できませんでした`,
          });
        },
        saved: refreshCounts,
      })),
    [updateTasks, showToast, refreshCounts],
  );

  const fetchSeq = useRef(0);
  const fetchAll = useCallback(
    async (initial: boolean) => {
      if (initial) {
        setLoad("loading");
        viewKey.current = "";
      }
      const seq = ++fetchSeq.current;
      try {
        const list = await apiFetch<EstimateTask[]>("/tasks");
        // 後から始めた取り直しがあれば、古い応答は使わない
        if (seq !== fetchSeq.current) return;
        updateTasks(() =>
          list.filter(isEstimateTarget).map((t) => getSaver().overlay(t)),
        );
        setLoad("ready");
      } catch {
        if (seq !== fetchSeq.current) return;
        if (initial) setLoad("error");
        else showToast({ msg: "更新できませんでした。もう一度お試しください" });
      }
    },
    [getSaver, showToast, updateTasks],
  );

  const { onSaved, refreshNow } = useTaskDetailSync(() => {
    void fetchAll(false);
    refreshCounts();
  });

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void fetchAll(true);
    const onAdded = () => void fetchAll(false);
    window.addEventListener(TASK_ADDED_EVENT, onAdded);
    return () => window.removeEventListener(TASK_ADDED_EVENT, onAdded);
  }, [fetchAll]);

  // 表示する行。絞り込みを変えるか読み直すまでは、入力しても消さず並びも変えない
  // (描画後に決めると「条件に合うタスクはありません」が一瞬出るため、描画前に決める)
  const key = JSON.stringify([filters, onlyUnset]);
  useLayoutEffect(() => {
    if (load !== "ready") return;
    const matching = filterInbox(tasks, filters, projectName)
      .filter((t) => !onlyUnset || isUnset(t))
      .map((t) => t.id);
    const changed = viewKey.current !== key;
    viewKey.current = key;
    if (changed) setFocus(0);
    setView((prev) =>
      changed
        ? matching
        : mergeView(prev, matching, new Set(tasks.map((t) => t.id))),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load, key, tasks]);

  const rows = useMemo(() => {
    const byId = new Map(tasks.map((t) => [t.id, t]));
    return view.flatMap((id) => byId.get(id) ?? []);
  }, [tasks, view]);
  const at = Math.max(0, Math.min(focus, rows.length - 1));
  const current = tasks.find((t) => t.id === selId) ?? null;
  const sheetAt = desktop ? -1 : rows.findIndex((t) => t.id === sheetId);
  const sheetTask = sheetAt < 0 ? null : rows[sheetAt];
  const summary = useMemo(() => summarize(tasks), [tasks]);
  const today = toDateParam(new Date());

  const save = <F extends EstimateField>(
    id: number,
    field: F,
    value: EstimateValues[F],
  ) => {
    const t = tasksRef.current.find((x) => x.id === id);
    if (!t) return;
    setErrors((e) => ({ ...e, [id]: false }));
    void getSaver().save(id, field, value, t[field]);
  };

  const setDraft = (id: number, value: string | null) => {
    const next = { ...draftRef.current };
    if (value === null) delete next[id];
    else next[id] = value;
    draftRef.current = next;
    setDrafts(next);
  };

  const commit = (id: number) => {
    const draft = draftRef.current[id];
    if (draft === undefined) return;
    setDraft(id, null);
    const value = parseEstimate(draft);
    const t = tasksRef.current.find((x) => x.id === id);
    if (t && (t.estimate_minutes ?? null) !== value)
      save(id, "estimate_minutes", value);
  };

  const pickPriority = (t: EstimateTask, v: number) =>
    save(t.id, "priority", t.priority === v ? null : v);

  const pickEstimate = (t: EstimateTask, v: number) => {
    setDraft(t.id, null);
    save(t.id, "estimate_minutes", t.estimate_minutes === v ? null : v);
  };

  const pickDue = (t: EstimateTask, v: string) =>
    save(t.id, "due_date", v || null);

  const focusDue = (id: number) => {
    const el = dueInputs.current.get(id);
    el?.focus();
    try {
      el?.showPicker();
    } catch {
      // 日付の選択画面を開けないブラウザでは、フォーカスだけにする
    }
  };

  const draftOf = (t: EstimateTask) =>
    drafts[t.id] ??
    (t.estimate_minutes == null ? "" : String(t.estimate_minutes));

  const scrollTo = (id: number) =>
    rowEls.current.get(id)?.scrollIntoView({ block: "nearest" });

  const focusEstimate = (id: number) => {
    const el = estInputs.current.get(id);
    el?.focus();
    el?.select();
  };

  const onEstimateKey = (
    e: React.KeyboardEvent<HTMLInputElement>,
    index: number,
  ) => {
    if (e.nativeEvent.isComposing) return;
    const id = rows[index].id;
    if (e.key === "Enter") {
      e.preventDefault();
      commit(id);
      const next = rows[index + 1];
      if (next) {
        setFocus(index + 1);
        focusEstimate(next.id);
        scrollTo(next.id);
      } else e.currentTarget.blur();
    } else if (e.key === "Escape") {
      e.preventDefault();
      setDraft(id, null);
      e.currentTarget.blur();
    }
  };

  const onDueKey = (
    e: React.KeyboardEvent<HTMLInputElement>,
    index: number,
  ) => {
    if (e.key === "Enter") {
      e.preventDefault();
      const next = rows[index + 1];
      if (next) {
        setFocus(index + 1);
        dueInputs.current.get(next.id)?.focus();
        scrollTo(next.id);
      } else e.currentTarget.blur();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.currentTarget.blur();
    }
  };

  // キーボード操作(デスクトップ)。入力中・ダイアログ表示中は無視する
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!desktop || rows.length === 0) return;
      if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
      const el = e.target as HTMLElement | null;
      if (el?.closest("input, textarea, select, [contenteditable]")) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      const k = e.key.toLowerCase();
      const move = (n: number) => {
        e.preventDefault();
        const next = Math.max(0, Math.min(rows.length - 1, n));
        setFocus(next);
        scrollTo(rows[next].id);
      };
      if (k === "j" || k === "arrowdown") move(at + 1);
      else if (k === "k" || k === "arrowup") move(at - 1);
      else if (["1", "2", "3"].includes(k)) {
        e.preventDefault();
        pickPriority(rows[at], Number(k));
      } else if (k === "e") {
        e.preventDefault();
        focusEstimate(rows[at].id);
      } else if (k === "d") {
        e.preventDefault();
        focusDue(rows[at].id);
      } else if (k === "enter" && !el?.closest("button, a")) {
        e.preventDefault();
        setSelId(rows[at].id);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const sheetRef = useRef<HTMLDivElement>(null);
  const sheetOpen = sheetTask !== null;
  useEffect(() => {
    if (sheetOpen) sheetRef.current?.focus();
  }, [sheetOpen]);

  const closeSheet = () => {
    if (sheetTask) commit(sheetTask.id);
    setSheetId(null);
  };

  const subLine = (t: EstimateTask) =>
    `${projectName(t.project_id) || "プロジェクトなし"} · ${STATUS_LABEL[t.status]}`;

  if (load === "loading")
    return (
      <div className={styles.skeleton} aria-busy="true" aria-label="読み込み中">
        <div className={styles.skeletonTop}>
          <i />
          <i />
          <i />
        </div>
        {SKELETON_WIDTHS.map((w) => (
          <div key={w} className={styles.skeletonRow}>
            <i style={{ width: w }} />
            <i />
          </div>
        ))}
      </div>
    );

  if (load === "error")
    return (
      <div role="alert" className={styles.message} data-error="">
        <div className={styles.messageTitle} data-size="large">
          読み込めませんでした
        </div>
        <div className={styles.messageText}>
          タスクの一覧を取得できませんでした。通信状態を確認して、再読み込みしてください。
        </div>
        <button className={styles.retry} onClick={() => void fetchAll(true)}>
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            aria-hidden="true"
          >
            <path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7" />
          </svg>
          再読み込み
        </button>
      </div>
    );

  const allSet = onlyUnset && summary.unset === 0;
  const priorityCounts = [
    { label: "高", count: summary.priority.high },
    { label: "中", count: summary.priority.middle },
    { label: "低", count: summary.priority.low },
    { label: "未設定", count: summary.priority.none },
  ];

  return (
    <div className={styles.screen}>
      {summary.total > 0 && (
        <section aria-label="設定の進み具合" className={styles.summary}>
          <div className={styles.summaryHead}>
            <div className={styles.progressText}>
              <span className={styles.unsetCount}>
                未設定 <b>{summary.unset}</b>件
              </span>
              <span className={styles.setCount}>
                設定済み{" "}
                <b>
                  {summary.set} / {summary.total}
                </b>
                （{summary.percent}%）
              </span>
            </div>
            <button
              className={styles.onlyToggle}
              aria-pressed={onlyUnset}
              title="優先度か見積のどちらかが未設定のタスクだけを表示"
              onClick={() => setOnlyUnset(!onlyUnset)}
            >
              <span className={styles.box} aria-hidden="true">
                {onlyUnset && <Check size={10} />}
              </span>
              未設定のみ表示
            </button>
            <button
              className={styles.ai}
              title="3枠割り当てで、日付・時間帯をAIに提案してもらう"
              onClick={() => {
                requestAiLaunch();
                router.push("/organize/assign");
              }}
            >
              <Sparkle />
              {desktop ? "AIに提案してもらう" : "AI提案"}
            </button>
          </div>
          <div
            role="progressbar"
            aria-label="設定済みの割合"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={summary.percent}
            className={styles.progress}
          >
            <div style={{ width: `${summary.percent}%` }} />
          </div>
          <div className={styles.stats}>
            <span>
              見積合計{" "}
              <b data-strong="">
                {formatEstimate(summary.estimateTotal) || "0分"}
              </b>
            </span>
            <i aria-hidden="true" />
            <span className={styles.priStats}>
              優先度
              {priorityCounts.map((c) => (
                <span key={c.label}>
                  {c.label} <b>{c.count}</b>
                </span>
              ))}
            </span>
            <i aria-hidden="true" />
            <span>
              見積未設定 <b>{summary.estimateUnset}</b>
            </span>
          </div>
        </section>
      )}

      {rows.length > 0 ? (
        <>
          <div role="list" aria-label="見積・優先度を設定するタスク">
            {rows.map((t, i) =>
              desktop ? (
                <div
                  role="listitem"
                  key={t.id}
                  ref={(el) => {
                    if (el) rowEls.current.set(t.id, el);
                    else rowEls.current.delete(t.id);
                  }}
                  className={styles.row}
                  data-unset={isUnset(t) ? "" : undefined}
                  data-overdue={isOverdue(t.due_date, today) ? "" : undefined}
                  data-focused={i === at ? "" : undefined}
                  data-selected={selId === t.id ? "" : undefined}
                  data-narrow={current ? "" : undefined}
                  onClick={() => setFocus(i)}
                >
                  <div className={styles.body}>
                    <button
                      className={styles.title}
                      title="詳細を開く"
                      onClick={() => setSelId(t.id)}
                    >
                      {t.title}
                    </button>
                    <div className={styles.sub}>
                      <span>{subLine(t)}</span>
                      {isOverdue(t.due_date, today) && (
                        <span className={styles.overdue}>
                          <WarnIcon />
                          期限切れ
                        </span>
                      )}
                      <SaveStatus
                        saving={!!saving[t.id]}
                        error={!!errors[t.id]}
                      />
                    </div>
                  </div>
                  <PrioritySegments
                    value={t.priority}
                    onPick={(v) => pickPriority(t, v)}
                  />
                  <label
                    className={styles.estimate}
                    data-unset={!t.estimate_minutes ? "" : undefined}
                  >
                    <input
                      ref={(el) => {
                        if (el) estInputs.current.set(t.id, el);
                        else estInputs.current.delete(t.id);
                      }}
                      value={draftOf(t)}
                      inputMode="numeric"
                      autoComplete="off"
                      placeholder="—"
                      aria-label={`「${t.title}」の見積（分）`}
                      onChange={(e) =>
                        setDraft(t.id, sanitizeEstimate(e.target.value))
                      }
                      onFocus={() => setFocus(i)}
                      onBlur={() => commit(t.id)}
                      onKeyDown={(e) => onEstimateKey(e, i)}
                    />
                    <span>分</span>
                  </label>
                  <div className={styles.due}>
                    <div className={styles.dueBox}>
                      <DueDateInput
                        ref={(el) => {
                          if (el) dueInputs.current.set(t.id, el);
                          else dueInputs.current.delete(t.id);
                        }}
                        value={t.due_date ?? ""}
                        aria-label={`「${t.title}」の対応期限${
                          t.due_date
                            ? `（${formatDue(t.due_date)}${
                                isOverdue(t.due_date, today) ? "・期限切れ" : ""
                              }）`
                            : "（未設定）"
                        }`}
                        onCommit={(v) => pickDue(t, v)}
                        onFocus={() => setFocus(i)}
                        onKeyDown={(e) => onDueKey(e, i)}
                      />
                      {!t.due_date && (
                        <span className={styles.duePlaceholder} aria-hidden>
                          <CalendarIcon size={12} />
                          期限
                        </span>
                      )}
                    </div>
                    {t.due_date ? (
                      <button
                        className={styles.dueClear}
                        aria-label={`「${t.title}」の期限を解除`}
                        title="期限を解除"
                        onClick={() => pickDue(t, "")}
                      >
                        <svg
                          width="12"
                          height="12"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2"
                          aria-hidden="true"
                        >
                          <path d="M6 6l12 12M18 6L6 18" />
                        </svg>
                      </button>
                    ) : (
                      <span className={styles.dueSpacer} aria-hidden="true" />
                    )}
                  </div>
                  <div
                    role="group"
                    aria-label="見積のクイック選択"
                    className={styles.chips}
                  >
                    <QuickChips
                      value={t.estimate_minutes}
                      onPick={(v) => pickEstimate(t, v)}
                    />
                  </div>
                </div>
              ) : (
                <div role="listitem" key={t.id}>
                  <button
                    className={styles.mobileRow}
                    data-unset={isUnset(t) ? "" : undefined}
                    data-overdue={isOverdue(t.due_date, today) ? "" : undefined}
                    data-selected={sheetId === t.id ? "" : undefined}
                    onClick={() => setSheetId(t.id)}
                  >
                    <span className={styles.mobileTitle}>{t.title}</span>
                    <span className={styles.sub}>{subLine(t)}</span>
                    <span className={styles.pills}>
                      <span data-unset={t.priority == null ? "" : undefined}>
                        {t.priority == null
                          ? "優先度 未設定"
                          : `優先度 ${priorityLabel(t.priority)}`}
                      </span>
                      <span data-unset={!t.estimate_minutes ? "" : undefined}>
                        {formatEstimate(t.estimate_minutes) || "見積 未設定"}
                      </span>
                      {t.due_date &&
                        (isOverdue(t.due_date, today) ? (
                          <span data-overdue="">
                            <WarnIcon />
                            期限切れ {formatDue(t.due_date)}
                          </span>
                        ) : (
                          <span>期限 {formatDue(t.due_date)}</span>
                        ))}
                      <SaveStatus
                        saving={!!saving[t.id]}
                        error={!!errors[t.id]}
                      />
                    </span>
                  </button>
                </div>
              ),
            )}
          </div>
          {desktop && (
            <div aria-label="キーボード操作" className={styles.hints}>
              {KEY_HINTS.map((h) => (
                <span key={h.label}>
                  {h.keys.map((k) => (
                    <kbd key={k}>{k}</kbd>
                  ))}
                  <span>{h.label}</span>
                </span>
              ))}
            </div>
          )}
        </>
      ) : summary.total === 0 ? (
        <div className={styles.message}>
          <div className={styles.messageTitle} data-size="large">
            対象のタスクはありません
          </div>
          <div className={styles.messageText}>
            inbox・次にやる・いつか・条件待ちの未完了タスクがここに並びます。タスクを追加すると、優先度と見積をまとめて設定できます。
          </div>
        </div>
      ) : allSet ? (
        <div className={styles.message}>
          <div className={styles.messageTitle} data-done="">
            <Check size={18} />
            すべて設定済みです
          </div>
          <div className={styles.messageText}>
            優先度と見積がすべてのタスクに入っています。このままAIに「いつやるか」を提案してもらえます。
          </div>
          <button
            className={styles.outline}
            onClick={() => {
              setOnlyUnset(false);
              clearFilters();
            }}
          >
            すべて表示
          </button>
        </div>
      ) : (
        <div className={styles.message}>
          <div className={styles.messageTitle} data-size="small">
            条件に合うタスクはありません
          </div>
          <button
            className={styles.link}
            onClick={() => {
              setOnlyUnset(false);
              clearFilters();
            }}
          >
            絞り込みを解除
          </button>
        </div>
      )}

      {sheetTask && (
        <>
          <div className={styles.backdrop} onClick={closeSheet} />
          <div
            ref={sheetRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-labelledby="estimate-sheet-title"
            className={styles.sheet}
            onKeyDown={(e) => {
              if (e.key === "Escape") closeSheet();
            }}
          >
            <div className={styles.grip} aria-hidden="true" />
            <div className={styles.sheetHead}>
              <span>優先度と見積</span>
              <b>
                {sheetAt + 1} / {rows.length}
              </b>
            </div>
            <div className={styles.sheetTitleBlock}>
              <div id="estimate-sheet-title" className={styles.sheetTitle}>
                {sheetTask.title}
              </div>
              <div className={styles.sub}>
                <span>{subLine(sheetTask)}</span>
                <SaveStatus
                  saving={!!saving[sheetTask.id]}
                  error={!!errors[sheetTask.id]}
                />
              </div>
            </div>
            <div className={styles.field}>
              <div className={styles.fieldLabel}>優先度</div>
              <PrioritySegments
                large
                value={sheetTask.priority}
                onPick={(v) => pickPriority(sheetTask, v)}
              />
              <div className={styles.note}>
                選択中をもう一度押すと未設定に戻ります
              </div>
            </div>
            <div className={styles.field}>
              <label htmlFor="estimate-sheet-input">見積</label>
              <div className={styles.sheetChips}>
                <QuickChips
                  value={sheetTask.estimate_minutes}
                  onPick={(v) => pickEstimate(sheetTask, v)}
                />
              </div>
              <div className={styles.sheetEstimate}>
                <div
                  className={styles.estimate}
                  data-unset={!sheetTask.estimate_minutes ? "" : undefined}
                >
                  <input
                    id="estimate-sheet-input"
                    key={sheetTask.id}
                    value={draftOf(sheetTask)}
                    inputMode="numeric"
                    pattern="[0-9]*"
                    enterKeyHint="done"
                    autoComplete="off"
                    placeholder="—"
                    onChange={(e) =>
                      setDraft(sheetTask.id, sanitizeEstimate(e.target.value))
                    }
                    onBlur={() => commit(sheetTask.id)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.nativeEvent.isComposing)
                        e.currentTarget.blur();
                    }}
                  />
                  <span>分</span>
                </div>
                <span className={styles.note}>分単位で入力</span>
              </div>
            </div>
            <div className={styles.field}>
              <div className={styles.dueLabel}>
                <label htmlFor="estimate-sheet-due">対応期限</label>
                <span className={styles.note}>任意</span>
              </div>
              <div className={styles.sheetDue}>
                <div
                  className={styles.dueBox}
                  data-overdue={
                    isOverdue(sheetTask.due_date, today) ? "" : undefined
                  }
                >
                  <DueDateInput
                    id="estimate-sheet-due"
                    key={sheetTask.id}
                    value={sheetTask.due_date ?? ""}
                    onCommit={(v) => pickDue(sheetTask, v)}
                  />
                  {!sheetTask.due_date && (
                    <span className={styles.duePlaceholder} aria-hidden>
                      <CalendarIcon size={15} />
                      期限を選ぶ
                    </span>
                  )}
                </div>
                {sheetTask.due_date && (
                  <button onClick={() => pickDue(sheetTask, "")}>解除</button>
                )}
              </div>
              {sheetTask.due_date && isOverdue(sheetTask.due_date, today) && (
                <div className={styles.overdue}>
                  <WarnIcon />
                  期限切れです（{formatDue(sheetTask.due_date)}）
                </div>
              )}
            </div>
            <button
              className={styles.link}
              onClick={() => {
                closeSheet();
                setSelId(sheetTask.id);
              }}
            >
              タスク詳細を開く ›
            </button>
            <div className={styles.sheetActions}>
              <button className={styles.close} onClick={closeSheet}>
                閉じる
              </button>
              <button
                className={styles.next}
                disabled={sheetAt >= rows.length - 1}
                onClick={() => {
                  commit(sheetTask.id);
                  setSheetId(rows[sheetAt + 1].id);
                }}
              >
                {sheetAt >= rows.length - 1
                  ? "最後のタスクです"
                  : "次のタスクへ"}
              </button>
            </div>
          </div>
        </>
      )}

      <TaskDetailHost
        taskId={current?.id ?? null}
        listValues={
          current
            ? {
                priority: current.priority,
                estimate_minutes: current.estimate_minutes,
                due_date: current.due_date,
              }
            : undefined
        }
        onClose={() => {
          setSelId(null);
          refreshNow();
        }}
        onSaved={onSaved}
      />
    </div>
  );
}
