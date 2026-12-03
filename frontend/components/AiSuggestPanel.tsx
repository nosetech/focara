"use client";

import { useEffect, useState } from "react";
import {
  ERROR_TEXT,
  LONG_REASON,
  SLOT_NAME,
  applySummary,
  dayLabel,
  elapsedLabel,
  formatLoad,
  groupItems,
  isEdited,
  pendingAccepted,
  type DayLoad,
  type ErrKind,
  type Phase,
  type ReviewItem,
} from "@/lib/aiSuggest";
import { SLOTS, type TimeSlot } from "@/lib/run";
import styles from "./AiSuggestPanel.module.css";

/** 提案パネルに渡す表示用の状態 */
export interface AiPanelView {
  phase: Phase;
  /** 今日(YYYY-MM-DD)。日付の見出しの「今日」に使う */
  today: string;
  createdLabel: string;
  scopeLabel: string;
  /** 期間の初日(今日)と最終日。日付の編集の範囲 */
  minDate: string;
  maxDate: string;
  queueAhead: number;
  startedAt: string | null;
  errKind: ErrKind;
  errDetail: string;
  warnings: string[];
  items: ReviewItem[];
  loads: Record<string, DayLoad>;
  /** このパネルで反映した件数(まだ反映していなければ null) */
  applyDone: number | null;
  applying: boolean;
  applyError: boolean;
  /** 待機中・実行中に状態の確認が失敗している */
  connLost: boolean;
}

export interface AiPanelHandlers {
  onPatch: (taskId: number, patch: Partial<ReviewItem>) => void;
  onAll: (accept: boolean) => void;
  onApply: () => void;
  onCancel: () => void;
  onRetry: () => void;
  onRecreate: () => void;
  onClose: () => void;
}

