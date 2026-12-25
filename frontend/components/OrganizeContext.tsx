"use client";

import { createContext, useContext } from "react";
import type { OrganizeFilters } from "@/lib/inbox";
import type { ToastMessage } from "./Toast";

export interface OrganizeProject {
  id: number;
  name: string;
  completed_at?: string | null;
}

export interface ScreenBack {
  title: string;
  label: string;
  onBack: () => void;
}

/** 整理画面の共通シェルが持つ状態(絞り込み・プロジェクト・詳細パネル・トースト)を各画面へ渡す。 */
export interface OrganizeContextValue {
  filters: OrganizeFilters;
  clearFilters: () => void;
  projects: OrganizeProject[];
  refreshProjects: () => void;
  /** プロジェクト画面で完了済みも表示するか(既定は未完了のみ) */
  showCompleted: boolean;
  /** 習慣ページで終了した習慣も表示するか(既定は終了していないものだけ) */
  showEndedHabits: boolean;
  setShowEndedHabits: (v: boolean) => void;
  /** 終了した習慣の数(習慣ページの空状態の案内に使う) */
  endedHabitCount: number;
  /** 詳細パネルの描画先。デスクトップのみ存在する */
  panelEl: HTMLElement | null;
  /** 見出し下のツールバーの描画先。画面固有の操作(休日の年切替など)を置く */
  toolbarEl: HTMLElement | null;
  /** 見出し行の右端の描画先。画面の主な追加操作(プロジェクトを追加など)を置く */
  actionEl: HTMLElement | null;
  /** 見出しの補足を画面側から差し替える(null で既定に戻す) */
  setScreenSub: (sub: string | null) => void;
  /** 見出しを差し替えて戻るボタンを出す(モバイルの詳細の階層。null で既定に戻す) */
  setScreenBack: (back: ScreenBack | null) => void;
  /** 詳細パネルの幅の下限(px)。幅の要るシートを出す画面が指定する(0 で解除) */
  setPanelMinWidth: (width: number) => void;
  /** 日付ナビで選んでいる日。ハイドレーション後に今日が入るまでは null(読み込み中として扱う) */
  date: Date | null;
  setDate: (date: Date) => void;
  refreshCounts: () => void;
  showToast: (toast: ToastMessage) => void;
  openQuickAdd: () => void;
}

export const OrganizeContext = createContext<OrganizeContextValue | null>(null);

export function useOrganize(): OrganizeContextValue {
  const ctx = useContext(OrganizeContext);
  if (!ctx) throw new Error("OrganizeShell の外では使えません");
  return ctx;
}
