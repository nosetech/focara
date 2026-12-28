"use client";

import { useState } from "react";
import { ApiError, apiFetch } from "@/lib/api";
import { formatEstimate } from "@/lib/inbox";
import {
  addChapter,
  deriveDraft,
  mergeWithNext,
  registerBody,
  removeChapter,
  sortChapters,
  splitChapter,
  splitRange,
  updateChapter,
  type BookDetail,
  type BookDraft,
  type ChapterRow,
} from "@/lib/reading";
import { BOOK_ICON } from "./BookIcon";
import { BookPhoto, BookSearch, TocStatus } from "./BookPhoto";
import { NumberInput } from "./NumberInput";
import { WarnIcon } from "./WarnIcon";
import type { BookMethod, TocImport } from "./useTocImport";
import styles from "./TaskDetail.module.css";
import own from "./BookSheet.module.css";

const icon = (d: string, size = 14, width = 1.8) => (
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

const METHODS: { key: BookMethod; label: string; path: string }[] = [
  {
    key: "manual",
    label: "手入力",
    path: "M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4zM13.5 6.5l4 4",
  },
  {
    key: "photo",
    label: "目次の写真",
    path: "M4 8.5A1.5 1.5 0 0 1 5.5 7H8l1.5-2h5L16 7h2.5A1.5 1.5 0 0 1 20 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5zM12 10a3 3 0 1 0 0 6 3 3 0 0 0 0-6z",
  },
  {
    key: "search",
    label: "ネット検索",
    path: "M11 4.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM16 16l4 4",
  },
];

/** 本の登録・確認シート(手入力・目次の写真・ネット検索)。登録するまでタスクは作らない。 */
export function BookSheet({
  variant,
  draft,
  toc,
  projects,
  saving,
  onSaving,
  onDraft,
  onClose,
  onRegistered,
}: {
  variant: "sheet" | "panel";
  draft: BookDraft;
  /** 目次の写真の読み取りとネット検索。閉じても続くように、呼び出し側が持つ */
  toc: TocImport;
  projects: { id: number; name: string }[];
  /** 登録中。シートを閉じて開き直しても二重に登録しないよう、呼び出し側が持つ */
  saving: boolean;
  onSaving: (saving: boolean) => void;
  onDraft: (next: BookDraft) => void;
  onClose: () => void;
  onRegistered: (book: BookDetail) => void;
}) {
  const [error, setError] = useState<string | null>(null);
  /** 「章を追加」した章。タイトル欄にフォーカスする */
  const [added, setAdded] = useState<number | null>(null);
  const [menuFor, setMenuFor] = useState<number | null>(null);
  const [split, setSplit] = useState<{ key: number; page: string } | null>(
    null,
  );
  const result = deriveDraft(draft);
  const { rows } = result;
  const blocked = saving || toc.busy || result.reason !== "";
  const { method, busy } = toc;
  const read =
    method !== "manual" && toc.phase === "succeeded" ? toc.job?.result : null;
  // 写真・検索は、案が出るまで入力欄を出さない
  const showForm = method === "manual" || !!read;
  const step =
    toc.phase === "pending"
      ? "順番待ち"
      : busy
        ? method === "search"
          ? "検索中"
          : "読み取り中"
        : read
          ? "確認・編集"
          : METHODS.find((m) => m.key === method)?.label;

  /** 手入力に切り替える。検索していた書名は引き継ぐ */
  const carryTitle = () => {
    const title = toc.query.title.trim();
    if (!draft.title && title) onDraft({ ...draft, title });
  };

  const register = async () => {
    if (blocked) return;
    onSaving(true);
    setError(null);
    try {
      onRegistered(
        await apiFetch<BookDetail>("/books", {
          method: "POST",
          body: registerBody(draft),
        }),
      );
    } catch (e) {
      setError(
        e instanceof ApiError && e.status === 422
          ? "登録できませんでした。入力内容を確かめてください。"
          : "登録できませんでした。入力内容は残っています。",
      );
    } finally {
      onSaving(false);
    }
  };

  const field = (
    key: "title" | "author" | "total" | "mpp",
    label: string,
    opts: {
      numeric?: boolean;
      unit?: string;
      placeholder: string;
      bad?: boolean;
      required?: boolean;
    },
  ) => (
    <div className={own.field}>
      <label htmlFor={`book-${key}`} className={own.label}>
        {label}
        {opts.required && <span className={own.required}>必須</span>}
      </label>
      {opts.numeric ? (
        <NumberInput
          id={`book-${key}`}
          className={`${own.input} ${own.num}`}
          value={draft[key]}
          placeholder={opts.placeholder}
          aria-invalid={opts.bad || undefined}
          onValue={(v) => onDraft({ ...draft, [key]: v })}
        />
      ) : (
        <input
          id={`book-${key}`}
          className={own.input}
          value={draft[key]}
          autoComplete="off"
          placeholder={opts.placeholder}
          onChange={(e) => onDraft({ ...draft, [key]: e.target.value })}
        />
      )}
      {opts.unit && <span className={own.unit}>{opts.unit}</span>}
    </div>
  );

  const chapter = (row: ChapterRow, i: number) => {
    const c = row.draft;
    const name = c.title || `${i + 1}番目の章`;
    const range = splitRange(row);
    const splitting = split?.key === c.key;
    const page = splitting ? Number(split.page) : 0;
    const splitOk =
      splitting && range !== null && page >= range.min && page <= range.max;
    const doSplit = () => {
      if (!splitOk) return;
      onDraft(splitChapter(draft, c.key, page));
      setSplit(null);
    };
    const act = (fn: () => void) => () => {
      setMenuFor(null);
      fn();
    };
    return (
      <div key={c.key} className={own.row}>
        <div className={own.rowMain}>
          <input
            className={`${own.cell} ${own.chTitle}`}
            value={c.title}
            aria-label={`${i + 1}番目の章のタイトル`}
            autoFocus={added === c.key}
            aria-invalid={row.errorField === "title" || undefined}
            placeholder="章タイトル"
            autoComplete="off"
            onChange={(e) =>
              onDraft(
                updateChapter(draft, c.key, {
                  title: e.target.value,
                  touched: true,
                }),
              )
            }
          />
          <div className={own.pages}>
            <span className={own.p}>p.</span>
            <NumberInput
              className={`${own.cell} ${own.page}`}
              value={c.start}
              placeholder="—"
              aria-label={`${name}の開始ページ`}
              aria-invalid={row.errorField === "start" || undefined}
              onValue={(v) =>
                onDraft(updateChapter(draft, c.key, { start: v }))
              }
              onBlur={() => onDraft(sortChapters(draft))}
            />
            <span className={own.dash} aria-hidden="true">
              –
            </span>
            <NumberInput
              className={`${own.cell} ${own.page}`}
              value={c.endAuto ? (row.end ?? "") : c.end}
              data-auto={row.auto ? "" : undefined}
              placeholder="—"
              aria-label={`${name}の終了ページ`}
              aria-invalid={row.errorField === "end" || undefined}
              title={
                row.auto
                  ? i === rows.length - 1
                    ? "自動: 総ページ数"
                    : "自動: 直後の章の開始ページ − 1"
                  : c.endAuto && row.start !== null && i < rows.length - 1
                    ? "直後の章の開始ページが分かると自動で入ります"
                    : undefined
              }
              onValue={(v) =>
                onDraft(
                  updateChapter(draft, c.key, { end: v, endAuto: v === "" }),
                )
              }
            />
            <span
              className={own.est}
              data-empty={row.estimate === null ? "" : undefined}
              title={
                row.estimate === null
                  ? "ページが分かると自動で計算されます"
                  : `${row.pages}ページ × ${result.minutesPerPage}分（自動計算）`
              }
            >
              {row.estimate === null ? "—" : formatEstimate(row.estimate)}
            </span>
          </div>
          <div className={own.menuWrap}>
            <button
              type="button"
              className={own.menuButton}
              aria-label={`「${name}」の操作`}
              aria-haspopup="menu"
              aria-expanded={menuFor === c.key}
              onClick={() => setMenuFor(menuFor === c.key ? null : c.key)}
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="currentColor"
                aria-hidden="true"
              >
                <circle cx="6" cy="12" r="1.6" />
                <circle cx="12" cy="12" r="1.6" />
                <circle cx="18" cy="12" r="1.6" />
              </svg>
            </button>
            {menuFor === c.key && (
              <div role="menu" aria-label="章の操作" className={own.menu}>
                <button
                  type="button"
                  role="menuitem"
                  disabled={i === rows.length - 1}
                  onClick={act(() => onDraft(mergeWithNext(draft, c.key)))}
                >
                  {icon("M7 5v4a3 3 0 0 0 3 3h4a3 3 0 0 1 3 3v4M7 19v-4")}
                  次の章と結合
                </button>
                <button
                  type="button"
                  role="menuitem"
                  disabled={!range}
                  onClick={act(() => {
                    if (range && row.start !== null)
                      setSplit({
                        key: c.key,
                        page: String(
                          Math.max(
                            range.min,
                            Math.round((range.min - 1 + range.max) / 2),
                          ),
                        ),
                      });
                  })}
                >
                  {icon("M4 12h16M8 8l-4 4 4 4M16 8l4 4-4 4")}
                  分割…
                </button>
                <button
                  type="button"
                  role="menuitem"
                  data-danger=""
                  onClick={act(() => onDraft(removeChapter(draft, c.key)))}
                >
                  {icon("M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13", 14, 1.6)}
                  削除
                </button>
              </div>
            )}
          </div>
        </div>
        {splitting && (
          <div className={own.split}>
            <label htmlFor={`split-${c.key}`}>分割するページ p.</label>
            <NumberInput
              id={`split-${c.key}`}
              className={`${own.cell} ${own.page}`}
              value={split.page}
              autoFocus
              onValue={(v) => setSplit({ key: c.key, page: v })}
              onKeyDown={(e) => {
                if (e.key === "Enter") doSplit();
                if (e.key === "Escape") setSplit(null);
              }}
            />
            <span>から後ろを新しい章にする</span>
            <div className={own.splitActions}>
              <button type="button" onClick={() => setSplit(null)}>
                キャンセル
              </button>
              <button
                type="button"
                data-primary=""
                disabled={!splitOk}
                onClick={doSplit}
              >
                分割
              </button>
            </div>
            {range && (
              <div className={own.splitMsg} data-bad={!splitOk || undefined}>
                {splitOk
                  ? `p.${row.start}–${page - 1} と p.${page}–${row.end} に分けます`
                  : `p.${range.min}〜${range.max} のページを指定してください`}
              </div>
            )}
          </div>
        )}
        {row.error && (
          <div className={own.error} role="alert">
            <WarnIcon />
            {row.error}
          </div>
        )}
        {!row.error && row.estimate === null && (
          <div className={own.warn}>
            <WarnIcon />
            ページを入力すると見積が出ます
          </div>
        )}
      </div>
    );
  };

  return (
    <div className={`${styles.root} ${own.root}`} data-variant={variant}>
      {variant === "sheet" && <div className={styles.backdrop} />}
      <div
        className={`${styles.sheet} ${own.sheet}`}
        role="dialog"
        aria-modal={variant === "sheet"}
        aria-label="本を登録"
      >
        {variant === "sheet" && <div className={styles.grabber} />}
        <div className={styles.top}>
          <div className={own.head}>
            {icon(BOOK_ICON)}
            <span>本を登録</span>
            <span className={own.sep} />
            <span className={own.step}>{step}</span>
          </div>
          <button
            type="button"
            className={styles.close}
            onClick={onClose}
            aria-label="閉じる"
          >
            {icon("M6 6l12 12M18 6L6 18", 18)}
          </button>
        </div>

        <div className={styles.body}>
          <div className={own.methodLabel}>作り方</div>
          <div className={own.methods} role="group" aria-label="作り方">
            {METHODS.map((m) => (
              <button
                key={m.key}
                type="button"
                aria-pressed={method === m.key}
                disabled={busy && method !== m.key}
                onClick={() => {
                  if (m.key === "manual") carryTitle();
                  setMenuFor(null);
                  setSplit(null);
                  toc.setMethod(m.key);
                }}
              >
                {icon(m.path)}
                {m.label}
              </button>
            ))}
          </div>
          {method === "manual" && (
            <p className={own.intro}>
              下の項目と章を入力してください。章は目次を見ながら、開始ページだけ入れれば終了ページは自動で入ります。
            </p>
          )}
          {method === "photo" && <BookPhoto toc={toc} />}
          {method === "search" && <BookSearch toc={toc} />}
          {method !== "manual" && (
            <TocStatus
              toc={toc}
              onManual={() => {
                carryTitle();
                toc.toManual();
              }}
            />
          )}
          {showForm && (
            <>
              {read && (
                <div className={own.aiNote} role="note">
                  {icon(
                    "M11 3.5l1.7 4.6 4.6 1.7-4.6 1.7L11 16.1l-1.7-4.6L4.7 9.8l4.6-1.7z",
                    13,
                    1.6,
                  )}
                  <div>
                    <p>
                      {method === "search"
                        ? "ネットで調べた結果です。参照元と照らして、書名・ページ数・章を確かめてから登録してください。"
                        : "写真から読み取った結果です。読み違いがないか確かめて、必要なら直してから登録してください。"}
                    </p>
                    {[...new Set(read.warnings)].map((w) => (
                      <p key={w}>{w}</p>
                    ))}
                  </div>
                </div>
              )}
              <div className={own.fields}>
                {field("title", "書名", {
                  placeholder: "書名を入力",
                  required: true,
                  bad: !!read && !draft.title.trim(),
                })}
                {field("author", "著者", { placeholder: "任意" })}
                {field("total", "総ページ数", {
                  numeric: true,
                  unit: "ページ",
                  placeholder: "任意",
                  bad: result.totalError !== "",
                })}
                {field("mpp", "1ページあたり", {
                  numeric: true,
                  unit: "分",
                  placeholder: "2",
                  bad: result.mppError !== "",
                })}
                <div className={own.field}>
                  <label htmlFor="book-project" className={own.label}>
                    プロジェクト
                  </label>
                  <select
                    id="book-project"
                    className={own.input}
                    value={draft.projectId ?? ""}
                    onChange={(e) =>
                      onDraft({
                        ...draft,
                        projectId: Number(e.target.value) || null,
                      })
                    }
                  >
                    <option value="">なし</option>
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {method === "search" && !!read?.sources.length && (
                <div className={own.sources}>
                  <div id="book-sources">参照元</div>
                  <ul aria-labelledby="book-sources">
                    {read.sources.map((url) => (
                      <li key={url}>
                        {icon(
                          "M10 14l4-4M8.5 11.5l-2 2a3 3 0 0 0 4 4l2-2M15.5 12.5l2-2a3 3 0 0 0-4-4l-2 2",
                          12,
                        )}
                        <a href={url} target="_blank" rel="noopener noreferrer">
                          {url}
                        </a>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <section className={own.chapters} aria-labelledby="book-chapters">
                <div className={own.chHead}>
                  <div>
                    <span id="book-chapters" className={own.chLabel}>
                      章
                    </span>
                    <span className={own.chCount}>
                      <b>{rows.length}</b>章 · ページ順
                    </span>
                  </div>
                  <button
                    type="button"
                    className={own.add}
                    onClick={() => {
                      setAdded(draft.nextKey);
                      onDraft(addChapter(draft));
                    }}
                  >
                    {icon("M12 5v14M5 12h14", 13, 2)}
                    章を追加
                  </button>
                </div>
                <div className={own.columns} aria-hidden="true">
                  <span>章タイトル</span>
                  <span>開始</span>
                  <span />
                  <span>終了</span>
                  <span>見積</span>
                  <span />
                </div>
                {rows.map(chapter)}
                {rows.length === 0 && (
                  <div className={own.none}>
                    章がまだありません。「章を追加」から目次の順に入れてください。
                  </div>
                )}
              </section>
            </>
          )}
        </div>

        {menuFor !== null && (
          <div
            className={own.menuBack}
            onClick={() => setMenuFor(null)}
            aria-hidden="true"
          />
        )}

        {showForm && (
          <div className={own.foot}>
            <div className={own.totals}>
              <span>
                <b>{rows.length}</b>章
              </span>
              <span>
                <b>{result.pageSum}</b>ページ
              </span>
              <span>
                見積{" "}
                <b>
                  {result.estimateSum
                    ? formatEstimate(result.estimateSum)
                    : "—"}
                </b>
              </span>
              {result.unknown > 0 && (
                <span className={own.unknown}>
                  ページ不明 {result.unknown}章は見積なし
                </span>
              )}
            </div>
            {error && (
              <div className={own.saveError} role="alert">
                <span>{error}</span>
                <button type="button" onClick={() => void register()}>
                  再試行
                </button>
              </div>
            )}
            <div className={own.footRow}>
              <span className={own.note}>
                登録するまでタスクは作られません。登録すると、章ごとに「次にやる」のタスクができます。
              </span>
              <button
                type="button"
                className={own.submit}
                disabled={blocked}
                aria-busy={saving}
                onClick={() => void register()}
              >
                {saving && <span className={own.spinner} aria-hidden="true" />}
                {saving ? "登録中…" : `${rows.length}章を登録`}
              </button>
            </div>
            {result.reason && <div className={own.reason}>{result.reason}</div>}
          </div>
        )}
      </div>
    </div>
  );
}
