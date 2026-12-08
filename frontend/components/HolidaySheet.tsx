"use client";

import { useEffect, useRef, useState, type DragEvent } from "react";
import { ApiError, importHolidaysCsv } from "@/lib/api";
import {
  CAO_CSV_URL,
  MAX_SHOWN_ERRORS,
  formatHolidayDate,
  parseImportError,
  type Holiday,
  type ImportLineError,
  type ImportResult,
} from "@/lib/holidays";
import base from "./TaskDetail.module.css";
import styles from "./HolidaySheet.module.css";

export type HolidayPanel =
  | { mode: "new" }
  | { mode: "edit"; holiday: Holiday }
  | { mode: "national"; holiday: Holiday }
  | { mode: "import" };

const HEAD_LABEL: Record<HolidayPanel["mode"], string> = {
  new: "休日を追加",
  edit: "独自休日",
  national: "祝日",
  import: "祝日CSV",
};

const HOLIDAY_ICON = (
  <svg
    width="14"
    height="14"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M4.5 6.5h15v13h-15zM4.5 10.5h15M9 4v4M15 4v4" />
    <circle cx="12" cy="15.2" r="2.2" />
  </svg>
);

const ALERT_ICON = (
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
);

const formatSize = (n: number) =>
  n < 1024 ? `${n} B` : `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;

const num = (n: number) => n.toLocaleString("ja-JP");

export interface HolidaySheetProps {
  variant: "panel" | "sheet";
  panel: HolidayPanel;
  /** 表示中の年の休日(重複・同日の祝日の案内に使う) */
  holidays: readonly Holiday[];
  onClose: () => void;
  /** 追加・編集の保存。失敗時はメッセージを投げる */
  onSave: (v: { date: string; name: string }) => Promise<void>;
  onDelete: () => Promise<void>;
  onOpenImport: () => void;
  onImported: () => void;
}

/** 休日の追加・編集、祝日(読み取り専用)、祝日CSVの取り込みパネル(HolidaySheet.dc.html)。 */
export function HolidaySheet(props: HolidaySheetProps) {
  const { variant, panel, onClose } = props;
  const sheet = variant === "sheet";

  useEffect(() => {
    if (!sheet) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [sheet, onClose]);

  return (
    <div className={base.root} data-variant={variant}>
      {sheet && <div className={base.backdrop} onClick={onClose} />}
      <div
        className={`${base.sheet} ${styles.sheet}`}
        data-mode={panel.mode}
        role="dialog"
        aria-modal={sheet}
        aria-label={HEAD_LABEL[panel.mode]}
      >
        {sheet && <div className={base.grabber} />}
        <div className={base.top}>
          <div className={styles.head}>
            {HOLIDAY_ICON}
            <span>{HEAD_LABEL[panel.mode]}</span>
          </div>
          <button className={base.close} onClick={onClose} aria-label="閉じる">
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
          </button>
        </div>
        {panel.mode === "new" || panel.mode === "edit" ? (
          <HolidayForm
            key={panel.mode === "edit" ? panel.holiday.id : "new"}
            {...props}
            editing={panel.mode === "edit" ? panel.holiday : null}
          />
        ) : panel.mode === "national" ? (
          <NationalView {...props} holiday={panel.holiday} />
        ) : (
          <ImportView {...props} />
        )}
      </div>
    </div>
  );
}

function HolidayForm({
  editing,
  holidays,
  onClose,
  onSave,
  onDelete,
}: HolidaySheetProps & { editing: Holiday | null }) {
  const [date, setDate] = useState(editing?.date ?? "");
  const [name, setName] = useState(editing?.name ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const dateRef = useRef<HTMLInputElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!editing) dateRef.current?.focus();
  }, [editing]);

  const dupe = date
    ? holidays.find(
        (h) => h.kind === "custom" && h.date === date && h.id !== editing?.id,
      )
    : undefined;
  const sameNational = date
    ? holidays.find((h) => h.kind === "national" && h.date === date)
    : undefined;
  const bad = !date || !name.trim() || !!dupe || busy;
  const saveTitle = !date
    ? "日付を入力してください"
    : !name.trim()
      ? "名称を入力してください"
      : dupe
        ? "同じ日付の独自休日があります"
        : undefined;

  const save = async () => {
    if (bad) return;
    setBusy(true);
    setError(null);
    try {
      await onSave({ date, name: name.trim() });
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存できませんでした");
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      await onDelete();
    } catch (e) {
      setConfirm(false);
      setError(e instanceof Error ? e.message : "削除できませんでした");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className={`${base.body} ${styles.body}`}>
        <div className={styles.stack}>
          <div className={styles.title}>
            {editing ? "独自休日を編集" : "休日を追加"}
          </div>
          {error && (
            <div className={base.alert} role="alert">
              {error}
            </div>
          )}
          <div className={styles.field}>
            <div className={styles.labelRow}>
              <label htmlFor="hd-date">日付</label>
              <span>必須</span>
            </div>
            <input
              id="hd-date"
              ref={dateRef}
              type="date"
              className={`${styles.input} ${styles.mono}`}
              data-invalid={dupe ? "" : undefined}
              value={date}
              required
              aria-required="true"
              aria-invalid={!!dupe}
              aria-describedby={dupe ? "hd-date-err" : undefined}
              onChange={(e) => setDate(e.target.value)}
            />
            {dupe && (
              <div id="hd-date-err" className={styles.fieldError}>
                {ALERT_ICON}
                <span>
                  この日付には独自休日「{dupe.name}
                  」がすでにあります。別の日付にするか、既存の休日を編集してください。
                </span>
              </div>
            )}
            {sameNational && !dupe && (
              <div className={styles.fieldNote}>
                この日は祝日「{sameNational.name}
                」でもあります。一覧には両方が並びます。
              </div>
            )}
          </div>
          <div className={styles.field}>
            <div className={styles.labelRow}>
              <label htmlFor="hd-name">名称</label>
              <span>必須</span>
            </div>
            <input
              id="hd-name"
              ref={nameRef}
              type="text"
              className={styles.input}
              value={name}
              required
              aria-required="true"
              placeholder="例: 年末年始休業"
              autoComplete="off"
              maxLength={100}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void save();
                }
              }}
            />
          </div>
          <div className={styles.fieldNote}>
            独自休日は、タスクの「平日 /
            休日」の絞り込みで休日として扱われます。
          </div>
        </div>
      </div>
      {confirm && editing ? (
        <div className={`${base.footer} ${styles.confirm}`}>
          <div className={styles.confirmTitle}>この休日を削除しますか？</div>
          <div className={styles.confirmText}>
            「{editing.name}」（{formatHolidayDate(editing.date)}
            ）を削除します。祝日には影響しません。
          </div>
          <div className={styles.confirmActions}>
            <button
              className={base.secondary}
              onClick={() => setConfirm(false)}
            >
              キャンセル
            </button>
            <button
              className={styles.dangerSolid}
              disabled={busy}
              onClick={() => void remove()}
            >
              削除する
            </button>
          </div>
        </div>
      ) : (
        <div className={base.footer}>
          {editing ? (
            <button className={base.del} onClick={() => setConfirm(true)}>
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                aria-hidden="true"
              >
                <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" />
              </svg>
              削除
            </button>
          ) : (
            <button className={base.del} onClick={onClose}>
              キャンセル
            </button>
          )}
          <button
            className={base.primaryBtn}
            disabled={bad}
            title={saveTitle}
            onClick={() => void save()}
          >
            保存
          </button>
        </div>
      )}
    </>
  );
}

function NationalView({
  holiday,
  holidays,
  onClose,
  onOpenImport,
}: HolidaySheetProps & { holiday: Holiday }) {
  const custom = holidays.find(
    (h) => h.kind === "custom" && h.date === holiday.date,
  );
  return (
    <>
      <div className={`${base.body} ${styles.body}`}>
        <div className={styles.stackTight}>
          <div className={styles.natHead}>
            <span className={styles.natDate}>
              {formatHolidayDate(holiday.date)}
            </span>
            <div className={styles.natTitle}>
              <span className={styles.title}>{holiday.name}</span>
              <span className={styles.tagNational}>祝日</span>
            </div>
          </div>
          <div className={styles.lockNote} role="note">
            <div className={styles.lockText}>
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                aria-hidden="true"
              >
                <rect x="5" y="10.5" width="14" height="9.5" rx="2" />
                <path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5" />
              </svg>
              <span>
                祝日はCSVの取り込みで更新します。ここでは編集できません。
              </span>
            </div>
            <button className={styles.smallButton} onClick={onOpenImport}>
              祝日CSVを取り込む
            </button>
          </div>
          {custom && (
            <div className={styles.fieldNote}>
              この日には独自休日「{custom.name}」も登録されています。
            </div>
          )}
        </div>
      </div>
      <div className={base.footer}>
        <button
          className={base.secondary}
          style={{ marginLeft: "auto" }}
          onClick={onClose}
        >
          閉じる
        </button>
      </div>
    </>
  );
}

type Phase = "idle" | "ready" | "importing" | "done" | "invalid";

function ImportView({ onClose, onImported }: HolidaySheetProps) {
  const [file, setFile] = useState<File | null>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [drag, setDrag] = useState(false);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [message, setMessage] = useState("");
  const [errors, setErrors] = useState<ImportLineError[]>([]);
  const [truncated, setTruncated] = useState(false);

  const pick = (f: File | undefined) => {
    if (!f) return;
    setFile(f);
    setResult(null);
    setErrors([]);
    if (!/\.csv$/i.test(f.name) && f.type !== "text/csv") {
      setPhase("invalid");
      setMessage("");
      setErrors([{ line: 0, message: "CSVファイル（.csv）を選んでください" }]);
      return;
    }
    setPhase("ready");
  };

  const clear = () => {
    setFile(null);
    setPhase("idle");
    setErrors([]);
    setResult(null);
  };

  const run = async () => {
    if (!file || phase !== "ready") return;
    setPhase("importing");
    try {
      setResult(await importHolidaysCsv<ImportResult>(file));
      setPhase("done");
      onImported();
    } catch (e) {
      const parsed =
        e instanceof ApiError
          ? parseImportError(e.body)
          : {
              message: "通信できませんでした。もう一度お試しください",
              errors: [],
              truncated: false,
            };
      setMessage(parsed.message);
      setErrors(parsed.errors);
      setTruncated(parsed.truncated);
      setPhase("invalid");
    }
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDrag(false);
    pick(e.dataTransfer.files?.[0]);
  };

  const finished = phase === "done" || phase === "invalid";
  const shown = errors.slice(0, MAX_SHOWN_ERRORS);
  const more = errors.length - shown.length;

  return (
    <>
      <div className={`${base.body} ${styles.body}`}>
        <div className={styles.stackImport}>
          <div className={styles.title}>祝日CSVを取り込む</div>
          <div className={styles.importLead}>
            <div className={styles.importText}>
              内閣府の「国民の祝日」CSV（syukujitsu.csv）を選んでください。Shift_JIS
              / UTF-8 に対応します。
            </div>
            <a
              className={styles.source}
              href={CAO_CSV_URL}
              target="_blank"
              rel="noopener noreferrer"
            >
              {CAO_CSV_URL}
            </a>
          </div>

          {!file && (
            <label
              className={styles.drop}
              data-drag={drag ? "" : undefined}
              onDragOver={(e) => {
                e.preventDefault();
                setDrag(true);
              }}
              onDragLeave={() => setDrag(false)}
              onDrop={onDrop}
            >
              <input
                type="file"
                accept=".csv,text/csv"
                className={styles.srOnly}
                aria-describedby="hd-drop-hint"
                onChange={(e) => {
                  pick(e.target.files?.[0]);
                  e.target.value = "";
                }}
              />
              <svg
                width="22"
                height="22"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M12 15V4M7.5 8.5L12 4l4.5 4.5M5 14v4.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V14" />
              </svg>
              <span className={styles.dropLabel}>
                {drag
                  ? "ここで離すと選択します"
                  : "syukujitsu.csv をここにドロップ"}
              </span>
              <span id="hd-drop-hint" className={styles.dropHint}>
                またはクリックしてファイルを選択（.csv）
              </span>
            </label>
          )}

          {file && (
            <div className={styles.file}>
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M14 3.5H7A1.5 1.5 0 0 0 5.5 5v14A1.5 1.5 0 0 0 7 20.5h10a1.5 1.5 0 0 0 1.5-1.5V8z" />
                <path d="M14 3.5V8h4.5" />
              </svg>
              <span className={styles.fileName}>{file.name}</span>
              <span className={styles.fileSize}>{formatSize(file.size)}</span>
              {phase === "ready" && (
                <button className={styles.linkButton} onClick={clear}>
                  選び直す
                </button>
              )}
            </div>
          )}

          {phase === "done" && result && (
            <div className={styles.result} role="status">
              <div className={styles.resultTitle}>
                <svg
                  width="15"
                  height="15"
                  viewBox="0 0 24 24"
                  fill="none"
                  strokeWidth="2.4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M5 12.5l4.5 4.5L19 7.5" />
                </svg>
                取り込みました
              </div>
              <div className={styles.resultCounts}>
                追加 <span className={styles.mono}>{num(result.added)}</span>件
                <span className={styles.dot} aria-hidden="true">
                  ·
                </span>
                更新 <span className={styles.mono}>{num(result.updated)}</span>
                件
                <span className={styles.dot} aria-hidden="true">
                  ·
                </span>
                変更なし{" "}
                <span className={styles.mono}>{num(result.unchanged)}</span>件
              </div>
              <ul className={styles.resultNotes}>
                <li>CSVに含まれない既存の祝日は削除していません。</li>
                <li>独自休日はそのまま残っています。</li>
              </ul>
            </div>
          )}

          {phase === "invalid" && (
            <div className={styles.invalid} role="alert">
              <div className={styles.invalidTitle}>
                {ALERT_ICON}
                取り込めませんでした
              </div>
              <div className={styles.invalidText}>
                1件も取り込んでいません。
                {message && errors.length === 0
                  ? message
                  : "CSVを確認して、もう一度選んでください。"}
              </div>
              {shown.length > 0 && (
                <ul className={styles.errors}>
                  {shown.map((e) => (
                    <li key={`${e.line}-${e.message}`}>
                      {e.line > 0 && (
                        <span className={styles.errLine}>{e.line}行目</span>
                      )}
                      <span>{e.message}</span>
                    </li>
                  ))}
                </ul>
              )}
              {more > 0 && (
                <div className={styles.errMore}>
                  ほか <span className={styles.mono}>{more}</span>件
                  {truncated ? "以上" : ""}のエラーがあります
                </div>
              )}
            </div>
          )}
        </div>
      </div>
      <div className={base.footer}>
        {finished ? (
          <>
            <button className={base.del} onClick={clear}>
              {phase === "invalid"
                ? "別のファイルを選ぶ"
                : "別のファイルを取り込む"}
            </button>
            <button className={base.secondary} onClick={onClose}>
              閉じる
            </button>
          </>
        ) : (
          <>
            <button className={base.del} onClick={onClose}>
              キャンセル
            </button>
            <button
              className={base.primaryBtn}
              disabled={phase !== "ready"}
              onClick={() => void run()}
            >
              {phase === "importing" ? "取り込み中…" : "取り込む"}
            </button>
          </>
        )}
      </div>
    </>
  );
}
