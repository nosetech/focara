"use client";

import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { apiFetch } from "@/lib/api";
import { formatEstimate } from "@/lib/inbox";
import { assignableProjects } from "@/lib/projects";
import {
  booksSub,
  chapterRatio,
  chapterStatus,
  chapterTitle,
  countUnit,
  groupTasks,
  isFinished,
  memoCount,
  newBookDraft,
  pageRange,
  plainMemo,
  progressText,
  remainingText,
  sectionTitle,
  summaryPhase,
  type Book,
  type BookDetail,
  type BookDraft,
  type BookTask,
  type TaskGroup,
} from "@/lib/reading";
import { applySearchResult, applyTocResult } from "@/lib/tocImport";
import { BookSheet } from "./BookSheet";
import { SummaryButton, SummaryReason, SummarySection } from "./BookSummary";
import { useBookSummary } from "./useBookSummary";
import { useTocImport } from "./useTocImport";
import { MarkdownView } from "./MarkdownView";
import { useOrganize } from "./OrganizeContext";
import { TaskDetailHost, useIsDesktop } from "./TaskDetailHost";
import { useTaskDetailSync } from "./useTaskDetailSync";
import styles from "./ReadingScreen.module.css";

type Load = "loading" | "error" | "ready";
type Detail =
  | { state: "none" | "loading" | "error" }
  | { state: "ready"; book: BookDetail };

const REGISTER_PANEL_WIDTH = 480;