const Sparkle = ({ size = 16 }: { size?: number }) => (
  <svg
    width={size}
    height={size}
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

const Spinner = ({ size = 16, accent = false }) => (
  <svg
    className={`${styles.spin} ${accent ? styles.sparkle : ""}`}
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke={accent ? undefined : "currentColor"}
    strokeWidth="2.4"
    strokeLinecap="round"
    aria-hidden="true"
  >
    <path d="M12 3.5a8.5 8.5 0 1 1-8.5 8.5" />
  </svg>
);

const Chevron = ({ open, size = 12 }: { open: boolean; size?: number }) => (
  <svg
    width={size}
    height={size}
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
);

const ConnLost = ({ show }: { show: boolean }) =>
  show ? (
    <div className={styles.connLost} role="status" aria-live="polite">
      <Spinner size={12} />
      接続できません。再接続しています…
    </div>
  ) : null;

const SKEL_WIDTHS = ["62%", "48%", "70%", "54%", "40%"];

function SlotSeg({
  value,
  onPick,
  disabled,
  large = false,
  labelledBy,
}: {
  value: TimeSlot;
  onPick: (s: TimeSlot) => void;
  disabled?: boolean;
  large?: boolean;
  labelledBy?: string;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={labelledBy ? undefined : "時間帯"}
      aria-labelledby={labelledBy}
      className={large ? styles.segLarge : styles.seg}
      data-disabled={disabled ? "" : undefined}
    >
      {SLOTS.map((s) => (
        <button
          key={s.key}
          role="radio"
          aria-checked={value === s.key}
          data-on={value === s.key ? "" : undefined}
          disabled={disabled}
          onClick={() => onPick(s.key)}
        >
          {s.label}
        </button>
      ))}
    </div>
  );
}

/**
 * AIの提案パネル(AiSuggestSheet.dc.html)。
 * デスクトップは右パネル(panel)、モバイルは全画面のボトムシート(sheet)。
 */
export function AiSuggestPanel({
  variant,
  view,
  ...h
}: {
  variant: "panel" | "sheet";
  view: AiPanelView;
} & AiPanelHandlers) {
  const sheet = variant === "sheet";
  const [warnOpen, setWarnOpen] = useState(false);
  const [errOpen, setErrOpen] = useState(false);
  const [reasons, setReasons] = useState<Record<number, boolean>>({});
  const [editId, setEditId] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const { phase, items, applying } = view;
  const running = phase === "running";
  useEffect(() => {
    if (!running) return;
    const iv = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(iv);
  }, [running]);

  const review = phase === "review";
  const pending = pendingAccepted(items);
  const failedN = items.filter((i) => i.failed && !i.applied).length;
  const appliedN = items.filter((i) => i.applied).length;
  const allDone = review && appliedN > 0 && pending.length === 0;
  const summary = review ? applySummary(items, view.applyDone) : null;
  const groups = review ? groupItems(items, view.loads) : [];
  const er = ERROR_TEXT[view.errKind];
  const edRow = editId != null ? items.find((i) => i.taskId === editId) : null;
  const applyErr = view.applyError && !applying;

  const footNote = applyErr
    ? "反映できませんでした。通信状態を確認して、もう一度お試しください。"
    : failedN
      ? "反映できなかった行だけを、もう一度反映します。"
      : "反映するまで、タスクの予定は変わりません。却下した提案は反映されません。";
  const applyLabel = applying
    ? "反映中…"
    : failedN
      ? `${pending.length}件を再反映`
      : `採用 ${pending.length}件を反映`;

  const patch = (id: number, p: Partial<ReviewItem>) => {
    if (!applying) h.onPatch(id, p);
  };
  const origLabel = (i: ReviewItem) =>
    `${dayLabel(i.origDate)} ${SLOT_NAME[i.origSlot]}`;

  return (
    <div className={styles.root} data-variant={variant}>
      {sheet && <div className={styles.backdrop} onClick={h.onClose} />}
      <div
        className={styles.sheet}
        role={sheet ? "dialog" : "region"}
        aria-modal={sheet ? true : undefined}
        aria-labelledby="ai-title"
      >
        {sheet && <div className={styles.grabber} />}

        <div className={styles.header}>
          <div className={styles.headText}>
            <div className={styles.title}>
              <Sparkle />
              <span id="ai-title">AIの提案</span>
            </div>
            <div className={styles.headSub}>
              {view.createdLabel && (
                <>
                  <span className={styles.mono}>{view.createdLabel}</span> 作成
                  <span aria-hidden="true" className={styles.dot}>
                    ·
                  </span>
                </>
              )}
              {view.scopeLabel}
            </div>
          </div>
          <button
            className={styles.close}
            onClick={h.onClose}
            aria-label="AIの提案を閉じる"
          >
            <svg
              width="18"
              height="18"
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

        <div className={styles.body}>
          {phase === "pending" && (
            <div role="status" className={styles.stateBlock}>
              <svg
                width="22"
                height="22"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                aria-hidden="true"
                className={styles.ink2}
              >
                <circle cx="12" cy="12" r="8.5" />
                <path d="M12 7.5V12l3 2" />
              </svg>
              <div className={styles.stateTitle}>順番待ちです</div>
              <div className={styles.stateText}>
                {view.queueAhead
                  ? `ほかのAIジョブが${view.queueAhead}件処理中です。終わりしだい作成を始めます。`
                  : "まもなく作成を始めます。"}
              </div>
              <ConnLost show={view.connLost} />
              <button className={styles.ghostButton} onClick={h.onCancel}>
                キャンセル
              </button>
            </div>
          )}

          {running && (
            <div role="status" aria-live="polite" className={styles.running}>
              <div className={styles.runningTitle}>
                <Spinner accent />
                提案を作成しています
                <span className={styles.elapsed}>
                  {elapsedLabel(view.startedAt, now)}
                </span>
              </div>
              <div className={styles.note}>
                数十秒〜数分かかることがあります。閉じてもバックグラウンドで続きます。
              </div>
              <ConnLost show={view.connLost} />
            </div>
          )}

          {(running || phase === "loading") && (
            <div aria-hidden="true" className={styles.skel}>
              {SKEL_WIDTHS.map((w) => (
                <div key={w} className={styles.skelRow}>
                  <div className={styles.skelTop}>
                    <div className={styles.skelBar} style={{ width: w }} />
                    <div className={styles.skelPill} />
                  </div>
                  <div className={styles.skelSmall} />
                  <div className={styles.skelBlock} />
                </div>
              ))}
            </div>
          )}

          {phase === "failed" && (
            <div role="alert" className={styles.errorBlock}>
              <div className={styles.stateTitle}>{er.title}</div>
              <div className={styles.stateText}>{er.text}</div>
              {view.errDetail && (
                <>
                  <button
                    className={styles.detailToggle}
                    aria-expanded={errOpen}
                    onClick={() => setErrOpen(!errOpen)}
                  >
                    エラーの詳細
                    <Chevron open={errOpen} />
                  </button>
                  {errOpen && (
                    <pre tabIndex={0} className={styles.errDetail}>
                      {view.errDetail}
                    </pre>
                  )}
                </>
              )}
              <button className={styles.primarySmall} onClick={h.onRetry}>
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
                再実行
              </button>
            </div>
          )}

          {phase === "cancelled" && (
            <div role="status" className={styles.errorBlock}>
              <div className={styles.stateTitle}>キャンセルしました</div>
              <div className={styles.stateText}>
                タスクは変わっていません。必要になったら、もう一度作成できます。
              </div>
              <button className={styles.ghostButton} onClick={h.onRecreate}>
                もう一度作成
              </button>
            </div>
          )}

          {(review || phase === "empty") && view.warnings.length > 0 && (
            <div className={styles.warn}>
              <button
                className={styles.warnToggle}
                aria-expanded={warnOpen}
                aria-controls="ai-warn-list"
                onClick={() => setWarnOpen(!warnOpen)}
              >
                <svg
                  width="15"
                  height="15"
                  viewBox="0 0 24 24"
                  fill="none"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                  className={styles.dangerStroke}
                >
                  <path d="M12 4l9 16H3z" />
                  <path d="M12 10v4.5M12 17.5h.01" />
                </svg>
                <span className={styles.grow}>
                  AIの提案のうち{" "}
                  <span className={styles.mono}>{view.warnings.length}</span>
                  件を除外しました
                </span>
                <Chevron open={warnOpen} size={14} />
              </button>
              {warnOpen && (
                <>
                  <ul id="ai-warn-list" className={styles.warnList}>
                    {view.warnings.map((w, i) => (
                      <li key={i}>{w}</li>
                    ))}
                  </ul>
                  <div className={styles.warnNote}>
                    除外された提案は反映されません。ほかの提案はそのまま確認できます。
                  </div>
                </>
              )}
            </div>
          )}

          {phase === "empty" && (
            <div role="status" className={styles.emptyBlock}>
              <div className={styles.stateTitle}>
                提案できるタスクはありませんでした
              </div>
              <div className={styles.stateText}>
                日付や時間帯が未設定のタスクがない、またはAIが期間内に置ける日を見つけられませんでした。
              </div>
              <button className={styles.ghostButton} onClick={h.onRecreate}>
                もう一度作成
              </button>
            </div>
          )}

          {summary && (
            <div
              role="status"
              className={styles.summary}
              data-ok={summary.ok ? "" : undefined}
            >
              <svg
                width="15"
                height="15"
                viewBox="0 0 24 24"
                fill="none"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path
                  d={
                    summary.ok
                      ? "M5 12.5l4.5 4.5L19 7.5"
                      : "M12 7.5v5.5M12 16.5h.01"
                  }
                />
              </svg>
              <span>{summary.text}</span>
            </div>
          )}

          {groups.map((g) => (
            <section
              key={g.date}
              aria-label={`${dayLabel(g.date)}の提案`}
              className={styles.group}
            >
              <div className={styles.groupHead}>
                <span className={styles.groupDate}>
                  {dayLabel(g.date)}
                  {g.date === view.today && (
                    <span className={styles.rel}>今日</span>
                  )}
                </span>
                <span
                  className={styles.groupLoad}
                  data-heavy={g.heavy ? "" : undefined}
                >
                  既存 <span className={styles.mono}>{g.load.count}</span>件 ·{" "}
                  {formatLoad(g.load.est)}
                  <span aria-hidden="true" className={styles.plus}>
                    ＋
                  </span>
                  提案 <span className={styles.mono}>{g.addCount}</span>件
                  {g.heavy && " · 多め"}
                </span>
              </div>
              {g.items.map((r) => {
                const done = r.applied;
                const ro = done || r.locked;
                const ed = isEdited(r);
                const open = !!reasons[r.taskId];
                const op = done || r.accept ? 1 : 0.45;
                return (
                  <div key={r.taskId} className={styles.row}>
                    <div className={styles.rowTop}>
                      <div className={styles.rowHead} style={{ opacity: op }}>
                        <div className={styles.rowTitleLine}>
                          <span className={styles.rowTitle}>{r.title}</span>
                          {ed && <span className={styles.badge}>編集済み</span>}
                        </div>
                        <div className={styles.rowMeta}>
                          {r.meta && <span>{r.meta}</span>}
                          {r.time && (
                            <span className={styles.time}>{r.time}〜</span>
                          )}
                          {r.dayTag && (
                            <span title="曜日種別" className={styles.tag}>
                              {r.dayTag}
                            </span>
                          )}
                        </div>
                      </div>
                      {!done && (
                        <div
                          role="radiogroup"
                          aria-label={`「${r.title}」の提案`}
                          aria-disabled={applying || undefined}
                          className={styles.seg}
                          data-disabled={applying ? "" : undefined}
                        >
                          <button
                            role="radio"
                            aria-checked={r.accept}
                            data-on={r.accept ? "" : undefined}
                            disabled={applying}
                            onClick={() => patch(r.taskId, { accept: true })}
                          >
                            採用
                          </button>
                          <button
                            role="radio"
                            aria-checked={!r.accept}
                            data-on={!r.accept ? "" : undefined}
                            disabled={applying}
                            onClick={() => patch(r.taskId, { accept: false })}
                          >
                            却下
                          </button>
                        </div>
                      )}
                      {done && (
                        <span className={styles.applied}>
                          <svg
                            width="13"
                            height="13"
                            viewBox="0 0 24 24"
                            fill="none"
                            strokeWidth="2.6"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            aria-hidden="true"
                            className={styles.sparkle}
                          >
                            <path d="M5 12.5l4.5 4.5L19 7.5" />
                          </svg>
                          反映済み
                        </span>
                      )}
                    </div>

                    <div className={styles.compare} style={{ opacity: op }}>
                      <div className={styles.cmpLine}>
                        <span className={styles.cmpKey}>現在</span>
                        <span
                          className={styles.cur}
                          data-expired={r.curExpired ? "" : undefined}
                        >
                          {r.curExpired
                            ? `${r.curLabel}（期限切れ）`
                            : r.curLabel}
                        </span>
                      </div>
                      <div className={styles.propLine}>
                        <span className={styles.cmpKey}>提案</span>
                        {!sheet && !ro ? (
                          <div className={styles.inlineEdit}>
                            <input
                              type="date"
                              className={styles.dateInput}
                              data-edited={ed ? "" : undefined}
                              value={r.date}
                              min={view.minDate}
                              max={view.maxDate}
                              disabled={applying}
                              aria-label={`「${r.title}」の提案の日付`}
                              onChange={(e) =>
                                e.target.value &&
                                patch(r.taskId, { date: e.target.value })
                              }
                            />
                            <SlotSeg
                              value={r.slot}
                              disabled={applying}
                              onPick={(s) => patch(r.taskId, { slot: s })}
                            />
                          </div>
                        ) : (
                          <>
                            <span className={styles.propLabel}>
                              {dayLabel(r.date)} {SLOT_NAME[r.slot]}
                            </span>
                            {sheet && !ro && (
                              <button
                                className={styles.changeButton}
                                disabled={applying}
                                aria-label={`「${r.title}」の提案を変更`}
                                onClick={() => setEditId(r.taskId)}
                              >
                                変更
                              </button>
                            )}
                          </>
                        )}
                      </div>
                      {r.locked && !done && (
                        <div className={styles.subNote}>
                          予定時刻があるため、日付・時間帯は変更できません。
                        </div>
                      )}
                      {ed && (
                        <div className={styles.subNote}>
                          AIの提案: {origLabel(r)}
                          {!done && (
                            <button
                              className={styles.revert}
                              disabled={applying}
                              onClick={() =>
                                patch(r.taskId, {
                                  date: r.origDate,
                                  slot: r.origSlot,
                                })
                              }
                            >
                              元に戻す
                            </button>
                          )}
                        </div>
                      )}
                    </div>

                    {r.reason && (
                      <div className={styles.reason} style={{ opacity: op }}>
                        <svg
                          width="12"
                          height="12"
                          viewBox="0 0 24 24"
                          fill="none"
                          strokeWidth="1.6"
                          strokeLinejoin="round"
                          aria-hidden="true"
                          className={styles.reasonIcon}
                        >
                          <path d="M11 3.5l1.7 4.6 4.6 1.7-4.6 1.7L11 16.1l-1.7-4.6L4.7 9.8l4.6-1.7z" />
                        </svg>
                        <div className={styles.grow}>
                          <div
                            className={styles.reasonText}
                            data-open={open ? "" : undefined}
                          >
                            {r.reason}
                          </div>
                          {r.reason.length > LONG_REASON && (
                            <button
                              className={styles.reasonToggle}
                              aria-expanded={open}
                              onClick={() =>
                                setReasons({ ...reasons, [r.taskId]: !open })
                              }
                            >
                              {open ? "閉じる" : "続きを読む"}
                            </button>
                          )}
                        </div>
                      </div>
                    )}

                    {r.failed && !done && (
                      <div role="alert" className={styles.failed}>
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
                        <span>反映できませんでした: {r.failReason}</span>
                      </div>
                    )}
                  </div>
                );
              })}
            </section>
          ))}
        </div>

        {review && (
          <div className={styles.foot}>
            {!allDone ? (
              <>
                <div
                  role={applyErr ? "alert" : undefined}
                  className={styles.footNote}
                  data-error={applyErr ? "" : undefined}
                >
                  {applyErr && (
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
                  )}
                  <span>{footNote}</span>
                </div>
                <div className={styles.footRow}>
                  <button
                    className={styles.linkButton}
                    disabled={applying || !items.some((i) => !i.applied)}
                    onClick={() => h.onAll(true)}
                  >
                    すべて採用
                  </button>
                  <button
                    className={styles.linkButton}
                    disabled={applying || !items.some((i) => !i.applied)}
                    onClick={() => h.onAll(false)}
                  >
                    すべて却下
                  </button>
                  <button
                    className={styles.applyButton}
                    disabled={applying || pending.length === 0}
                    aria-busy={applying || undefined}
                    data-busy={applying ? "" : undefined}
                    onClick={h.onApply}
                  >
                    {applying && <Spinner size={15} />}
                    {applyLabel}
                  </button>
                </div>
              </>
            ) : (
              <div className={styles.footRow}>
                <button className={styles.linkButton} onClick={h.onRecreate}>
                  もう一度作成
                </button>
                <button className={styles.closeButton} onClick={h.onClose}>
                  閉じる
                </button>
              </div>
            )}
          </div>
        )}

        {sheet && edRow && (
          <>
            <div
              className={styles.editBackdrop}
              onClick={() => setEditId(null)}
            />
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby="ai-edit-title"
              className={styles.editSheet}
            >
              <div className={styles.grabber} />
              <div>
                <div id="ai-edit-title" className={styles.editTitle}>
                  提案を変更
                </div>
                <div className={styles.editSub}>{edRow.title}</div>
              </div>
              <label className={styles.editLabel}>
                日付
                <input
                  type="date"
                  className={styles.editDate}
                  value={edRow.date}
                  min={view.minDate}
                  max={view.maxDate}
                  onChange={(e) =>
                    e.target.value &&
                    patch(edRow.taskId, { date: e.target.value })
                  }
                />
              </label>
              <div className={styles.editField}>
                <span id="ai-ed-slot" className={styles.editLabelText}>
                  時間帯
                </span>
                <SlotSeg
                  large
                  labelledBy="ai-ed-slot"
                  value={edRow.slot}
                  onPick={(s) => patch(edRow.taskId, { slot: s })}
                />
              </div>
              {isEdited(edRow) && (
                <div className={styles.editOrig}>
                  AIの提案: {origLabel(edRow)}
                  <button
                    className={styles.revert}
                    onClick={() =>
                      patch(edRow.taskId, {
                        date: edRow.origDate,
                        slot: edRow.origSlot,
                      })
                    }
                  >
                    元に戻す
                  </button>
                </div>
              )}
              <button
                className={styles.doneButton}
                onClick={() => setEditId(null)}
              >
                完了
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
