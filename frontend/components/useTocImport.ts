"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, apiFetch, uploadTocImage } from "@/lib/api";
import { POLL_MS, queueAhead, type JobStatus } from "@/lib/aiSuggest";
import {
  imageError,
  photoState,
  type TocJob,
  type TocResult,
} from "@/lib/tocImport";

/** 直近の取り込みのジョブ id(シートを開き直す・再読み込みしても状態と結果を出す) */
const STORAGE_KEY = "focara.tocImportJob";

export type BookMethod = "manual" | "photo";

export interface TocImage {
  id: number;
  file: File;
  url: string;
  error: string;
}

function readJobId(): number | null {
  try {
    const v = Number(localStorage.getItem(STORAGE_KEY));
    return Number.isInteger(v) && v > 0 ? v : null;
  } catch {
    return null;
  }
}

function writeJobId(id: number | null) {
  try {
    if (id === null) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, String(id));
  } catch {
    // 保存できなくても、この画面の中では使える
  }
}

const active = (s: JobStatus) => s === "pending" || s === "running";

/**
 * 本の登録シートの「目次の写真」の状態(写真の選択・送信・ジョブのポーリング)。
 * シートを閉じても続くように、読書画面が持つ。onResult は、シートが開いている間に
 * 読み取りの結果が出たら(開き直したときも)1回呼ぶ。
 */
export function useTocImport({
  open,
  onResult,
}: {
  open: boolean;
  onResult: (result: TocResult) => void;
}) {
  const [method, setMethod] = useState<BookMethod>("manual");
  const [images, setImages] = useState<TocImage[]>([]);
  const [jobId, setJobId] = useState<number | null>(null);
  const [job, setJob] = useState<TocJob | null>(null);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [queue, setQueue] = useState(0);
  const [connLost, setConnLost] = useState(false);
  const nextImage = useRef(1);
  const applied = useRef<number | null>(null);
  const resultRef = useRef(onResult);
  useEffect(() => {
    resultRef.current = onResult;
  });

  const forget = useCallback(() => {
    writeJobId(null);
    setJobId(null);
    setJob(null);
    setConnLost(false);
  }, []);

  useEffect(() => {
    const id = readJobId();
    if (id === null) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setJobId(id);
    setMethod("photo");
  }, []);

  // 終わるまでポーリングする(SSEは使わない)
  const polling = jobId !== null && (!job || active(job.status));
  useEffect(() => {
    if (!polling || jobId === null) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        const j = await apiFetch<TocJob>(`/ai/jobs/${jobId}`);
        if (stop) return;
        if (j.status === "cancelled") {
          forget();
          return;
        }
        if (j.status === "pending") {
          const all = await apiFetch<{ id: number; status: JobStatus }[]>(
            "/ai/jobs",
            { query: { limit: 100 } },
          ).catch(() => []);
          if (stop) return;
          setQueue(queueAhead(jobId, all));
        }
        setConnLost(false);
        setJob(j);
        if (!active(j.status)) return;
      } catch (e) {
        if (stop) return;
        if (e instanceof ApiError && e.status === 404) {
          forget();
          return;
        }
        setConnLost(true);
      }
      timer = setTimeout(tick, POLL_MS);
    };
    void tick();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [polling, jobId, forget]);

  useEffect(() => {
    if (!open || job?.status !== "succeeded" || !job.result) return;
    if (applied.current === job.id) return;
    applied.current = job.id;
    resultRef.current(job.result);
  }, [open, job]);

  const addFiles = useCallback((files: File[]) => {
    setSendError(null);
    const added = files.map((file) => ({
      id: nextImage.current++,
      file,
      url: URL.createObjectURL(file),
      error: imageError(file),
    }));
    setImages((xs) => [...xs, ...added]);
  }, []);

  const removeImage = useCallback((id: number) => {
    setSendError(null);
    setImages((xs) => {
      const target = xs.find((x) => x.id === id);
      if (target) URL.revokeObjectURL(target.url);
      return xs.filter((x) => x.id !== id);
    });
  }, []);

  const clearImages = useCallback(() => {
    setImages((xs) => {
      xs.forEach((x) => URL.revokeObjectURL(x.url));
      return [];
    });
  }, []);

  const { blocked, reason } = photoState(
    images.map((i) => i.error),
    job?.status === "succeeded",
  );
  const busy = sending || (jobId !== null && (!job || active(job.status)));

  /** 写真を順に送って、読み取りを始める */
  const start = useCallback(async () => {
    if (blocked || busy) return;
    setSending(true);
    setSendError(null);
    // 前の結果は、新しいジョブを登録できるまで残す(送信に失敗したら元の表示に戻す)
    let importId: string | null = null;
    try {
      for (const image of images)
        importId = (await uploadTocImage(image.file, importId)).import_id;
      const res = await apiFetch<{ job_id: number }>(
        `/ai/toc-imports/${importId}`,
        { method: "POST" },
      );
      writeJobId(res.job_id);
      setQueue(0);
      setConnLost(false);
      setJob(null);
      setJobId(res.job_id);
      // 送信中にシートを閉じていても、開き直したら状態が見えるようにする
      setMethod("photo");
    } catch {
      setSendError(
        "写真を送れませんでした。通信状態を確認して、もう一度お試しください",
      );
      if (importId)
        void apiFetch(`/ai/toc-imports/${importId}`, {
          method: "DELETE",
        }).catch(() => {});
    } finally {
      setSending(false);
    }
  }, [blocked, busy, images]);

  const cancel = useCallback(async () => {
    if (jobId === null) return;
    try {
      await apiFetch(`/ai/jobs/${jobId}/cancel`, { method: "POST" });
      forget();
    } catch {
      // すでに実行中になった(409)などは、次のポーリングで最新の状態になる
    }
  }, [jobId, forget]);

  /** 再実行。再読み込みなどで写真が手元に無ければ、選び直しに戻る */
  const retry = useCallback(async () => {
    if (blocked) forget();
    else await start();
  }, [blocked, forget, start]);

  const toManual = useCallback(() => {
    forget();
    setMethod("manual");
  }, [forget]);

  /** シートを閉じた。実行中・結果は残し、開き直したら出す */
  const close = useCallback(() => {
    applied.current = null;
    setSendError(null);
    if (!sending && readJobId() === null) {
      setMethod("manual");
      clearImages();
    } else setMethod("photo");
  }, [sending, clearImages]);

  /** 登録できた。次の登録は最初から */
  const reset = useCallback(() => {
    applied.current = null;
    forget();
    clearImages();
    setSendError(null);
    setMethod("manual");
  }, [forget, clearImages]);

  return {
    method,
    setMethod,
    images,
    addFiles,
    removeImage,
    job,
    busy,
    /** 表示する状態。sending は写真の送信中 */
    phase: sending
      ? ("sending" as const)
      : jobId === null
        ? null
        : (job?.status ?? ("loading" as const)),
    queue,
    connLost,
    blocked,
    reason,
    sendError,
    start,
    cancel,
    retry,
    toManual,
    close,
    reset,
  };
}

export type TocImport = ReturnType<typeof useTocImport>;
