"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, apiFetch } from "@/lib/api";
import { POLL_MS, queueAhead, type JobStatus } from "@/lib/aiSuggest";
import type { BookDetail } from "@/lib/reading";

interface Watched {
  bookId: number;
  title: string;
  status: JobStatus;
}

/**
 * 要約ジョブの開始・キャンセルと状態の追跡。別の本を開いても、終わるまで追う。
 * visibleId は要約欄が見えている本。それ以外の本の要約ができたら知らせる。
 */
export function useBookSummary({
  book,
  visibleId,
  onChanged,
  showToast,
}: {
  book: BookDetail | null;
  visibleId: number | null;
  onChanged: (bookId: number) => Promise<void>;
  showToast: (toast: { msg: string }) => void;
}) {
  const watched = useRef(new Map<number, Watched>());
  const [watching, setWatching] = useState(false);
  const [queue, setQueue] = useState(0);
  const [sending, setSending] = useState(false);
  const latest = useRef({ book, visibleId, onChanged, showToast });
  useEffect(() => {
    latest.current = { book, visibleId, onChanged, showToast };
  });

  useEffect(() => {
    const job = book?.summary_job;
    if (!book || !job) return;
    if (job.status !== "pending" && job.status !== "running") return;
    watched.current.set(job.id, {
      bookId: book.id,
      title: book.title,
      status: job.status,
    });
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setWatching(true);
  }, [book]);

  useEffect(() => {
    if (!watching) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      for (const [id, w] of [...watched.current]) {
        try {
          const job = await apiFetch<{ status: JobStatus }>(`/ai/jobs/${id}`);
          if (stop) return;
          if (
            job.status === "pending" &&
            latest.current.book?.summary_job?.id === id
          ) {
            const all = await apiFetch<{ id: number; status: JobStatus }[]>(
              "/ai/jobs",
              { query: { limit: 100 } },
            );
            if (stop) return;
            setQueue(queueAhead(id, all));
          }
          if (job.status === w.status) continue;
          w.status = job.status;
          if (job.status !== "pending" && job.status !== "running") {
            watched.current.delete(id);
            if (
              job.status === "succeeded" &&
              latest.current.visibleId !== w.bookId
            )
              latest.current.showToast({
                msg: `「${w.title}」の要約ができました`,
              });
          }
          await latest.current.onChanged(w.bookId);
          if (stop) return;
        } catch {
          // 通信できないときは次の回で確かめる
        }
      }
      if (watched.current.size === 0) setWatching(false);
      else timer = setTimeout(tick, POLL_MS);
    };
    void tick();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [watching]);

  const start = useCallback(async (bookId: number) => {
    setSending(true);
    setQueue(0);
    try {
      await apiFetch(`/books/${bookId}/summary`, { method: "POST" });
    } catch (e) {
      // 409 は作成中なので、取り直して状態を出すだけでよい
      if (!(e instanceof ApiError && e.status === 409))
        latest.current.showToast({
          msg: "要約を始められませんでした。もう一度お試しください",
        });
    }
    await latest.current.onChanged(bookId);
    setSending(false);
  }, []);

  const cancel = useCallback(async (target: BookDetail) => {
    const id = target.summary_job?.id;
    if (id === undefined) return;
    try {
      await apiFetch(`/ai/jobs/${id}/cancel`, { method: "POST" });
      watched.current.delete(id);
      latest.current.showToast({ msg: "要約の作成を取り消しました" });
    } catch {
      // すでに実行中になった(409)などは、取り直した状態を出す
    }
    await latest.current.onChanged(target.id);
  }, []);

  return { queue, sending, start, cancel };
}
