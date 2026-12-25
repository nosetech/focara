"use client";

import { useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { useOrganize } from "./OrganizeContext";
import {
  TaskDetail,
  type AiPending,
  type HabitSource,
  type ListValues,
} from "./TaskDetail";
import styles from "./OrganizeShell.module.css";

const DESKTOP_QUERY = "(min-width: 900px)";

function subscribe(onChange: () => void) {
  const mq = window.matchMedia(DESKTOP_QUERY);
  mq.addEventListener("change", onChange);
  return () => mq.removeEventListener("change", onChange);
}

/** 整理画面シェルのブレークポイント(900px)でデスクトップ幅かを返す。 */
export function useIsDesktop() {
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(DESKTOP_QUERY).matches,
    () => false,
  );
}

/**
 * 選択中のタスクの詳細を出す。デスクトップは右ペイン(panel)、モバイルは画面下のシート。
 * `showEmpty` のときは未選択でも右ペインに案内を出す(一覧画面)。
 */
export function TaskDetailHost({
  taskId,
  onClose,
  onSaved,
  showEmpty = false,
  sheetOpen = true,
  onMakeHabit,
  aiPending,
  listValues,
  onOpenBook,
}: {
  taskId: number | null;
  onClose: () => void;
  /** 詳細の保存が終わったとき。一覧を取り直す(閉じなくても最新にするため) */
  onSaved?: () => void;
  showEmpty?: boolean;
  /** モバイルのシートを開くか。キーボード操作で常に選択中になる画面は、タップするまで閉じておく */
  sheetOpen?: boolean;
  /** 渡すと、inbox のタスクの詳細に「習慣にする」を出す */
  onMakeHabit?: (src: HabitSource) => void;
  /** 渡すと、詳細の先頭に「AIが登録したタスク(未確認)」の案内と承認ボタンを出す */
  aiPending?: AiPending;
  /** 一覧側で行内編集する画面の現在値(詳細の表示を合わせる) */
  listValues?: ListValues;
  /** 読書の子の「本を開く」。省略時は読書画面へ移動する */
  onOpenBook?: (bookId: number) => void;
}) {
  const { panelEl } = useOrganize();
  const desktop = useIsDesktop();

  const detail =
    taskId != null ? (
      <TaskDetail
        key={taskId}
        variant={desktop ? "panel" : "sheet"}
        taskId={taskId}
        onClose={onClose}
        onSaved={onSaved}
        onMakeHabit={onMakeHabit}
        aiPending={aiPending}
        listValues={listValues}
        onOpenBook={onOpenBook}
      />
    ) : null;

  if (!desktop) return sheetOpen ? detail : null;
  if (!panelEl) return null;
  const content =
    detail ??
    (showEmpty ? (
      <div className={styles.panelEmpty}>
        行を選択すると
        <br />
        ここに詳細が表示されます
      </div>
    ) : null);
  return content && createPortal(content, panelEl);
}
