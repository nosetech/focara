"use client";

import { useEffect, useState } from "react";
import { elapsedText, failText, MAX_IMAGES, sizeText } from "@/lib/tocImport";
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

export function Elapsed({ startedAt }: { startedAt: string | null }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return <span className={styles.elapsed}>{elapsedText(startedAt, now)}</span>;
}

/** 本の登録シートの「本の写真」。写真の選択を表示する。 */
export function BookPhoto({ toc }: { toc: TocImport }) {
  const { images, busy } = toc;
  const bad = images.filter((i) => i.error);
  const full = images.length >= MAX_IMAGES;

  return (
    <>
      <div className={styles.photo}>
        <p className={styles.lead}>
          表紙・裏表紙・目次を撮った写真を、まとめて選んでください。書名・著者と章の一覧を読み取ります。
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
          <label
            className={styles.add}
            data-disabled={busy || undefined}
            data-full={full || undefined}
          >
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp"
              multiple
              disabled={busy || full}
              aria-label="本の写真を追加"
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
              {full
                ? `${MAX_IMAGES}枚まで`
                : images.length
                  ? "写真を追加"
                  : "写真を選ぶ"}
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
        {toc.capMessage && (
          <div className={styles.errors} role="alert">
            <div>
              <ErrorIcon />
              <span>{toc.capMessage}</span>
            </div>
          </div>
        )}
        <div className={styles.limit}>
          JPEG・PNG・WebP、1枚 10MB まで · {MAX_IMAGES}枚まで
        </div>
        <div className={styles.action}>
          <button
            type="button"
            className={styles.run}
            disabled={busy || toc.photo.blocked}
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
          {!busy && <span>{toc.photo.reason}</span>}
        </div>
        <SendError toc={toc} />
      </div>
    </>
  );
}

function SendError({ toc }: { toc: TocImport }) {
  if (!toc.sendError) return null;
  return (
    <div className={styles.errors} role="alert">
      <div>
        <ErrorIcon />
        <span>{toc.sendError}</span>
      </div>
    </div>
  );
}

const QUERY_FIELDS = [
  {
    key: "title",
    label: "書名",
    required: true,
    placeholder: "例: はじめての統計的思考",
    maxLength: 200,
  },
  {
    key: "author",
    label: "著者",
    required: false,
    placeholder: "",
    maxLength: 200,
  },
  {
    key: "isbn",
    label: "ISBN",
    required: false,
    placeholder: "978から始まる13桁",
    maxLength: 32,
  },
] as const;

/** 本の登録シートの「ネット検索」。検索条件の入力を表示する。 */
export function BookSearch({ toc }: { toc: TocImport }) {
  const { query, busy, search } = toc;
  const blocked = busy || search.blocked;

  return (
    <div className={styles.photo}>
      <p className={styles.lead}>
        書名から目次とページ数をネットで調べます。著者やISBNがあると見つかりやすくなります。
      </p>
      {QUERY_FIELDS.map((f) => (
        <div key={f.key} className={styles.query}>
          <label htmlFor={`toc-q-${f.key}`}>
            {f.label}
            <span data-required={f.required || undefined}>
              {f.required ? "必須" : "任意"}
            </span>
          </label>
          <input
            id={`toc-q-${f.key}`}
            value={query[f.key]}
            placeholder={f.placeholder}
            maxLength={f.maxLength}
            inputMode={f.key === "isbn" ? "numeric" : "text"}
            data-mono={f.key === "isbn" || undefined}
            autoComplete="off"
            disabled={busy}
            onChange={(e) =>
              toc.setQuery({ ...query, [f.key]: e.target.value })
            }
            onKeyDown={(e) => {
              if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
              e.preventDefault();
              void toc.startSearch();
            }}
          />
        </div>
      ))}
      <div className={styles.action}>
        <button
          type="button"
          className={styles.run}
          disabled={blocked}
          onClick={() => void toc.startSearch()}
        >
          <svg
            width="15"
            height="15"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <circle cx="11" cy="11" r="6.5" />
            <path d="M16 16l4 4" />
          </svg>
          調べる
        </button>
        {!busy && search.reason && <span>{search.reason}</span>}
      </div>
      <SendError toc={toc} />
    </div>
  );
}

/** 写真の読み取り・ネット検索の、順番待ち・実行中・失敗の表示。 */
export function TocStatus({
  toc,
  onManual,
}: {
  toc: TocImport;
  onManual: () => void;
}) {
  const { phase, busy } = toc;
  const search = toc.method === "search";
  const failed =
    phase === "failed" ? failText(toc.job?.error ?? null, search) : null;

  return (
    <>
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
                ? search
                  ? "調べる準備をしています"
                  : "写真を送っています"
                : phase === "loading"
                  ? "状態を確認しています"
                  : search
                    ? "ネットで調べています"
                    : "写真を読み取っています"}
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
      {toc.connLost && busy && phase && (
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
            <button type="button" onClick={onManual}>
              手入力で登録する
            </button>
          </div>
        </div>
      )}
    </>
  );
}
