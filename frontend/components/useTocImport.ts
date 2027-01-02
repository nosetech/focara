"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, apiFetch, uploadTocImage } from "@/lib/api";
import { POLL_MS, queueAhead, type JobStatus } from "@/lib/aiSuggest";
import {
  capImages,
  emptyQuery,
  imageError,
  jobQuery,
  photoState,
  searchState,
  type TocJob,
  type TocQuery,
  type TocResult,
} from "@/lib/tocImport";

/** 直近の取り込みのジョブ id(シートを開き直す・再読み込みしても状態と結果を出す) */
const STORAGE_KEY = "focara.tocImportJob";
/** そのジョブの作り方(状態を取得する前から、開くタブを決める) */
const SOURCE_KEY = "focara.tocImportSource";

export type BookMethod = "manual" | "photo" | "search";
type JobSource = Exclude<BookMethod, "manual">;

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

function readSource(): JobSource {
  try {
    return localStorage.getItem(SOURCE_KEY) === "search" ? "search" : "photo";
  } catch {
    return "photo";
  }
}

function writeJob(id: number | null, source: JobSource = "photo") {
  try {
    if (id === null) {
      localStorage.removeItem(STORAGE_KEY);
      localStorage.removeItem(SOURCE_KEY);
    } else {
      localStorage.setItem(STORAGE_KEY, String(id));
      localStorage.setItem(SOURCE_KEY, source);
    }
  } catch {
    // 保存できなくても、この画面の中では使える
  }
}

const active = (s: JobStatus) => s === "pending" || s === "running";

/**
 * 本の登録シートの「本の写真」「ネット検索」の状態(入力・送信・ジョブのポーリング)。
 * シートを閉じても続くように、読書画面が持つ。onResult は、シートが開いている間に
 * 結果が出たら(開き直したときも)1回呼ぶ。query は検索のときだけ渡す。
 */
