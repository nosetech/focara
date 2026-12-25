const API_BASE = "/api";

export class ApiError extends Error {
  readonly status: number;
  readonly body?: unknown;

  constructor(status: number, message: string, body?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.body = body;
  }
}

type Query = Record<string, string | number | boolean | null | undefined>;

export interface RequestOptions extends Omit<RequestInit, "body"> {
  query?: Query;
  body?: unknown;
}

export function buildUrl(path: string, query?: Query): string {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query ?? {})) {
    if (v !== null && v !== undefined) params.set(k, String(v));
  }
  const qs = params.toString();
  return `${API_BASE}${path.startsWith("/") ? path : `/${path}`}${qs ? `?${qs}` : ""}`;
}

export async function apiFetch<T>(
  path: string,
  { query, body, headers, ...init }: RequestOptions = {},
): Promise<T> {
  const res = await fetch(buildUrl(path, query), {
    ...init,
    headers: {
      Accept: "application/json",
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  const text = await res.text();
  let data: unknown;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }

  if (!res.ok) {
    const detail =
      typeof data === "object" && data !== null && "detail" in data
        ? String((data as { detail: unknown }).detail)
        : res.statusText;
    throw new ApiError(res.status, detail || `HTTP ${res.status}`, data);
  }
  return data as T;
}

/** 設定の取得に失敗したとき・取得前に使う既定値(backend の既定と揃える)。 */
export const DEFAULT_DAY_END_HOUR = 22;

/** 「1日の予定を終えた」画面に切り替わる時刻(時)。失敗時は既定値を返す。 */
export async function fetchDayEndHour(): Promise<number> {
  try {
    const cfg = await apiFetch<{ day_end_hour: number }>("/config");
    return Number.isInteger(cfg.day_end_hour)
      ? cfg.day_end_hour
      : DEFAULT_DAY_END_HOUR;
  } catch {
    return DEFAULT_DAY_END_HOUR;
  }
}

/** 画面に表示するアプリのバージョン。取得できない・不明のときは null を返す。 */
export async function fetchAppVersion(): Promise<string | null> {
  try {
    const cfg = await apiFetch<{ version?: unknown }>("/config");
    return typeof cfg.version === "string" && cfg.version !== "unknown"
      ? cfg.version
      : null;
  } catch {
    return null;
  }
}

/** ファイルの中身をそのまま本文で送る。 */
async function postFile<T>(
  url: string,
  file: Blob,
  contentType: string,
): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": contentType },
    body: file,
  });
  const text = await res.text();
  let data: unknown;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    data = text;
  }
  if (!res.ok) throw new ApiError(res.status, `HTTP ${res.status}`, data);
  return data as T;
}

/** 祝日CSVを取り込む。ファイルの中身をそのまま本文で送る(文字コードは backend で判別する)。 */
export async function importHolidaysCsv<T>(file: Blob): Promise<T> {
  return postFile<T>(buildUrl("/holidays/import"), file, "text/csv");
}

/** 目次の写真を1枚送る。2枚目以降は、返った import_id を指定する(形式は backend が中身で判定する)。 */
export async function uploadTocImage(
  file: Blob,
  importId: string | null,
): Promise<{ import_id: string; count: number }> {
  return postFile(
    buildUrl("/ai/toc-imports/images", { import_id: importId }),
    file,
    file.type || "application/octet-stream",
  );
}
