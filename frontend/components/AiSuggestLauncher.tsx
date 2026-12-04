"use client";

import { useEffect, useRef } from "react";
import { AI_DAY_OPTIONS } from "@/lib/aiSuggest";
import styles from "./AiSuggestLauncher.module.css";

const Sparkle = ({ size = 15 }: { size?: number }) => (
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

/** 3枠割り当てのヘッダーの「AIに提案してもらう」ボタン(状態でラベル・スピナー・バッジが変わる) */
export function AiSuggestButton({
  busy,
  pendingCount,
  expanded,
  onClick,
  buttonRef,
}: {
  busy: boolean;
  pendingCount: number;
  expanded: boolean;
  onClick: () => void;
  buttonRef: React.Ref<HTMLButtonElement>;
}) {
  const review = pendingCount > 0;
  const [desk, mob] = busy
    ? ["提案を作成中", "作成中"]
    : review
      ? ["AIの提案", "AI提案"]
      : ["AIに提案してもらう", "AI提案"];
  return (
    <button
      ref={buttonRef}
      className={styles.button}
      aria-haspopup="dialog"
      aria-expanded={expanded}
      title={
        busy
          ? "AIが提案を作成しています（開いて状況を確認）"
          : review
            ? `確認待ちの提案が ${pendingCount}件あります`
            : "日付・時間帯をAIに提案してもらう"
      }
      onClick={onClick}
    >
      {busy ? (
        <svg
          className={styles.spin}
          width="15"
          height="15"
          viewBox="0 0 24 24"
          fill="none"
          strokeWidth="2.4"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <path d="M12 3.5a8.5 8.5 0 1 1-8.5 8.5" />
        </svg>
      ) : (
        <Sparkle />
      )}
      <span className={styles.deskLabel}>{desk}</span>
      <span className={styles.mobLabel}>{mob}</span>
      {review && (
        <span
          className={styles.badge}
          aria-label={`確認待ち ${pendingCount}件`}
        >
          {pendingCount}
        </span>
      )}
    </button>
  );
}

/**
 * 起動ポップオーバー(対象と期間を選んで「提案を作成」)。
 * デスクトップはボタンの下、モバイルは画面下の小さなシート。
 */
export function AiSuggestLauncher({
  anchor,
  desktop,
  allCount,
  selCount,
  scope,
  days,
  loading,
  starting,
  onScope,
  onDays,
  onStart,
  onClose,
}: {
  anchor: DOMRect | null;
  desktop: boolean;
  /** 「日付・枠が未設定のタスク」の件数。読み込み中・取得できないときは null */
  allCount: number | null;
  /** 件数を読み込み中(読み込み中だけ「提案を作成」を押せなくする) */
  loading: boolean;
  selCount: number;
  scope: "all" | "sel";
  days: number;
  starting: boolean;
  onScope: (s: "all" | "sel") => void;
  onDays: (d: number) => void;
  onStart: () => void;
  onClose: () => void;
}) {
  const effScope = scope === "sel" && selCount ? "sel" : "all";
  const n = effScope === "sel" ? selCount : (allCount ?? 0);
  const noTarget = allCount !== null && n === 0;
  const dialog = useRef<HTMLDivElement>(null);

  useEffect(() => {
    dialog.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const pos =
    desktop && anchor
      ? {
          left: Math.max(12, Math.min(anchor.left, window.innerWidth - 332)),
          top: anchor.bottom + 6,
        }
      : undefined;

  const opts = [
    { key: "all" as const, label: "日付・枠が未設定のタスク", count: allCount },
    ...(selCount
      ? [{ key: "sel" as const, label: "選択したタスク", count: selCount }]
      : []),
  ];

  return (
    <div className={styles.root} data-desktop={desktop ? "" : undefined}>
      <div className={styles.backdrop} onClick={onClose} />
      <div
        ref={dialog}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="ai-pop-title"
        className={styles.pop}
        style={pos}
      >
        <div className={styles.head}>
          <div id="ai-pop-title" className={styles.title}>
            <Sparkle />
            AIに提案してもらう
          </div>
          <div className={styles.lead}>
            日付と時間帯の候補をAIが作ります。確認して反映するまで、タスクは変わりません。
          </div>
        </div>
        <fieldset className={styles.fieldset}>
          <legend className={styles.legend}>対象</legend>
          {opts.map((o) => (
            <label
              key={o.key}
              className={styles.opt}
              data-on={effScope === o.key ? "" : undefined}
            >
              <input
                type="radio"
                name="ai-scope"
                checked={effScope === o.key}
                onChange={() => onScope(o.key)}
              />
              <span className={styles.optLabel}>{o.label}</span>
              <span className={styles.optCount}>
                {o.count === null ? "…" : `${o.count}件`}
              </span>
            </label>
          ))}
        </fieldset>
        <div className={styles.field}>
          <span id="ai-pop-days" className={styles.legend}>
            期間（今日から）
          </span>
          <div
            role="radiogroup"
            aria-labelledby="ai-pop-days"
            className={styles.seg}
          >
            {AI_DAY_OPTIONS.map((d) => (
              <button
                key={d}
                role="radio"
                aria-checked={days === d}
                data-on={days === d ? "" : undefined}
                onClick={() => onDays(d)}
              >
                {d}日
              </button>
            ))}
          </div>
        </div>
        {noTarget && (
          <div className={styles.lead}>
            日付・時間帯が未設定のタスクや、予定日を過ぎたタスクがないため、提案するものがありません。
          </div>
        )}
        <div className={styles.actions}>
          <button className={styles.cancel} onClick={onClose}>
            キャンセル
          </button>
          <button
            className={styles.start}
            disabled={noTarget || starting || loading}
            title={noTarget ? "提案できるタスクがありません" : undefined}
            onClick={onStart}
          >
            提案を作成
          </button>
        </div>
      </div>
    </div>
  );
}
