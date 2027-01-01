"use client";

import { useEffect, useState } from "react";
import { elapsedText } from "@/lib/tocImport";
import {
  memoCount,
  summaryDate,
  summaryFailText,
  summaryMeta,
  summaryPhase,
  type BookDetail,
} from "@/lib/reading";
import { MarkdownView } from "./MarkdownView";
import styles from "./BookSummary.module.css";

const svg = (d: string, size = 15, width = 1.8) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={width}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d={d} />
  </svg>
);

const SPARK =
  "M11 3.5l1.7 4.6 4.6 1.7-4.6 1.7L11 16.1l-1.7-4.6L4.7 9.8l4.6-1.7zM18 14.5l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z";
const REASON_ID = "book-summary-reason";

/** メモも要約も無い本は、要約を開けない */
const unavailable = (b: BookDetail) =>
  summaryPhase(b) === "none" && memoCount(b.tasks) === 0;

export function SummaryButton({
  book,
  open,
  onToggle,
}: {
  book: BookDetail;
  open: boolean;
  onToggle: () => void;
}) {
  const phase = summaryPhase(book);
  const disabled = unavailable(book);
  return (
    <button
      type="button"
      className={styles.toggle}
      disabled={disabled}
      aria-expanded={open}
      aria-describedby={disabled ? REASON_ID : undefined}
      onClick={onToggle}
    >
      {svg(SPARK, 15, 1.6)}
      要約
      {(phase === "queued" || phase === "running") && (
        <small>· {phase === "queued" ? "順番待ち" : "作成中"}</small>
      )}
    </button>
  );
}

export function SummaryReason({ book }: { book: BookDetail }) {
  if (!unavailable(book)) return null;
  return (
    <p id={REASON_ID} className={styles.reason}>
      {svg("M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 11v5M12 8h.01", 13)}
      <span>
        章のメモがまだないため、要約は作れません。実行画面で章を読み終えたときに「学び・メモ・感想」を残すと作れるようになります。
      </span>
    </p>
  );
}

export function SummarySection({
  book,
  memos,
  queue,
  sending,
  onStart,
  onCancel,
  onClose,
}: {
  book: BookDetail;
  memos: number;
  queue: number;
  sending: boolean;
  onStart: () => void;
  onCancel: () => void;
  onClose: () => void;
}) {
  const phase = summaryPhase(book);
  const blocked = sending || memos === 0;
  // メモを消した後は、作り直せない
  if (unavailable(book)) return null;
  return (
    <section className={styles.section} aria-labelledby="book-summary-title">
      <div className={styles.head}>
        <h3 id="book-summary-title">要約</h3>
        <button type="button" aria-label="要約を閉じる" onClick={onClose}>
          {svg("M6 6l12 12M18 6L6 18")}
        </button>
      </div>
      {phase === "none" && (
        <>
          <p className={styles.lead}>
            まだ要約はありません。章のメモ（<span>{memos}</span>
            件）から、この本の学びを1ページにまとめます。
          </p>
          <button
            type="button"
            className={styles.primary}
            disabled={blocked}
            onClick={onStart}
          >
            要約を作る
          </button>
        </>
      )}
      {phase === "queued" && (
        <div className={styles.queued} role="status">
          {svg("M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM12 7.5V12l3 2")}
          <div>
            <strong>順番を待っています</strong>
            <span>
              {queue > 0 ? `前に${queue}件あります。` : "まもなく始まります。"}
              始まるまではキャンセルできます。
            </span>
          </div>
          <button type="button" onClick={onCancel}>
            キャンセル
          </button>
        </div>
      )}
      {phase === "running" && (
        <Running startedAt={book.summary_job?.started_at ?? null} />
      )}
      {phase === "failed" && (
        <div className={styles.failed} role="alert">
          {svg(
            "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7.5v5.5M12 16.5h.01",
            15,
            2.2,
          )}
          <div>
            <strong>要約を作れませんでした</strong>
            <span>{summaryFailText(book.summary_job?.error ?? null)}</span>
          </div>
          <button
            type="button"
            className={styles.primary}
            disabled={blocked}
            onClick={onStart}
          >
            再試行
          </button>
        </div>
      )}
      {(phase === "done" || phase === "failed") && book.summary && (
        <>
          {phase === "failed" && (
            <p className={styles.note}>
              前回の要約（{summaryDate(book.summary_generated_at)}{" "}
              生成）を表示しています
            </p>
          )}
          <div className={styles.text}>
            <MarkdownView source={book.summary} />
          </div>
          <div className={styles.foot}>
            <span>{summaryMeta(book)}</span>
            {phase === "done" && (
              <button type="button" disabled={blocked} onClick={onStart}>
                {svg("M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7", 13)}
                再生成
              </button>
            )}
          </div>
        </>
      )}
      {memos === 0 && (
        <p className={styles.note}>章のメモがないため、作り直せません。</p>
      )}
    </section>
  );
}

function Running({ startedAt }: { startedAt: string | null }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <div className={styles.running} role="status">
      <div className={styles.runHead}>
        <span className={styles.spin}>
          {svg("M12 3.5a8.5 8.5 0 1 1-8.5 8.5", 15, 2.4)}
        </span>
        <strong>要約を作成しています</strong>
        {/* 毎秒の読み上げを避ける */}
        <span className={styles.elapsed} aria-hidden="true">
          {elapsedText(startedAt, now)}
        </span>
      </div>
      <div className={styles.skeleton} aria-hidden="true">
        {[36, 92, 84, 70, 30, 88, 62].map((w) => (
          <i key={w} style={{ width: `${w}%` }} />
        ))}
      </div>
      <p>数十秒〜数分かかります。閉じてもバックグラウンドで続きます。</p>
    </div>
  );
}