export function useTocImport({
  open,
  onResult,
}: {
  open: boolean;
  onResult: (result: TocResult, query: TocQuery | null) => void;
}) {
  const [method, setMethod] = useState<BookMethod>("manual");
  const [images, setImages] = useState<TocImage[]>([]);
  /** 上限を超えて選んだときの知らせ */
  const [capMessage, setCapMessage] = useState("");
  const [query, setQuery] = useState<TocQuery>(emptyQuery);
  const [jobId, setJobId] = useState<number | null>(null);
  /** 直近のジョブ(または送信中)の作り方 */
  const [source, setSource] = useState<JobSource>("photo");
  const [job, setJob] = useState<TocJob | null>(null);
  /** 送信中の作り方。source は、ジョブを登録できるまで前のまま残す */
  const [sendingFrom, setSendingFrom] = useState<JobSource | null>(null);
  const [sendError, setSendError] = useState<{
    from: JobSource;
    text: string;
  } | null>(null);
  const sending = sendingFrom !== null;
  const [queue, setQueue] = useState(0);
  const [connLost, setConnLost] = useState(false);
  const nextImage = useRef(1);
  const applied = useRef<number | null>(null);
  const resultRef = useRef(onResult);
  useEffect(() => {
    resultRef.current = onResult;
  });

  const forget = useCallback(() => {
    writeJob(null);
    setJobId(null);
    setJob(null);
    setConnLost(false);
  }, []);

  useEffect(() => {
    const id = readJobId();
    if (id === null) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setJobId(id);
    setSource(readSource());
    setMethod(readSource());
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
        // 再読み込みで入力が消えていたら、ジョブの検索条件を戻す
        const searched = jobQuery(j);
        if (searched) setQuery((q) => (q.title ? q : searched));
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
    resultRef.current(job.result, jobQuery(job));
  }, [open, job]);

  const addFiles = useCallback(
    (files: File[]) => {
      setSendError(null);
      const capped = capImages(images.length, files);
      setCapMessage(capped.message);
      const added = capped.added.map((file) => ({
        id: nextImage.current++,
        file,
        url: URL.createObjectURL(file),
        error: imageError(file),
      }));
      setImages([...images, ...added]);
    },
    [images],
  );

  const removeImage = useCallback((id: number) => {
    setSendError(null);
    setCapMessage("");
    setImages((xs) => {
      const target = xs.find((x) => x.id === id);
      if (target) URL.revokeObjectURL(target.url);
      return xs.filter((x) => x.id !== id);
    });
  }, []);

  const clearImages = useCallback(() => {
    setCapMessage("");
    setImages((xs) => {
      xs.forEach((x) => URL.revokeObjectURL(x.url));
      return [];
    });
  }, []);

  const succeeded = job?.status === "succeeded";
  const photo = photoState(
    images.map((i) => i.error),
    succeeded && source === "photo",
  );
  const search = searchState(query.title, succeeded && source === "search");
  const busy = sending || (jobId !== null && (!job || active(job.status)));

  /** 登録できたジョブを追い始める */
  const follow = useCallback((id: number, from: JobSource) => {
    writeJob(id, from);
    setQueue(0);
    setConnLost(false);
    setJob(null);
    setSource(from);
    setJobId(id);
    // 送信中にシートを閉じていても、開き直したら状態が見えるようにする
    setMethod(from);
  }, []);

  /** 写真を順に送って、読み取りを始める */
  const start = useCallback(async () => {
    if (photo.blocked || busy) return;
    setSendingFrom("photo");
    setSendError(null);
    setCapMessage("");
    // 前の結果は、新しいジョブを登録できるまで残す(送信に失敗したら元の表示に戻す)
    let importId: string | null = null;
    try {
      for (const image of images)
        importId = (await uploadTocImage(image.file, importId)).import_id;
      const res = await apiFetch<{ job_id: number }>(
        `/ai/toc-imports/${importId}`,
        { method: "POST" },
      );
      follow(res.job_id, "photo");
    } catch {
      setSendError({
        from: "photo",
        text: "写真を送れませんでした。通信状態を確認して、もう一度お試しください",
      });
      if (importId)
        void apiFetch(`/ai/toc-imports/${importId}`, {
          method: "DELETE",
        }).catch(() => {});
    } finally {
      setSendingFrom(null);
    }
  }, [photo.blocked, busy, images, follow]);

  /** ネットで調べる */
  const startSearch = useCallback(async () => {
    if (search.blocked || busy) return;
    setSendingFrom("search");
    setSendError(null);
    try {
      const res = await apiFetch<{ job_id: number }>("/ai/toc-imports/search", {
        method: "POST",
        body: {
          title: query.title.trim(),
          author: query.author.trim() || null,
          isbn: query.isbn.trim() || null,
        },
      });
      follow(res.job_id, "search");
    } catch {
      setSendError({
        from: "search",
        text: "調べ始められませんでした。通信状態を確認して、もう一度お試しください",
      });
    } finally {
      setSendingFrom(null);
    }
  }, [search.blocked, busy, query, follow]);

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
    const blocked = source === "search" ? search.blocked : photo.blocked;
    if (blocked) forget();
    else await (source === "search" ? startSearch() : start());
  }, [source, search.blocked, photo.blocked, forget, start, startSearch]);

  const toManual = useCallback(() => {
    forget();
    setMethod("manual");
  }, [forget]);

  /** シートを閉じた。実行中・結果は残し、開き直したら出す */
  const close = useCallback(() => {
    applied.current = null;
    setSendError(null);
    if (sending) return;
    if (readJobId() === null) {
      setMethod("manual");
      clearImages();
      setQuery(emptyQuery());
    } else setMethod(readSource());
  }, [sending, clearImages]);

  /** 登録できた。次の登録は最初から */
  const reset = useCallback(() => {
    applied.current = null;
    forget();
    clearImages();
    setQuery(emptyQuery());
    setSendError(null);
    setMethod("manual");
  }, [forget, clearImages]);

  // 直近のジョブの状態は、同じ作り方のタブにだけ出す
  const mine = method === source;

  return {
    method,
    setMethod,
    images,
    capMessage,
    addFiles,
    removeImage,
    query,
    setQuery,
    job: mine ? job : null,
    busy,
    /** 表示する状態。sending は写真や検索条件の送信中 */
    phase: sending
      ? method === sendingFrom
        ? ("sending" as const)
        : null
      : !mine || jobId === null
        ? null
        : (job?.status ?? ("loading" as const)),
    queue,
    connLost,
    photo,
    search,
    sendError: sendError?.from === method ? sendError.text : null,
    start,
    startSearch,
    cancel,
    retry,
    toManual,
    close,
    reset,
  };
}

export type TocImport = ReturnType<typeof useTocImport>;
