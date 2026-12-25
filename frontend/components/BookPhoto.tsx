"use client";

import { useEffect, useState } from "react";
import { elapsedText, failText, sizeText } from "@/lib/tocImport";
import type { TocImport } from "./useTocImport";
import styles from "./BookPhoto.module.css";

const ErrorIcon = ({ size = 12 }: { size?: number }) => (
  <svg
    width={size}
    height={size}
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
);

function Elapsed({ startedAt }: { startedAt: string | null }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return <span className={styles.elapsed}>{elapsedText(startedAt, now)}</span>;
}

/** 本の登録シートの「目次の写真」。写真の選択と、読み取りの状態を表示する。 */
export function BookPhoto({ toc }: { toc: TocImport }) {
  const { images, phase, busy } = toc;
  const failed = phase === "failed" ? failText(toc.job?.error ?? null) : null;
  const bad = images.filter((i) => i.error);

  return (
    <>
      <div className={styles.photo}>
        <p className={styles.lead}>
          目次のページを撮った写真を選んでください。何枚かに分かれていても、まとめて読み取れます。
        </p>
        <div className={styles.thumbs} role="list" aria-label="選んだ写真">
          {images.map((image) => (
            <div key={image.id} className={styles.thumb} role="listitem">
              <div
                className={styles.frame}
                data-bad={image.error ? "" : undefined}
              >
                {/* 選んだ端末内の画像の表示なので next/image は使わない */}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {!image.error && <img src={image.url} alt="" />}
              </div>
              <span
                className={styles.name}
                data-bad={image.error ? "" : undefined}
                title={image.file.name}
              >
                {image.file.name}
              </span>
              <span className={styles.size}>{sizeText(image.file.size)}</span>
              <button
                type="button"
                className={styles.remove}
                aria-label={`${image.file.name} を外す`}
                disabled={busy}
                onClick={() => toc.removeImage(image.id)}
              >
                <svg
                  width="11"
                  height="11"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.4"
                  aria-hidden="true"
                >
                  <path d="M6 6l12 12M18 6L6 18" />
                </svg>
              </button>
            </div>
          ))}
          <label className={styles.add} data-disabled={busy || undefined}>
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp"
              multiple
              disabled={busy}
              aria-label="目次の写真を追加"
              onChange={(e) => {
                toc.addFiles(Array.from(e.target.files ?? []));
                e.target.value = "";
              }}
            />
            <span>
              <svg
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                aria-hidden="true"
              >
                <path d="M12 5v14M5 12h14" />
              </svg>
              {images.length ? "写真を追加" : "写真を選ぶ"}
            </span>
          </label>
        </div>
        {bad.length > 0 && (
          <div className={styles.errors} role="alert">
            {bad.map((i) => (
              <div key={i.id}>
                <ErrorIcon />
                <span>
                  <code>{i.file.name}</code>: {i.error}
                </span>
              </div>
            ))}
          </div>
        )}
        <div className={styles.limit}>JPEG・PNG・WebP、1枚 10MB まで</div>
        <div className={styles.action}>
          <button
            type="button"
            className={styles.run}
            disabled={busy || toc.blocked}
            onClick={() => void toc.start()}
          >
            <svg
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M11 3.5l1.7 4.6 4.6 1.7-4.6 1.7L11 16.1l-1.7-4.6L4.7 9.8l4.6-1.7z" />
            </svg>
            読み取る
          </button>
          {!busy && <span>{toc.reason}</span>}
        </div>
        {toc.sendError && (
          <div className={styles.errors} role="alert">
            <div>
              <ErrorIcon />
              <span>{toc.sendError}</span>
            </div>
          </div>
        )}
      </div>

      {phase === "pending" && (
        <div className={styles.queued} role="status">
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <circle cx="12" cy="12" r="8.5" />
            <path d="M12 7.5V12l3 2" />
          </svg>
          <div>
            <b>順番を待っています</b>
            <span>
              {toc.queue
                ? `前に${toc.queue}件あります。`
                : "まもなく始まります。"}
              始まるまではキャンセルできます。
            </span>
          </div>
          <button type="button" onClick={() => void toc.cancel()}>
            キャンセル
          </button>
        </div>
      )}
      {(phase === "sending" || phase === "loading" || phase === "running") && (
        <div className={styles.running} role="status" aria-live="polite">
          <div className={styles.runHead}>
            <svg
              className={styles.spinner}
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.4"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="M12 3.5a8.5 8.5 0 1 1-8.5 8.5" />
            </svg>
            <b>
              {phase === "sending"
                ? "写真を送っています"
                : phase === "loading"
                  ? "状態を確認しています"
                  : "目次を読み取っています"}
            </b>
            {phase === "running" && (
              <Elapsed startedAt={toc.job?.started_at ?? null} />
            )}
          </div>
          <div className={styles.skeleton} aria-hidden="true">
            {["62%", "48%", "70%", "40%", "56%"].map((w) => (
              <div key={w}>
                <span style={{ width: w }} />
                <span />
              </div>
            ))}
          </div>
          {phase === "running" && (
            <span className={styles.hint}>
              数十秒〜数分かかることがあります。実行中は取り消せません。
            </span>
          )}
        </div>
      )}
      {toc.connLost && busy && (
        <div className={styles.hint} role="status">
          接続できません。再試行しています…
        </div>
      )}
      {failed && (
        <div className={styles.failed} role="alert">
          <div>
            <ErrorIcon size={15} />
            <div>
              <b>{failed.title}</b>
              <span>{failed.text}</span>
            </div>
          </div>
          <div className={styles.failedActions}>
            <button
              type="button"
              data-primary=""
              onClick={() => void toc.retry()}
            >
              再実行
            </button>
            <button type="button" onClick={toc.toManual}>
              手入力で登録する
            </button>
          </div>
        </div>
      )}
    </>
  );
}
