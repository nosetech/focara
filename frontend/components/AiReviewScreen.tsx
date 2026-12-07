"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, apiFetch } from "@/lib/api";
import {
  applyFailures,
  confirmCopy,
  isAllSelected,
  mergeRows,
  pruneSelection,
  registeredAt,
  relativeAgo,
  revertResults,
  reviewResults,
  summarize,
  summaryText,
  toastText,
  toggleAll,
  toggleSelection,
  whenLabel,
  type AiRegistration,
  type ItemResult,
  type ResultSummary,
  type ReviewItem,
  type ReviewKind,
  type RevertItem,
} from "@/lib/aiReview";
import { useOrganize } from "./OrganizeContext";
import { OrganizeEmpty } from "./OrganizeStates";
import { TaskDetailHost } from "./TaskDetailHost";
import { useTaskDetailSync } from "./useTaskDetailSync";
import styles from "./AiReviewScreen.module.css";

type Load =
  | { state: "loading" }
  | { state: "error"; detail: string }
  | { state: "ready" };

const sparkle = (
  <>
    <path d="M11 3.5l1.7 4.6 4.6 1.7-4.6 1.7L11 16.1l-1.7-4.6L4.7 9.8l4.6-1.7z" />
    <path d="M18 14.5l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z" />
  </>
);

const check = (
  <svg
    width="11"
    height="11"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="3.2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M5 12.5l4.5 4.5L19 7.5" />
  </svg>
);

function errorDetail(e: unknown): string {
  if (e instanceof ApiError)
    return `GET /api/ai/registrations\n${e.status} ${e.message}`;
  return `GET /api/ai/registrations\n${e instanceof Error ? e.message : String(e)}`;
}

