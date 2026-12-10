import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  parseQuickAddProject,
  resolveQuickAddProject,
  serializeQuickAddProject,
} from "./quickAdd.ts";

describe("parseQuickAddProject", () => {
  it("保存したIDと「なし」を復元する", () => {
    assert.equal(parseQuickAddProject(serializeQuickAddProject(12)), 12);
    assert.equal(parseQuickAddProject(serializeQuickAddProject(null)), null);
  });

  it("未保存・壊れた値は「なし」にする", () => {
    for (const raw of [null, "", "abc", "0", "-1", "1.5", "1e3", " 3"])
      assert.equal(parseQuickAddProject(raw), null);
    assert.equal(parseQuickAddProject("9".repeat(30)), null);
  });
});

describe("resolveQuickAddProject", () => {
  const projects = [
    { id: 1, completed_at: null },
    { id: 2, completed_at: "2026-10-01T00:00:00Z" },
  ];

  it("未完了のプロジェクトはそのまま選ぶ", () => {
    assert.equal(resolveQuickAddProject(1, projects), 1);
  });

  it("完了済み・削除済み・未選択は「なし」にする", () => {
    assert.equal(resolveQuickAddProject(2, projects), null);
    assert.equal(resolveQuickAddProject(3, projects), null);
    assert.equal(resolveQuickAddProject(null, projects), null);
  });
});