const svg = (d: string, size = 16, width = 1.8) => (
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

const CHECK = "M5 12.5l4.5 4.5L19 7.5";

/** 整理画面の読書。本の一覧と、本ごとの進捗・章のタスク・メモ・削除・登録。 */
export function ReadingScreen() {
  const {
    projects,
    panelEl,
    refreshCounts,
    showToast,
    setScreenSub,
    setScreenBack,
    setPanelMinWidth,
  } = useOrganize();
  const desktop = useIsDesktop();
  const [books, setBooks] = useState<Book[]>([]);
  const [load, setLoad] = useState<Load>("loading");
  const [selId, setSelId] = useState<number | null>(null);
  const [detail, setDetail] = useState<Detail>({ state: "none" });
  /** モバイルで本の詳細の階層にいるか */
  const [inDetail, setInDetail] = useState(false);
  const [taskId, setTaskId] = useState<number | null>(null);
  /** 登録シート。閉じる(×)までは、章のタスクを開いても入力を残す */
  const [draft, setDraft] = useState<BookDraft | null>(null);
  const [regOpen, setRegOpen] = useState(false);
  const [registering, setRegistering] = useState(false);
  const toc = useTocImport({
    open: regOpen && draft !== null,
    onResult: (result, query) =>
      setDraft((d) =>
        d
          ? query
            ? applySearchResult(d, result, query)
            : applyTocResult(d, result)
          : d,
      ),
  });
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [openMemos, setOpenMemos] = useState<ReadonlySet<number>>(new Set());
  const [sumOpen, setSumOpen] = useState(false);
  const detailSeq = useRef(0);
  /** 本を開いて最初の取得を待っている */
  const openingRef = useRef(false);
  const selRef = useRef<number | null>(null);

  const fetchDetail = useCallback(
    async (id: number, initial: boolean) => {
      const seq = ++detailSeq.current;
      if (initial) {
        openingRef.current = true;
        setDetail({ state: "loading" });
      }
      try {
        const book = await apiFetch<BookDetail>(`/books/${id}`);
        if (seq !== detailSeq.current) return false;
        openingRef.current = false;
        setDetail({ state: "ready", book });
        // 作成中・失敗は、開き直しても分かるように出しておく
        if (initial)
          setSumOpen(
            ["queued", "running", "failed"].includes(summaryPhase(book)),
          );
        return true;
      } catch {
        if (seq !== detailSeq.current) return false;
        openingRef.current = false;
        if (initial) setDetail({ state: "error" });
        else showToast({ msg: "更新できませんでした。もう一度お試しください" });
        return false;
      }
    },
    [showToast],
  );

  const select = useCallback(
    (id: number) => {
      selRef.current = id;
      setSelId(id);
      setInDetail(true);
      setTaskId(null);
      setOpenMemos(new Set());
      setSumOpen(false);
      void fetchDetail(id, true);
    },
    [fetchDetail],
  );

  const fetchBooks = useCallback(
    async (initial: boolean) => {
      if (initial) setLoad("loading");
      try {
        // 新しく登録した本を上に出す
        const list = (await apiFetch<Book[]>("/books")).reverse();
        setBooks(list);
        setLoad("ready");
        return list;
      } catch {
        if (initial) setLoad("error");
        else showToast({ msg: "更新できませんでした。もう一度お試しください" });
        return null;
      }
    },
    [showToast],
  );

  const start = useCallback(async () => {
    const list = await fetchBooks(true);
    if (!list?.length) return;
    // タスク詳細の「本を開く」から来たときは、その本を開く(?open=ID)
    const open = Number(
      new URLSearchParams(window.location.search).get("open"),
    );
    if (list.some((b) => b.id === open)) select(open);
    else {
      // デスクトップは先頭の本を出しておく。モバイルは一覧から始める
      select(list[0].id);
      setInDetail(false);
    }
  }, [fetchBooks, select]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void start();
  }, [start]);

  const refetch = useCallback(() => {
    void fetchBooks(false);
    if (selRef.current !== null) void fetchDetail(selRef.current, false);
    refreshCounts();
  }, [fetchBooks, fetchDetail, refreshCounts]);
  const { onSaved, refreshNow } = useTaskDetailSync(refetch);

  const book = detail.state === "ready" ? detail.book : null;
  const showDetailLevel = !desktop && inDetail && selId !== null;
  const summary = useBookSummary({
    book,
    visibleId: sumOpen && (desktop || inDetail) ? selId : null,
    onChanged: async (id) => {
      if (selRef.current !== id) return true;
      // 開いた直後の取得に割り込むと、要約欄を開く判定が捨てられる
      if (openingRef.current) return false;
      return fetchDetail(id, false);
    },
    showToast,
  });

  useEffect(() => {
    setScreenSub(load === "ready" && !showDetailLevel ? booksSub(books) : "");
    return () => setScreenSub(null);
  }, [load, books, showDetailLevel, setScreenSub]);

  useEffect(() => {
    if (!showDetailLevel) return;
    setScreenBack({
      title: "本の詳細",
      label: "本の一覧に戻る",
      onBack: () => {
        setInDetail(false);
        setTaskId(null);
      },
    });
    return () => setScreenBack(null);
  }, [showDetailLevel, setScreenBack]);

  useEffect(() => {
    if (!regOpen) return;
    setPanelMinWidth(REGISTER_PANEL_WIDTH);
    return () => setPanelMinWidth(0);
  }, [regOpen, setPanelMinWidth]);

  const openRegister = () => {
    setDraft((d) => d ?? newBookDraft());
    setTaskId(null);
    setRegOpen(true);
  };

  const deleteBook = async () => {
    if (!book || deleting) return;
    setDeleting(true);
    const done = book.tasks.filter((t) => t.status === "done").length;
    try {
      await apiFetch(`/books/${book.id}`, { method: "DELETE" });
      setConfirmDelete(false);
      setTaskId(null);
      setInDetail(false);
      // 取り直しに失敗しても、削除した本は一覧に残さない
      setBooks((bs) => bs.filter((b) => b.id !== book.id));
      const list = await fetchBooks(false);
      if (list?.length) {
        select(list[0].id);
        setInDetail(false);
      } else {
        selRef.current = null;
        setSelId(null);
        setDetail({ state: "none" });
      }
      refreshCounts();
      showToast({
        msg: done
          ? `「${book.title}」を削除しました · 完了した${done}${countUnit(book)}は記録に残っています`
          : `「${book.title}」を削除しました`,
      });
    } catch {
      setConfirmDelete(false);
      showToast({ msg: "削除できませんでした。もう一度お試しください" });
    } finally {
      setDeleting(false);
    }
  };

  const projectName = (id: number | null) =>
    projects.find((p) => p.id === id)?.name ?? "";

  /** section は節のタスク(章の見出しの下に字下げして出す) */
  const chapter = (
    b: BookDetail,
    t: BookTask,
    no: string,
    section: boolean,
  ) => {
    const done = t.status === "done";
    const title = section
      ? sectionTitle(t, b.title)
      : chapterTitle(t.title, b.title);
    const label = chapterTitle(t.title, b.title);
    const open = openMemos.has(t.id);
    const memo = t.memo?.trim() ?? "";
    const range = pageRange(t.page_start, t.page_end);
    const status = chapterStatus(t);
    return (
      <li
        key={t.id}
        className={styles.chapter}
        data-section={section ? "" : undefined}
        data-done={done ? "" : undefined}
        data-selected={taskId === t.id ? "" : undefined}
      >
        <span
          className={styles.mark}
          data-dated={t.scheduled_date ? "" : undefined}
          aria-hidden="true"
        >
          {done && svg(CHECK, 10, 3.2)}
        </span>
        <div className={styles.chBody}>
          <button
            type="button"
            className={styles.chOpen}
            aria-label={`${label}のタスク詳細を開く（${range}、${status}）`}
            onClick={() => {
              setRegOpen(false);
              setTaskId(t.id);
            }}
          >
            <span className={styles.no}>{no}</span>
            <span className={styles.chName}>{title}</span>
            {svg("M9 6l6 6-6 6", 14)}
          </button>
          <div className={styles.chMeta}>
            <span className={styles.mono}>{range}</span>
            <span className={styles.mono}>
              {t.estimate_minutes
                ? formatEstimate(t.estimate_minutes)
                : "見積 —"}
            </span>
            <span
              className={styles.status}
              data-dated={t.scheduled_date && !done ? "" : undefined}
            >
              {status}
            </span>
          </div>
          {memo && (
            <div className={styles.memo}>
              {open ? (
                <div className={styles.memoFull} id={`memo-${t.id}`}>
                  <MarkdownView source={memo} />
                </div>
              ) : (
                <div className={styles.memoClamp}>{plainMemo(memo)}</div>
              )}
              <button
                type="button"
                className={styles.memoToggle}
                aria-expanded={open}
                aria-controls={open ? `memo-${t.id}` : undefined}
                onClick={() =>
                  setOpenMemos((s) => {
                    const next = new Set(s);
                    if (!next.delete(t.id)) next.add(t.id);
                    return next;
                  })
                }
              >
                {open ? "閉じる" : "全文を表示"}
                {svg(open ? "M6 15l6-6 6 6" : "M6 9l6 6 6-6", 12)}
              </button>
            </div>
          )}
        </div>
      </li>
    );
  };

  /** 節のある章は見出しと節の行、ほかは章の行 */
  const group = (b: BookDetail, g: TaskGroup) => {
    const no = String(g.no).padStart(2, "0");
    if (!g.chapter) return chapter(b, g.tasks[0], no, false);
    const start = g.tasks[0].page_start;
    const end = g.tasks[g.tasks.length - 1].page_end;
    const done = g.tasks.filter((t) => t.status === "done").length;
    return (
      <Fragment key={`group-${g.tasks[0].id}`}>
        <li className={styles.groupHead}>
          <span className={styles.no}>{no}</span>
          <h4>{g.chapter}</h4>
          <span className={styles.groupMeta}>
            <span className={styles.mono}>{pageRange(start, end)}</span>
            <span aria-label={`${g.tasks.length}件中 ${done}件完了`}>
              完了{" "}
              <span
                className={styles.mono}
                data-rest={done < g.tasks.length ? "" : undefined}
              >
                {done} / {g.tasks.length}
              </span>
            </span>
          </span>
        </li>
        {g.tasks.map((t, i) => chapter(b, t, `${g.no}.${i + 1}`, true))}
      </Fragment>
    );
  };

  const bar = (b: Book) => (
    <span className={styles.bar} data-done={isFinished(b) ? "" : undefined}>
      <span style={{ width: `${chapterRatio(b)}%` }} />
    </span>
  );

  const listColumn = (
    <section className={styles.listColumn} aria-label="本の一覧">
      <button
        type="button"
        className={styles.register}
        disabled={load !== "ready"}
        onClick={openRegister}
      >
        {svg("M12 5v14M5 12h14", 16, 2)}
        本を登録
      </button>
      <div className={styles.listScroll}>
        {load === "loading" && (
          <div
            className={styles.skeleton}
            aria-busy="true"
            aria-label="読み込み中"
          >
            {[72, 58, 80, 46].map((w) => (
              <div key={w}>
                <i style={{ width: `${w}%`, height: 14 }} />
                <i style={{ width: "30%" }} />
                <i style={{ width: "55%" }} />
              </div>
            ))}
          </div>
        )}
        {load === "error" && (
          <div className={styles.message} role="alert">
            <strong>読み込めませんでした</strong>
            <p>
              本の一覧を取得できませんでした。通信状態を確認して、もう一度お試しください。
            </p>
            <button
              type="button"
              className={styles.retry}
              onClick={() => void start()}
            >
              {svg("M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7")}
              再試行
            </button>
          </div>
        )}
        {load === "ready" && books.length === 0 && (
          <div className={styles.message}>
            <strong>まだ本がありません</strong>
            <p>読みたい本を登録すると、章ごとのタスクができます。</p>
          </div>
        )}
        {load === "ready" && books.length > 0 && (
          <ul className={styles.books}>
            {books.map((b) => (
              <li key={b.id}>
                <button
                  type="button"
                  className={styles.book}
                  data-finished={isFinished(b) ? "" : undefined}
                  aria-current={desktop && b.id === selId ? "true" : undefined}
                  onClick={() => select(b.id)}
                >
                  <span className={styles.bookHead}>
                    <span className={styles.bookTitle}>{b.title}</span>
                    {isFinished(b) && (
                      <span className={styles.finished}>
                        {svg(CHECK, 10, 2.6)}
                        読了
                      </span>
                    )}
                  </span>
                  {b.author && (
                    <span className={styles.author}>{b.author}</span>
                  )}
                  <span className={styles.progressText}>{progressText(b)}</span>
                  {bar(b)}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );

  const detailColumn = (
    <section className={styles.detail} aria-label="本の詳細">
      {detail.state === "loading" && (
        <div
          className={styles.skeleton}
          aria-busy="true"
          aria-label="読み込み中"
        >
          {[55, 20, 80, 70, 76].map((w) => (
            <div key={w}>
              <i style={{ width: `${w}%`, height: 14 }} />
              <i style={{ width: "35%" }} />
            </div>
          ))}
        </div>
      )}
      {detail.state === "error" && selId !== null && (
        <div className={styles.message} role="alert">
          <strong>読み込めませんでした</strong>
          <p>本の内容を取得できませんでした。もう一度お試しください。</p>
          <button
            type="button"
            className={styles.retry}
            onClick={() => void fetchDetail(selId, true)}
          >
            再試行
          </button>
        </div>
      )}
      {detail.state === "none" && load !== "error" && (
        <div className={styles.none}>
          {load === "loading"
            ? ""
            : books.length
              ? "左の一覧から本を選んでください"
              : "本を登録すると、ここに章のタスクが並びます"}
        </div>
      )}
      {book && (
        <div className={styles.detailBody}>
          <div className={styles.titleRow}>
            <div className={styles.titles}>
              <h2>{book.title}</h2>
              <span>{book.author || "著者 未設定"}</span>
            </div>
            <div className={styles.actions}>
              <SummaryButton
                book={book}
                open={sumOpen}
                onToggle={() => setSumOpen((v) => !v)}
              />
              <button
                type="button"
                className={styles.delete}
                aria-label="この本を削除"
                title="この本を削除"
                onClick={() => setConfirmDelete(true)}
              >
                {svg("M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13", 16, 1.6)}
              </button>
            </div>
          </div>
          <SummaryReason book={book} />
          <dl className={styles.meta}>
            <div>
              <dt>プロジェクト</dt>
              <dd data-empty={book.project_id ? undefined : ""}>
                {projectName(book.project_id) || "なし"}
              </dd>
            </div>
            <div>
              <dt>総ページ数</dt>
              <dd data-empty={book.total_pages ? undefined : ""}>
                {book.total_pages ? `${book.total_pages}ページ` : "未設定"}
              </dd>
            </div>
            <div>
              <dt>1ページあたり</dt>
              <dd>{book.minutes_per_page}分</dd>
            </div>
          </dl>
          <div className={styles.progress}>
            <div>
              <span>{progressText(book)}</span>
              <small>{remainingText(book.tasks)}</small>
            </div>
            <div
              role="progressbar"
              aria-label="読んだ章の割合"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={chapterRatio(book)}
            >
              {bar(book)}
            </div>
          </div>
          {sumOpen && (
            <SummarySection
              book={book}
              memos={memoCount(book.tasks)}
              queue={summary.queue}
              sending={summary.sending}
              onStart={() => void summary.start(book)}
              onCancel={() => void summary.cancel(book)}
              onClose={() => setSumOpen(false)}
            />
          )}
          <div className={styles.chapterHead}>
            <h3>{book.has_sections ? "読書のタスク" : "章のタスク"}</h3>
            <span>
              <b>{book.tasks.length}</b>
              {countUnit(book)} · 章順
            </span>
          </div>
          <ol className={styles.chapters}>
            {groupTasks(book.tasks).map((g) => group(book, g))}
          </ol>
        </div>
      )}
    </section>
  );

  const sheet = regOpen && draft && (
    <BookSheet
      variant={desktop ? "panel" : "sheet"}
      draft={draft}
      toc={toc}
      projects={assignableProjects(projects, draft.projectId)}
      saving={registering}
      onSaving={setRegistering}
      onDraft={setDraft}
      onClose={() => {
        setRegOpen(false);
        setDraft(null);
        toc.close();
      }}
      onRegistered={(created) => {
        setRegOpen(false);
        setDraft(null);
        toc.reset();
        select(created.id);
        setDetail({ state: "ready", book: created });
        void fetchBooks(false);
        refreshCounts();
        showToast({
          msg: `「${created.title}」を登録し、${created.tasks.length}${countUnit(created)}のタスクを作りました`,
        });
      }}
    />
  );

  return (
    <div className={styles.root}>
      {(desktop || !showDetailLevel) && listColumn}
      {(desktop || showDetailLevel) && detailColumn}

      {desktop ? sheet && panelEl && createPortal(sheet, panelEl) : sheet}

      <TaskDetailHost
        taskId={regOpen ? null : taskId}
        onClose={() => {
          setTaskId(null);
          refreshNow();
        }}
        onSaved={onSaved}
        onOpenBook={(id) => {
          if (id === selId) {
            setTaskId(null);
            setInDetail(true);
          } else select(id);
        }}
      />

      {confirmDelete && book && (
        <DeleteDialog
          book={book}
          busy={deleting}
          onCancel={() => setConfirmDelete(false)}
          onConfirm={() => void deleteBook()}
        />
      )}
    </div>
  );
}

function DeleteDialog({
  book,
  busy,
  onCancel,
  onConfirm,
}: {
  book: BookDetail;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const done = book.tasks.filter((t) => t.status === "done").length;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);
  return (
    <div className={styles.dialogRoot}>
      <div className={styles.backdrop} onClick={onCancel} />
      <div
        className={styles.dialog}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="book-delete-title"
        aria-describedby="book-delete-text"
      >
        <span className={styles.grabber} aria-hidden="true" />
        <div id="book-delete-title" className={styles.dialogTitle}>
          「{book.title}」を削除しますか？
        </div>
        <p id="book-delete-text" className={styles.dialogText}>
          未完了の章のタスクは削除されます。完了したタスクは記録として残ります。
        </p>
        <div className={styles.dialogCounts}>
          <span>
            削除される未完了 <b>{book.tasks.length - done}</b>
            {countUnit(book)}
          </span>
          <span>
            残る完了 <b>{done}</b>
            {countUnit(book)}
          </span>
        </div>
        <div className={styles.dialogActions}>
          <button type="button" onClick={onCancel} autoFocus>
            キャンセル
          </button>
          <button
            type="button"
            data-danger=""
            disabled={busy}
            onClick={onConfirm}
          >
            削除する
          </button>
        </div>
      </div>
    </div>
  );
}
