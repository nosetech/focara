"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, apiFetch } from "@/lib/api";
import { POLL_MS, queueAhead, type JobStatus } from "@/lib/aiSuggest";
import type { BookDetail } from "@/lib/reading";

interface Watched {
  bookId: number;
  title: string;
  /** 画面に反映済みの状態。null はまだ反映していない */
  status: JobStatus | null;
}

const active = (s: JobStatus) => s === "pending" || s === "running";

/**
 * 要約ジョブの開始・キャンセルと状態の追跡。別の本を開いても、終わるまで追う。
 * visibleId は要約欄が見えている本。それ以外の本の要約ができたら知らせる。
 * onChanged は本を取り直し、画面に反映できなければ false を返す(次の回でやり直す)。
 */
export function useBookSummary({
  book,
  visibleId,
  onChanged,
  showToast,
}: {
  book: BookDetail | null;
  visibleId: number | null;
  onChanged: (bookId: number) => Promise<boolean>;
  showToast: (toast: { msg: string }) => void;
}) {
  const watched = useRef(new Map<number, Watched>());
  const [queue, setQueue] = useState({ jobId: 0, ahead: 0 });
  const [sending, setSending] = useState(false);
  const latest = useRef({ book, visibleId, onChanged, showToast });
  useEffect(() => {
    latest.current = { book, visibleId, onChanged, showToast };
  });

  useEffect(() => {
    const job = book?.summary_job;
    if (!book || !job || !active(job.status)) return;
    watched.current.set(job.id, {
      bookId: book.id,
      title: book.title,
      status: job.status,
    });
  }, [book]);

  // 追うジョブが無い間は通信しない
  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const follow = async (id: number, w: Watched) => {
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
        setQueue({ jobId: id, ahead: queueAhead(id, all) });
      }
      if (job.status === w.status) return;
      const visible = latest.current.visibleId === w.bookId;
      if (!(await latest.current.onChanged(w.bookId)) || stop) return;
      w.status = job.status;
      if (active(job.status)) return;
      watched.current.delete(id);
      if (job.status === "succeeded" && !visible)
        latest.current.showToast({ msg: `「${w.title}」の要約ができました` });
    };
    const tick = async () => {
      for (const [id, w] of [...watched.current]) {
        try {
          await follow(id, w);
        } catch {
          // 通信できないときは次の回で確かめる
        }
        if (stop) return;
      }
      timer = setTimeout(tick, POLL_MS);
    };
    void tick();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, []);

  const start = useCallback(async (target: BookDetail) => {
    setSending(true);
    let jobId: number | null = null;
    try {
      const res = await apiFetch<{ job_id: number }>(
        `/books/${target.id}/summary`,
        { method: "POST" },
      );
      jobId = res.job_id;
      // 応答の前後で別の本を開いても追えるように、ここで登録する
      watched.current.set(jobId, {
        bookId: target.id,
        title: target.title,
        status: null,
      });
    } catch (e) {
      // 409 は作成中なので、取り直して状態を出すだけでよい
      if (!(e instanceof ApiError && e.status === 409))
        latest.current.showToast({
          msg: "要約を始められませんでした。もう一度お試しください",
        });
    }
    await latest.current.onChanged(target.id);
    setSending(false);
  }, []);

  const cancel = useCallback(async (target: BookDetail) => {
    const id = target.summary_job?.id;
    if (id === undefined) return;
    try {
      await apiFetch(`/ai/jobs/${id}/cancel`, { method: "POST" });
      latest.current.showToast({ msg: "要約の作成を取り消しました" });
    } catch (e) {
      // すでに実行中になった(409)ときは、取り直した状態を出す
      if (!(e instanceof ApiError && e.status === 409))
        latest.current.showToast({
          msg: "キャンセルできませんでした。もう一度お試しください",
        });
    }
    // 取り直せなかった分は、ポーリングが反映する
    await latest.current.onChanged(target.id);
  }, []);

  return {
    queue: queue.jobId === book?.summary_job?.id ? queue.ahead : 0,
    sending,
    start,
    cancel,
  };
}
