"use client";

import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type Ref,
} from "react";
import { apiFetch } from "@/lib/api";
import {
  keyboardInset,
  memoStatusLabel,
  readRangeText,
  type MemoStatus,
} from "@/lib/runMemo";
import { BOOK_ICON } from "./BookIcon";
import styles from "./RunReadingMemo.module.css";

/** 親(RunScreen)が完了・後回し・詳細を開く前に呼ぶ。未保存の入力を保存し、保存できたかを返す。 */
export interface RunReadingMemoHandle {
  flush: () => Promise<boolean>;
}

/** 読書の章の子タスク向けの、読むページ範囲と「学び・メモ・感想」の入力欄。 */
export function RunReadingMemo({
  taskId,
  memo,
  pageStart,
  pageEnd,
  handleRef,
  onSaved,
  onBlockedChange,
  onKeyboardInset,
}: {
  taskId: number;
  memo: string | null;
  pageStart: number | null;
  pageEnd: number | null;
  handleRef: Ref<RunReadingMemoHandle>;
  onSaved: (taskId: number, memo: string | null) => void;
  /** 保存に失敗している間は true(完了を止める) */
  onBlockedChange: (blocked: boolean) => void;
  /** 入力中にキーボードが覆っている高さ(完了ボタンをその上へ出す) */
  onKeyboardInset: (px: number) => void;
}) {
  const [value, setValue] = useState(memo ?? "");
  const [status, setStatus] = useState<MemoStatus>("idle");
  const [focused, setFocused] = useState(false);
  const valueRef = useRef(value);
  const savedRef = useRef(value);
  const chain = useRef<Promise<boolean>>(Promise.resolve(true));
  const inputRef = useRef<HTMLTextAreaElement>(null);

  /** 保存は直列にする(後の保存が先の保存より先に終わらないように)。 */
  const save = useCallback((): Promise<boolean> => {
    const run = async (): Promise<boolean> => {
      const text = valueRef.current;
      if (text === savedRef.current) {
        setStatus((s) => (s === "editing" || s === "error" ? "idle" : s));
        return true;
      }
      const body = text === "" ? null : text;
      setStatus("saving");
      try {
        await apiFetch(`/tasks/${taskId}/memo`, {
          method: "PUT",
          body: { memo: body },
        });
      } catch {
        setStatus("error");
        return false;
      }
      savedRef.current = text;
      onSaved(taskId, body);
      setStatus(valueRef.current === text ? "saved" : "editing");
      return true;
    };
    chain.current = chain.current.then(run, run);
    return chain.current;
  }, [taskId, onSaved]);

  useImperativeHandle(
    handleRef,
    () => ({
      flush: async () => {
        let ok = await save();
        // 保存中に入力が進んだ分も保存してから返す
        while (ok && valueRef.current !== savedRef.current) ok = await save();
        return ok;
      },
    }),
    [save],
  );

  // 別の場所(タスク詳細)で変わった内容を取り込む。未保存の入力は上書きしない
  useEffect(() => {
    if (valueRef.current !== savedRef.current) return;
    const next = memo ?? "";
    valueRef.current = next;
    savedRef.current = next;
    setValue(next);
  }, [memo]);

  useEffect(() => {
    onBlockedChange(status === "error");
  }, [status, onBlockedChange]);
  useEffect(() => () => onBlockedChange(false), [onBlockedChange]);

  // 入力欄を離れないまま画面を移る・アプリを切り替える場合も保存する
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden") void save();
    };
    document.addEventListener("visibilitychange", onHide);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      void save();
    };
  }, [save]);

  useEffect(() => {
    const vv = window.visualViewport;
    if (!focused || !vv) return;
    const update = () =>
      onKeyboardInset(
        keyboardInset(window.innerHeight, vv.height, vv.offsetTop),
      );
    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
      onKeyboardInset(0);
    };
  }, [focused, onKeyboardInset]);

  // 入力に合わせて高さを伸ばす
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight + 2}px`;
  }, [value]);

  const id = `run-memo-${taskId}`;
  const failed = status === "error";
  const saved = status === "saved" || (status === "idle" && !!value.trim());

  return (
    <>
      <div className={styles.range}>
        <svg
          width="15"
          height="15"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d={BOOK_ICON} />
        </svg>
        読む範囲
        <span>{readRangeText(pageStart, pageEnd)}</span>
      </div>
      {/* スワイプ・タップ判定の外。入力と文字の選択を妨げない */}
      <div className={styles.memo} onPointerDown={(e) => e.stopPropagation()}>
        <div className={styles.head}>
          <label htmlFor={id}>学び・メモ・感想</label>
          <span
            className={styles.status}
            data-error={failed ? "" : undefined}
            aria-live="polite"
          >
            {saved && (
              <svg
                className={styles.check}
                width="12"
                height="12"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.6"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M5 12.5l4.5 4.5L19 7.5" />
              </svg>
            )}
            {status === "saving" && (
              <svg
                className={styles.spin}
                width="12"
                height="12"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.6"
                strokeLinecap="round"
                aria-hidden="true"
              >
                <path d="M12 3.5a8.5 8.5 0 1 1-8.5 8.5" />
              </svg>
            )}
            {memoStatusLabel(status, value)}
          </span>
        </div>
        <textarea
          ref={inputRef}
          id={id}
          className={styles.input}
          rows={3}
          value={value}
          placeholder="この章で学んだこと・気づいたこと・感想を書いておきましょう"
          aria-invalid={failed || undefined}
          aria-describedby={`${id}-note`}
          onChange={(e) => {
            valueRef.current = e.target.value;
            setValue(e.target.value);
            setStatus("editing");
          }}
          onFocus={(e) => {
            setFocused(true);
            // ソフトウェアキーボードで隠れないように、入力欄を見える位置へ
            if (window.matchMedia("(max-width: 899px)").matches) {
              const el = e.currentTarget;
              setTimeout(() => el.scrollIntoView?.({ block: "center" }), 300);
            }
          }}
          onBlur={() => {
            setFocused(false);
            void save();
          }}
        />
        {failed && (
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
            <span>
              メモを保存できませんでした。保存できるまで完了はできません。
            </span>
            <button type="button" onClick={() => void save()}>
              再試行
            </button>
          </div>
        )}
        <div id={`${id}-note`} className={styles.note}>
          Markdownで書けます · 入力欄を離れると保存されます
        </div>
      </div>
    </>
  );
}
