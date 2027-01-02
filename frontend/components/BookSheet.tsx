"use client";

import { useState } from "react";
import { ApiError, apiFetch } from "@/lib/api";
import { formatEstimate } from "@/lib/inbox";
import {
  addChapter,
  addSection,
  deriveDraft,
  draftUnit,
  hasSections,
  mergeWithNext,
  registerBody,
  removeChapter,
  sortChapters,
  sortSections,
  splitChapter,
  splitRange,
  switchUnit,
  updateChapter,
  type BookDetail,
  type BookDraft,
  type ChapterDraft,
  type ChapterRow,
  type Unit,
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

const UNIT_NAMES: Record<Unit, string> = {
  chapter: "章ごと",
  section: "セクションごと",
};

const ADD_SECTION_ICON = "M8 6h12M8 12h12M8 18h12M4 6v12";
const DELETE_ICON = "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13";

const METHODS: { key: BookMethod; label: string; path: string }[] = [
  {
    key: "manual",
    label: "手入力",
    path: "M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4zM13.5 6.5l4 4",
  },
  {
    key: "photo",
    label: "本の写真",
    path: "M4 8.5A1.5 1.5 0 0 1 5.5 7H8l1.5-2h5L16 7h2.5A1.5 1.5 0 0 1 20 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5zM12 10a3 3 0 1 0 0 6 3 3 0 0 0 0-6z",
  },
  {
    key: "search",
    label: "ネット検索",
    path: "M11 4.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM16 16l4 4",
  },
];

/** 本の登録・確認シート(手入力・本の写真・ネット検索)。登録するまでタスクは作らない。 */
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
  /** 本の写真の読み取りとネット検索。閉じても続くように、呼び出し側が持つ */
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
  /** 編集を取り消すことを確認してから切り替える単位 */
  const [confirmUnit, setConfirmUnit] = useState<Unit | null>(null);
  const result = deriveDraft(draft);
  const { rows } = result;
  const unit = draftUnit(draft);
  const bySection = unit === "section";
  const sectionCount = rows.filter((r) => r.kind === "section").length;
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

  const closeRowUi = () => {
    setAdded(null);
    setMenuFor(null);
    setSplit(null);
  };

  const changeUnit = (next: Unit) => {
    closeRowUi();
    if (next === unit) return;
    if (draft.dirty) setConfirmUnit(next);
    else onDraft(switchUnit(draft, next));
  };

  const addTo = (chapter: number) => {
    setAdded(draft.nextKey);
    onDraft(addSection(draft, chapter));
  };

  /** 行の「…」とメニュー。items は menuitem のボタン */
  const menu = (
    key: number,
    name: string,
    label: string,
    items: {
      text: string;
      path: string;
      run: () => void;
      disabled?: boolean;
      danger?: boolean;
    }[],
  ) => (
    <div className={own.menuWrap}>
      <button
        type="button"
        className={own.menuButton}
        aria-label={`「${name}」の操作`}
        aria-haspopup="menu"
        aria-expanded={menuFor === key}
        onClick={() => setMenuFor(menuFor === key ? null : key)}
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
      {menuFor === key && (
        <div role="menu" aria-label={label} className={own.menu}>
          {items.map((item) => (
            <button
              key={item.text}
              type="button"
              role="menuitem"
              disabled={item.disabled}
              data-danger={item.danger ? "" : undefined}
              onClick={() => {
                setMenuFor(null);
                item.run();
              }}
            >
              {icon(item.path, 14, item.path === DELETE_ICON ? 1.6 : 1.8)}
              {item.text}
            </button>
          ))}
        </div>
      )}
    </div>
  );

  const titleInput = (
    c: ChapterDraft,
    opts: { label: string; placeholder: string; bad: boolean; bold?: boolean },
  ) => (
    <input
      className={`${own.cell} ${own.chTitle}`}
      data-bold={opts.bold ? "" : undefined}
      value={c.title}
      aria-label={opts.label}
      autoFocus={added === c.key}
      aria-invalid={opts.bad || undefined}
      placeholder={opts.placeholder}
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
  );

  const startInput = (
    c: ChapterDraft,
    name: string,
    bad: boolean,
    onBlur: () => void,
  ) => (
    <NumberInput
      className={`${own.cell} ${own.page}`}
      value={c.start}
      placeholder="—"
      aria-label={`${name}の開始ページ`}
      aria-invalid={bad || undefined}
      onValue={(v) => onDraft(updateChapter(draft, c.key, { start: v }))}
      onBlur={onBlur}
    />
  );

  const warnLine = (row: ChapterRow) => (
    <>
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
    </>
  );

  /** 子タスク1件になる行(章ごとの章、節、節のない章) */
  const itemRow = (row: ChapterRow, i: number) => {
    const c = row.draft;
    const section = row.kind === "section";
    const noun = section ? "節" : "章";
    const name =
      c.title || (row.kind === "chapter" ? `${i + 1}番目の章` : noun);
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
    const isLastRow = i === rows.length - 1;
    const addItem = {
      text: "節を追加",
      path: ADD_SECTION_ICON,
      run: () => addTo(c.key),
    };
    const deleteItem = (text: string) => ({
      text,
      path: DELETE_ICON,
      danger: true,
      run: () => onDraft(removeChapter(draft, c.key)),
    });
    const editItems = [
      {
        text: `次の${noun}と結合`,
        path: "M7 5v4a3 3 0 0 0 3 3h4a3 3 0 0 1 3 3v4M7 19v-4",
        disabled: row.last,
        run: () => onDraft(mergeWithNext(draft, c.key)),
      },
      {
        text: "分割…",
        path: "M4 12h16M8 8l-4 4 4 4M16 8l4 4-4 4",
        disabled: !range,
        run: () => {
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
        },
      },
    ];
    return (
      <div key={c.key} className={own.row} data-kind={row.kind}>
        <div className={own.rowMain}>
          {titleInput(c, {
            label: section
              ? `「${row.chapter.title || "章"}」の節のタイトル`
              : `${i + 1}番目の章のタイトル`,
            placeholder: `${noun}タイトル`,
            bad: row.errorField === "title",
            bold: row.kind === "solo",
          })}
          <div className={own.pages}>
            <span className={own.p}>p.</span>
            {row.first ? (
              <span
                className={`${own.page} ${own.fixedStart}`}
                role="text"
                aria-label={`${name}の開始ページ ${c.start || "未入力"}（章の開始ページから）`}
                title="章の開始ページから（章の見出しで変更できます）"
                data-bad={row.errorField === "start" ? "" : undefined}
              >
                {c.start || "—"}
              </span>
            ) : (
              startInput(c, name, row.errorField === "start", () =>
                onDraft(
                  section
                    ? sortSections(draft, row.chapter.key)
                    : sortChapters(draft),
                ),
              )
            )}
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
                  ? isLastRow
                    ? "自動: 総ページ数"
                    : bySection
                      ? "自動: 次の項目の開始ページ − 1"
                      : "自動: 直後の章の開始ページ − 1"
                  : c.endAuto && row.start !== null && !isLastRow
                    ? bySection
                      ? "次の項目の開始ページが分かると自動で入ります"
                      : "直後の章の開始ページが分かると自動で入ります"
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
          {menu(
            c.key,
            name,
            `${noun}の操作`,
            row.kind === "solo"
              ? [addItem, deleteItem("章を削除")]
              : section
                ? [...editItems, deleteItem("削除")]
                : [...editItems, addItem, deleteItem("削除")],
          )}
        </div>
        {row.first && (
          <div className={own.rowNote}>
            開始ページは章の開始ページから（章の見出しで変更できます）
          </div>
        )}
        {row.kind === "solo" && (
          <div className={own.rowNote}>
            節なし · この章のまま1件のタスクになります
          </div>
        )}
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
            <span>から後ろを新しい{noun}にする</span>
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
        {warnLine(row)}
      </div>
    );
  };

  /** 節のある章: 章の見出しと、字下げした節の行 */
  const group = (c: ChapterDraft) => {
    const mine = rows.filter((r) => r.chapter.key === c.key);
    const name = c.title || "章";
    const start = mine[0].start;
    const end = mine[mine.length - 1].end;
    const sum = mine.reduce((a, r) => a + (r.estimate ?? 0), 0);
    const unknown = mine.filter((r) => r.estimate === null).length;
    const estimate = sum ? `${formatEstimate(sum)}${unknown ? "＋" : ""}` : "—";
    const error = result.headErrors.get(c.key);
    return (
      <div
        key={c.key}
        className={own.group}
        role="group"
        aria-label={`${name}（節 ${mine.length}件）`}
      >
        <div className={own.groupHead}>
          <div className={own.rowMain}>
            {titleInput(c, {
              label: "章タイトル",
              placeholder: "章タイトル",
              bad: !!error,
              bold: true,
            })}
            <div className={own.pages}>
              <span className={own.p}>p.</span>
              {startInput(c, name, mine[0].errorField === "start", () =>
                onDraft(sortChapters(draft)),
              )}
              <span className={own.dash} aria-hidden="true">
                –
              </span>
              <span
                className={`${own.page} ${own.headEnd}`}
                role="text"
                aria-label={`終了ページ ${end ?? "不明"}（最後の節の終了ページ）`}
                title="最後の節の終了ページ"
              >
                {end ?? "—"}
              </span>
              <span
                className={own.est}
                data-empty={sum ? undefined : ""}
                data-head=""
                title={
                  unknown
                    ? `ページ不明の節 ${unknown}件を除いた合計`
                    : "節の見積の合計"
                }
              >
                {estimate}
              </span>
            </div>
            {menu(c.key, name, "章の操作", [
              {
                text: "節を追加",
                path: ADD_SECTION_ICON,
                run: () => addTo(c.key),
              },
              {
                text: "章を削除",
                path: DELETE_ICON,
                danger: true,
                run: () => onDraft(removeChapter(draft, c.key)),
              },
            ])}
          </div>
          <div className={own.groupMeta}>
            <span>
              節 <b>{mine.length}</b>件
            </span>
            <span className={own.mono}>
              {start === null ? "ページ不明" : `p.${start}–${end ?? "?"}`}
            </span>
            <span>
              見積の合計 <b>{estimate}</b>
            </span>
          </div>
          {error && (
            <div className={own.error} role="alert">
              <WarnIcon />
              {error}
            </div>
          )}
        </div>
        <div className={own.sections}>
          {mine.map((r) => itemRow(r, rows.indexOf(r)))}
          <button
            type="button"
            className={own.addSection}
            onClick={() => addTo(c.key)}
          >
            {icon("M12 5v14M5 12h14", 12, 2)}
            節を追加
          </button>
        </div>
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
                    {[...new Set(read.warnings)].map((w) => {
                      // 目次が写っていない警告は目立たせる
                      const noToc = w.startsWith("目次が写っていない");
                      return (
                        <p key={w} data-warn={noToc || undefined}>
                          {noToc && <WarnIcon />}
                          {w}
                        </p>
                      );
                    })}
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
                  <div className={own.chTitleGroup}>
                    <span id="book-chapters" className={own.chLabel}>
                      章
                    </span>
                    <span className={own.chCount}>
                      {bySection ? (
                        <>
                          章 <b>{draft.chapters.length}</b> · 節{" "}
                          <b>{sectionCount}</b>
                        </>
                      ) : (
                        <>
                          <b>{rows.length}</b>章
                        </>
                      )}{" "}
                      · ページ順
                    </span>
                  </div>
                  {hasSections(draft.chapters) && (
                    <div
                      className={own.units}
                      role="group"
                      aria-label="登録の単位"
                    >
                      {(["chapter", "section"] as const).map((u) => (
                        <button
                          key={u}
                          type="button"
                          aria-pressed={unit === u}
                          onClick={() => changeUnit(u)}
                        >
                          {UNIT_NAMES[u]}
                        </button>
                      ))}
                    </div>
                  )}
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
                  <span>{bySection ? "章・節タイトル" : "章タイトル"}</span>
                  <span>開始</span>
                  <span />
                  <span>終了</span>
                  <span>見積</span>
                  <span />
                </div>
                {bySection
                  ? draft.chapters.map((c) =>
                      c.sections?.length
                        ? group(c)
                        : itemRow(
                            rows.find((r) => r.chapter.key === c.key)!,
                            rows.findIndex((r) => r.chapter.key === c.key),
                          ),
                    )
                  : rows.map(itemRow)}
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

        {confirmUnit && (
          <>
            <div
              className={own.confirmBack}
              onClick={() => setConfirmUnit(null)}
              aria-hidden="true"
            />
            <div
              className={own.confirm}
              role="alertdialog"
              aria-modal="true"
              aria-labelledby="book-unit-title"
              aria-describedby="book-unit-text"
              onKeyDown={(e) => {
                if (e.key === "Escape") setConfirmUnit(null);
              }}
            >
              {variant === "sheet" && <div className={styles.grabber} />}
              <div id="book-unit-title" className={own.confirmTitle}>
                単位を切り替えますか？
              </div>
              <div id="book-unit-text" className={own.confirmText}>
                このままの内容で切り替えると、{UNIT_NAMES[unit]}
                で編集した内容は消えます。
              </div>
              <div className={own.confirmActions}>
                <button
                  type="button"
                  autoFocus
                  onClick={() => setConfirmUnit(null)}
                >
                  キャンセル
                </button>
                <button
                  type="button"
                  data-primary=""
                  onClick={() => {
                    onDraft(switchUnit(draft, confirmUnit));
                    setConfirmUnit(null);
                  }}
                >
                  切り替える
                </button>
              </div>
            </div>
          </>
        )}

        {showForm && (
          <div className={own.foot}>
            <div className={own.totals}>
              <span>
                {bySection ? (
                  <>
                    <b>{rows.length}</b>件のタスク（章
                    <b>{rows.length - sectionCount}</b>・節<b>{sectionCount}</b>
                    ）
                  </>
                ) : (
                  <>
                    <b>{rows.length}</b>章
                  </>
                )}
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
                  ページ不明 {result.unknown}
                  {bySection ? "件" : "章"}は見積なし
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
                {bySection
                  ? "登録すると、節ごとに「次にやる」のタスクができます。"
                  : "登録するまでタスクは作られません。登録すると、章ごとに「次にやる」のタスクができます。"}
              </span>
              <button
                type="button"
                className={own.submit}
                disabled={blocked}
                aria-busy={saving}
                onClick={() => void register()}
              >
                {saving && <span className={own.spinner} aria-hidden="true" />}
                {saving
                  ? "登録中…"
                  : `${rows.length}${bySection ? "件" : "章"}を登録`}
              </button>
            </div>
            {result.reason && <div className={own.reason}>{result.reason}</div>}
          </div>
        )}
      </div>
    </div>
  );
}
