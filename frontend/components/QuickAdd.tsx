"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, apiFetch } from "@/lib/api";
import { assignableProjects, type ProjectSummary } from "@/lib/projects";
import {
  QUICK_ADD_PROJECT_KEY,
  parseQuickAddProject,
  resolveQuickAddProject,
  serializeQuickAddProject,
} from "@/lib/quickAdd";
import styles from "./QuickAdd.module.css";

const TOAST_MS = 1800;
/** 一覧が返らないままだと保存できないので、打ち切って取得失敗にする */
const PROJECTS_TIMEOUT_MS = 8000;

/** gone: 選んでいたプロジェクトが完了・削除されて保存できなかった */
type Status = "typing" | "saving" | "error" | "gone";

type ProjectList =
  | { status: "loading" | "error" }
  | { status: "ready"; projects: ProjectSummary[] };

const fetchProjects = () =>
  apiFetch<ProjectSummary[]>("/projects", {
    signal: AbortSignal.timeout(PROJECTS_TIMEOUT_MS),
  });

function loadLastProject(): number | null {
  try {
    return parseQuickAddProject(
      window.localStorage.getItem(QUICK_ADD_PROJECT_KEY),
    );
  } catch {
    // localStorage が使えない環境では「なし」から始める
    return null;
  }
}

function saveLastProject(id: number | null) {
  try {
    window.localStorage.setItem(
      QUICK_ADD_PROJECT_KEY,
      serializeQuickAddProject(id),
    );
  } catch {
    // 保存できなくても操作は続ける
  }
}

/** inboxにタスクを追加したことを整理画面などへ知らせるイベント */
export const TASK_ADDED_EVENT = "focara:task-added";

