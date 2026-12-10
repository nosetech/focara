import { assignableProjects } from "./projects.ts";

/** クイック追加で前回選んだプロジェクトを覚える localStorage のキー */
export const QUICK_ADD_PROJECT_KEY = "focara:quickAddProject";

/** 保存値(文字列)を検証してプロジェクトIDを返す。「なし」・未保存・壊れた値は null。 */
export function parseQuickAddProject(raw: string | null): number | null {
  if (raw == null || !/^[1-9]\d*$/.test(raw)) return null;
  const id = Number(raw);
  return Number.isSafeInteger(id) ? id : null;
}

export function serializeQuickAddProject(id: number | null): string {
  return id == null ? "none" : String(id);
}

/** 選択中のIDが今も割り当て先に選べるならそのまま返す。削除・完了済みなら null(なし)。 */
export function resolveQuickAddProject(
  id: number | null,
  projects: readonly { id: number; completed_at?: string | null }[],
): number | null {
  return assignableProjects(projects).some((p) => p.id === id) ? id : null;
}