/** 整理画面の「AI登録の確認」。MCP 経由で AI が登録したタスクを、承認・取り消しする。 */
export function AiReviewScreen() {
  const { projects, refreshCounts, showToast } = useOrganize();
  const [rows, setRows] = useState<AiRegistration[]>([]);
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [selected, setSelected] = useState<number[]>([]);
  const [busy, setBusy] = useState<{ kind: ReviewKind; ids: number[] } | null>(
    null,
  );
  const [fail, setFail] = useState<Record<number, string>>({});
  const [summary, setSummary] = useState<ResultSummary | null>(null);
  const [confirmIds, setConfirmIds] = useState<number[] | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [openId, setOpenId] = useState<number | null>(null);
  const [now, setNow] = useState(() => new Date());
  const failRef = useRef(fail);
  const busyRef = useRef(false);
  const seqRef = useRef(0);
  const rowsRef = useRef<AiRegistration[]>([]);
  // サーバーの未確認一覧にある行。これに無く理由だけ残っている行は、次の操作で外す
  const [freshIds, setFreshIds] = useState<number[]>([]);
  useEffect(() => {
    failRef.current = fail;
  }, [fail]);

  const fetchAll = useCallback(
    async (initial: boolean) => {
      const seq = ++seqRef.current;
      if (initial) setLoad({ state: "loading" });
      try {
        const res = await apiFetch<{ items: AiRegistration[] }>(
          "/ai/registrations",
        );
        // 後から始めた取り直しがあれば、この(古い)応答は捨てる
        if (seq !== seqRef.current) return;
        const next = mergeRows(res.items, rowsRef.current, failRef.current);
        rowsRef.current = next;
        setRows(next);
        setFreshIds(res.items.map((t) => t.id));
        setSelected((sel) => pruneSelection(sel, next));
        setNow(new Date());
        setLoad({ state: "ready" });
      } catch (e) {
        if (seq !== seqRef.current) return;
        if (initial) setLoad({ state: "error", detail: errorDetail(e) });
        else showToast({ msg: "更新できませんでした。もう一度お試しください" });
      }
    },
    [showToast],
  );

  const { onSaved, refreshNow } = useTaskDetailSync(() => {
    void fetchAll(false);
    refreshCounts();
  });

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void fetchAll(true);
  }, [fetchAll]);

  const projectName = useCallback(
    (id: number | null) => projects.find((p) => p.id === id)?.name ?? "",
    [projects],
  );

  const current = rows.find((t) => t.id === openId) ?? null;
  const allSelected = isAllSelected(selected, rows);
  const processing = busy !== null;

  /** 承認・取り消しを実行する。項目ごとの結果を行に反映し、一覧・バッジを取り直す。 */
  const run = async (kind: ReviewKind, ids: number[]) => {
    if (busyRef.current || ids.length === 0) return;
    busyRef.current = true;
    setConfirmIds(null);
    setBusy({ kind, ids });
    // 前回の失敗で残っていた、すでに一覧にない行は片付ける
    const gone = rowsRef.current.filter(
      (r) => !freshIds.includes(r.id) && !ids.includes(r.id),
    );
    if (gone.length > 0) {
      const goneIds = new Set(gone.map((r) => r.id));
      rowsRef.current = rowsRef.current.filter((r) => !goneIds.has(r.id));
      setRows(rowsRef.current);
      const cleaned = { ...failRef.current };
      for (const id of goneIds) delete cleaned[id];
      failRef.current = cleaned;
      setFail(cleaned);
    }
    try {
      let results: ItemResult[];
      if (kind === "approve") {
        const res = await apiFetch<{ results: ReviewItem[] }>(
          "/ai/registrations/review",
          { method: "POST", body: { task_ids: ids } },
        );
        results = reviewResults(res.results);
      } else {
        const res = await apiFetch<{ results: RevertItem[] }>(
          "/ai/registrations/revert",
          { method: "POST", body: { task_ids: ids } },
        );
        results = revertResults(res.results);
      }
      const sum = summarize(kind, results);
      const nextFail = applyFailures(failRef.current, ids, results);
      failRef.current = nextFail;
      setFail(nextFail);
      setSummary(sum.ng > 0 ? sum : null);
      setSelected((sel) => sel.filter((id) => !ids.includes(id)));
      // 成功した行は、取り直しに失敗しても一覧から外す
      const okIds = new Set(results.filter((r) => r.ok).map((r) => r.taskId));
      rowsRef.current = rowsRef.current.filter((r) => !okIds.has(r.id));
      setRows(rowsRef.current);
      const toast = toastText(sum);
      if (toast) showToast({ msg: toast });
      await fetchAll(false);
      refreshCounts();
    } catch {
      showToast({ msg: "実行できませんでした。もう一度お試しください" });
    } finally {
      busyRef.current = false;
      setBusy(null);
    }
  };

  const confirmTargets = (confirmIds ?? [])
    .map((id) => rows.find((r) => r.id === id))
    .filter((r): r is AiRegistration => !!r);
  const copy = confirmCopy(confirmTargets);

  const askRevert = (ids: number[]) => {
    if (!busyRef.current && ids.length > 0) setConfirmIds(ids);
  };

  const label = (kind: ReviewKind, base: string, ids?: number[]) =>
    busy &&
    busy.kind === kind &&
    (!ids || ids.some((i) => busy.ids.includes(i)))
      ? "処理中…"
      : base;

  if (load.state === "loading")
    return (
      <div className={styles.skeleton} aria-busy="true" aria-label="読み込み中">
        <div className={styles.skelHead}>
          <i className={styles.skelBox} />
          <i style={{ width: 90, height: 12 }} />
        </div>
        {[58, 44, 66, 50, 38].map((w) => (
          <div key={w} className={styles.skelRow}>
            <i className={styles.skelBox} />
            <div className={styles.skelBody}>
              <i style={{ width: `${w}%`, height: 14 }} />
              <i style={{ width: "80%", height: 10 }} />
              <i style={{ width: "40%", height: 10 }} />
            </div>
            <i className={styles.skelAction} />
          </div>
        ))}
      </div>
    );

  if (load.state === "error")
    return (
      <ErrorView detail={load.detail} onRetry={() => void fetchAll(true)} />
    );

  return (
    <>
      {summary && summaryText(summary) && (
        <div className={styles.summary} role="status">
          <svg
            width="15"
            height="15"
            viewBox="0 0 24 24"
            fill="none"
            stroke="var(--danger)"
            strokeWidth="2.2"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <circle cx="12" cy="12" r="9" />
            <path d="M12 7.5v5.5M12 16.5h.01" />
          </svg>
          <span className={styles.summaryText}>{summaryText(summary)}</span>
          <button
            className={styles.summaryClose}
            onClick={() => setSummary(null)}
            aria-label="要約を閉じる"
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              aria-hidden="true"
            >
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>
      )}

      {rows.length === 0 ? (
        <div className={styles.empty}>
          <OrganizeEmpty
            title="確認待ちのAI登録はありません"
            text="AIがMCP経由で登録したタスクは、inboxに入ると同時にここへ並びます。内容を確かめて、承認するか取り消してください。"
          />
        </div>
      ) : (
        <div
          className={styles.wrap}
          data-has-bar={selected.length > 0 ? "" : undefined}
        >
          <div className={styles.head}>
            <button
              role="checkbox"
              aria-checked={allSelected}
              aria-label={allSelected ? "すべての選択を解除" : "すべて選択"}
              className={styles.check}
              onClick={() => setSelected(toggleAll(selected, rows))}
            >
              <span data-on={allSelected ? "" : undefined}>
                {allSelected && check}
              </span>
            </button>
            <span className={styles.headLabel}>
              すべて選択<span className={styles.mono}>{rows.length}件</span>
            </span>
            <button
              className={styles.outline}
              disabled={processing}
              onClick={() =>
                void run(
                  "approve",
                  rows.filter((r) => freshIds.includes(r.id)).map((r) => r.id),
                )
              }
            >
              {busy?.kind === "approve" &&
              busy.ids.length === rows.length &&
              rows.length > 1
                ? "処理中…"
                : "すべて承認"}
            </button>
          </div>

          {selected.length > 0 && (
            <div
              className={styles.bar}
              role="region"
              aria-label="選択中のタスク"
            >
              <span className={styles.barCount} aria-live="polite">
                <span className={styles.mono}>{selected.length}</span>件選択中
              </span>
              <button
                className={`${styles.barButton} ${styles.barStrong}`}
                disabled={processing}
                onClick={() => void run("approve", selected)}
              >
                <span className={styles.long}>
                  {label("approve", "選択を承認")}
                </span>
                <span className={styles.short}>{label("approve", "承認")}</span>
              </button>
              <span className={styles.dotSep} aria-hidden="true">
                ·
              </span>
              <button
                className={styles.barButton}
                disabled={processing}
                onClick={() => askRevert(selected)}
              >
                <span className={styles.long}>
                  {label("revert", "選択を取り消し")}
                </span>
                <span className={styles.short}>
                  {label("revert", "取り消し")}
                </span>
              </button>
              <span className={styles.dotSep} aria-hidden="true">
                ·
              </span>
              <button
                className={styles.barButton}
                onClick={() => setSelected([])}
                aria-label="選択解除"
              >
                <span className={styles.long}>選択解除</span>
                <svg
                  className={styles.short}
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  aria-hidden="true"
                >
                  <path d="M6 6l12 12M18 6L6 18" />
                </svg>
              </button>
            </div>
          )}

          <ul className={styles.list}>
            {rows.map((t) => {
              const on = selected.includes(t.id);
              const mine = busy?.ids.includes(t.id) ?? false;
              const when = whenLabel(t);
              const hot =
                (confirmIds ?? []).includes(t.id) ||
                (mine && busy?.kind === "revert");
              return (
                <li
                  key={t.id}
                  className={styles.row}
                  data-focused={current?.id === t.id ? "" : undefined}
                  onClick={() => {
                    setOpenId(t.id);
                    setDetailOpen(true);
                  }}
                >
                  <button
                    role="checkbox"
                    aria-checked={on}
                    aria-label={`「${t.title}」を選択`}
                    className={styles.check}
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelected(toggleSelection(selected, t.id));
                    }}
                  >
                    <span data-on={on ? "" : undefined}>{on && check}</span>
                  </button>
                  <div className={styles.main}>
                    <div className={styles.text}>
                      <button
                        className={styles.title}
                        onClick={(e) => {
                          e.stopPropagation();
                          setOpenId(t.id);
                          setDetailOpen(true);
                        }}
                      >
                        {t.title}
                      </button>
                      {t.memo && (
                        <div className={styles.memo} title={t.memo}>
                          {t.memo}
                        </div>
                      )}
                      <div className={styles.meta}>
                        <span
                          data-unset={when.unset ? "" : undefined}
                          className={styles.when}
                        >
                          {when.text}
                        </span>
                        {projectName(t.project_id) && (
                          <span>{projectName(t.project_id)}</span>
                        )}
                        <span
                          className={styles.ago}
                          title={registeredAt(t.created_at)}
                        >
                          <svg
                            width="11"
                            height="11"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="var(--accent)"
                            strokeWidth="1.6"
                            strokeLinejoin="round"
                            aria-hidden="true"
                          >
                            {sparkle}
                          </svg>
                          登録 {relativeAgo(t.created_at, now)}
                        </span>
                      </div>
                      {fail[t.id] && (
                        <div className={styles.fail} role="alert">
                          <svg
                            width="13"
                            height="13"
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
                          <span>{fail[t.id]}</span>
                        </div>
                      )}
                    </div>
                    <div
                      className={styles.actions}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        className={styles.approve}
                        disabled={processing}
                        onClick={() => void run("approve", [t.id])}
                      >
                        {mine && busy?.kind === "approve" ? "処理中…" : "承認"}
                      </button>
                      <button
                        className={styles.revert}
                        data-hot={hot ? "" : undefined}
                        disabled={processing}
                        onClick={() => askRevert([t.id])}
                      >
                        {mine && busy?.kind === "revert"
                          ? "処理中…"
                          : "取り消し"}
                      </button>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {confirmIds && confirmTargets.length > 0 && (
        <ConfirmRevert
          title={copy.title}
          text={copy.text}
          item={copy.item}
          onCancel={() => setConfirmIds(null)}
          onConfirm={() =>
            void run(
              "revert",
              confirmTargets.map((t) => t.id),
            )
          }
        />
      )}

      <TaskDetailHost
        taskId={current?.id ?? null}
        showEmpty
        sheetOpen={detailOpen}
        onClose={() => {
          setOpenId(null);
          setDetailOpen(false);
          refreshNow();
        }}
        onSaved={onSaved}
        aiPending={
          current && !fail[current.id]
            ? {
                registered: relativeAgo(current.created_at, now),
                busy: busy?.ids.includes(current.id) ?? false,
                onApprove: () => void run("approve", [current.id]),
              }
            : undefined
        }
      />
    </>
  );
}

function ErrorView({
  detail,
  onRetry,
}: {
  detail: string;
  onRetry: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className={styles.error} role="alert">
      <div className={styles.errorTitle}>読み込めませんでした</div>
      <div className={styles.errorText}>
        AI登録の一覧を取得できませんでした。通信状態を確認して、再読み込みしてください。
      </div>
      <button
        className={styles.detailToggle}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        エラーの詳細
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
          style={{ transform: open ? "rotate(180deg)" : "none" }}
        >
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>
      {open && (
        <pre className={styles.detail} tabIndex={0}>
          {detail}
        </pre>
      )}
      <button className={styles.reload} onClick={onRetry}>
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
}

/** 取り消しの確認。デスクトップは中央のダイアログ、モバイルは下からのシート(CSS で切り替え)。 */
function ConfirmRevert({
  title,
  text,
  item,
  onCancel,
  onConfirm,
}: {
  title: string;
  text: string;
  item: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    // 破壊的操作なので、最初のフォーカスは「キャンセル」
    cancel.current?.focus();
    return () => prev?.focus?.();
  }, []);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      onCancel();
      return;
    }
    if (e.key !== "Tab") return;
    const els = box.current?.querySelectorAll<HTMLElement>("button");
    if (!els || els.length === 0) return;
    const first = els[0];
    const last = els[els.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  return (
    <>
      <div className={styles.backdrop} onClick={onCancel} />
      <div
        ref={box}
        className={styles.confirm}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="ar-confirm-title"
        aria-describedby="ar-confirm-desc"
        onKeyDown={onKeyDown}
      >
        <div className={styles.grabber} aria-hidden="true" />
        <div id="ar-confirm-title" className={styles.confirmTitle}>
          {title}
        </div>
        <div id="ar-confirm-desc" className={styles.confirmText}>
          {text}
          {item && <span className={styles.confirmItem}>{item}</span>}
        </div>
        <div className={styles.confirmActions}>
          <button ref={cancel} className={styles.cancel} onClick={onCancel}>
            キャンセル
          </button>
          <button className={styles.danger} onClick={onConfirm}>
            取り消す
          </button>
        </div>
      </div>
    </>
  );
}