export function QuickAdd({ onClose }: { onClose: () => void }) {
  const [value, setValue] = useState("");
  const [status, setStatus] = useState<Status>("typing");
  const [added, setAdded] = useState(0);
  const [toast, setToast] = useState<string | null>(null);
  const [list, setList] = useState<ProjectList>({ status: "loading" });
  // QuickAdd は操作で開くときだけ描画する(SSRされない)ので、初期値で読み込める
  const [projectId, setProjectId] = useState(loadLastProject);
  /** 一覧の読み込み中に保存を指示されたので、読み込み後に保存する */
  const [queued, setQueued] = useState(false);
  const [goneName, setGoneName] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** 読み込み中の一覧。失敗したら null になる */
  const listRequest = useRef<Promise<ProjectSummary[] | null>>(undefined);
  const mounted = useRef(true);
  /** 選択欄をキーボードで操作している */
  const selectByKey = useRef(false);

  useEffect(() => {
    mounted.current = true;
    inputRef.current?.focus();
    return () => {
      mounted.current = false;
      clearTimeout(toastTimer.current);
    };
  }, []);

  const applyProjects = useCallback((projects: ProjectSummary[]) => {
    setList({ status: "ready", projects });
    // 保存値は消さず、表示と送信だけ「なし」にする
    setProjectId((id) => resolveQuickAddProject(id, projects));
  }, []);

  const loadProjects = useCallback(() => {
    listRequest.current = fetchProjects().then(
      (projects) => {
        applyProjects(projects);
        return projects;
      },
      () => {
        setList({ status: "error" });
        return null;
      },
    );
  }, [applyProjects]);

  useEffect(() => {
    loadProjects();
  }, [loadProjects]);

  const submit = useCallback(async () => {
    const title = value.trim();
    if (!title || status === "saving" || queued) return;
    let projects = list.status === "ready" ? list.projects : null;
    // 前回のプロジェクトが付かないまま登録されないように、一覧を待つ。
    // 待っている間に閉じても、この処理は続けて保存する
    if (list.status === "loading") {
      setStatus("typing");
      setQueued(true);
      projects = (await listRequest.current) ?? null;
      setQueued(false);
      // 前回のプロジェクトを付けられないときは、再読み込みするか
      // なしで保存するかを選んでもらう(閉じた後は入力を失わないよう保存する)
      if (!projects && projectId != null && mounted.current) return;
    }
    const project = projects
      ? assignableProjects(projects).find((p) => p.id === projectId)
      : undefined;
    setStatus("saving");
    setToast(null);
    try {
      await apiFetch("/tasks", {
        method: "POST",
        body: { title, project_id: project?.id },
      });
      window.dispatchEvent(new Event(TASK_ADDED_EVENT));
    } catch (e) {
      // 開いている間にプロジェクトが完了・削除されると 422 になる
      if (project && e instanceof ApiError && e.status === 422) {
        const fresh = await fetchProjects().catch(() => null);
        if (fresh && resolveQuickAddProject(project.id, fresh) === null) {
          applyProjects(fresh);
          setGoneName(project.name);
          setStatus("gone");
          return;
        }
      }
      setStatus("error");
      return;
    }
    setValue("");
    setStatus("typing");
    setAdded((n) => n + 1);
    setToast(
      project ? `inboxに追加しました · ${project.name}` : "inboxに追加しました",
    );
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), TOAST_MS);
    inputRef.current?.focus();
  }, [value, status, queued, list, projectId, applyProjects]);

  const saving = status === "saving";
  const loading = list.status === "loading";
  const options =
    list.status === "ready" ? assignableProjects(list.projects) : [];
  const selected = options.find((p) => p.id === projectId);

  return (
    <div className={styles.root}>
      <div className={styles.backdrop} onClick={onClose} />
      <div
        className={styles.panel}
        role="dialog"
        aria-modal="true"
        aria-label="inboxに追加"
        onKeyDown={(e) => {
          if (e.key === "Escape" && !e.nativeEvent.isComposing) onClose();
        }}
      >
        <div className={styles.toast} data-show={toast ? "" : undefined}>
          <div role="status" className={styles.toastBody}>
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            >
              <path d="M5 12.5l4.5 4.5L19 7.5" />
            </svg>
            <span className={styles.toastText}>{toast}</span>
          </div>
        </div>
        <div className={styles.card}>
          <div className={styles.grabber} />
          <div className={styles.head}>
            <span className={styles.label}>inboxに追加</span>
            <span className={styles.esc}>Esc で閉じる</span>
          </div>
          <div className={styles.row}>
            <input
              ref={inputRef}
              className={styles.input}
              data-error={status === "error" ? "" : undefined}
              value={value}
              readOnly={saving || queued}
              placeholder="思いついたことを1行で"
              enterKeyHint="send"
              onChange={(e) => {
                setValue(e.target.value);
                if (status === "error") setStatus("typing");
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void submit();
                }
              }}
            />
            <button
              className={styles.send}
              aria-label={
                loading
                  ? "保存(プロジェクト一覧の読み込みを待っています)"
                  : "保存"
              }
              onClick={() => void submit()}
              style={{
                opacity: !loading && (value.trim() || saving) ? 1 : 0.35,
              }}
            >
              {saving || queued ? (
                <span>{saving ? "保存中" : "待機中"}</span>
              ) : (
                <svg
                  width="20"
                  height="20"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                >
                  <path d="M12 19V5M6 11l6-6 6 6" />
                </svg>
              )}
            </button>
          </div>
          <div className={styles.projectRow}>
            <label htmlFor="quick-add-project" className={styles.label}>
              プロジェクト
            </label>
            <div className={styles.selectWrap}>
              <select
                id="quick-add-project"
                className={styles.select}
                value={selected?.id ?? ""}
                disabled={list.status !== "ready" || saving}
                aria-busy={loading}
                aria-describedby="quick-add-project-note"
                title={selected?.name}
                data-empty={selected ? undefined : ""}
                data-error={status === "gone" ? "" : undefined}
                onKeyDown={() => {
                  selectByKey.current = true;
                }}
                onPointerDown={() => {
                  selectByKey.current = false;
                }}
                onChange={(e) => {
                  const id = parseQuickAddProject(e.target.value);
                  setProjectId(id);
                  saveLastProject(id);
                  if (status === "gone") setStatus("typing");
                  // キーボードでは矢印キーのたびに change が起きる環境があるので、
                  // フォーカスを移さない
                  if (!selectByKey.current) inputRef.current?.focus();
                }}
              >
                {list.status === "ready" ? (
                  <>
                    <option value="">なし</option>
                    {options.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </>
                ) : (
                  <option value="">
                    {loading
                      ? "読み込み中…"
                      : "なし(一覧を取得できませんでした)"}
                  </option>
                )}
              </select>
              <svg
                className={styles.chevron}
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M6 9l6 6 6-6" />
              </svg>
            </div>
          </div>
          <div
            id="quick-add-project-note"
            aria-live="polite"
            className={styles.note}
          >
            {loading && (
              <div className={styles.noteLoading}>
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
                プロジェクト一覧を読み込んでいます
              </div>
            )}
            {list.status === "error" && (
              <div className={styles.noteError}>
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
                  プロジェクト一覧を取得できませんでした。プロジェクトなしで追加できます。
                </span>
                <button
                  className={styles.reload}
                  onClick={() => {
                    setList({ status: "loading" });
                    loadProjects();
                    inputRef.current?.focus();
                  }}
                >
                  再読み込み
                </button>
              </div>
            )}
          </div>
          <div className={styles.foot}>
            {status === "gone" && !queued && (
              <>
                <span role="alert" className={styles.gone}>
                  「{goneName}
                  」は完了または削除されたため保存できませんでした。プロジェクトを「なし」に戻したので、このまま再試行するか選び直してください。
                </span>
                <button className={styles.retry} onClick={() => void submit()}>
                  再試行
                </button>
              </>
            )}
            {queued && (
              <span role="status" className={styles.sub}>
                プロジェクト一覧の読み込みが終わったら保存します…
              </span>
            )}
            {status === "error" && !queued && (
              <>
                <span role="alert" className={styles.error}>
                  保存できませんでした。入力内容は残っています。
                </span>
                <button className={styles.retry} onClick={() => void submit()}>
                  再試行
                </button>
              </>
            )}
            {saving && <span className={styles.sub}>保存しています…</span>}
            {status === "typing" && !queued && (
              <>
                <span className={styles.hint}>
                  Enter で保存 · 保存後もそのまま続けて入力できます
                </span>
                {added > 0 && (
                  <span className={styles.count}>
                    <span className={styles.mono}>{added}</span>件追加
                  </span>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
