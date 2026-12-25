import assert from "node:assert/strict";
import { test } from "node:test";
import { deriveDraft, newBookDraft } from "./reading.ts";
import {
  MAX_IMAGE_BYTES,
  applyTocResult,
  elapsedText,
  failText,
  imageError,
  photoState,
} from "./tocImport.ts";

test("imageError: 形式とサイズ", () => {
  const file = (name: string, type: string, size = 100) => ({
    name,
    type,
    size,
  });
  assert.equal(imageError(file("a.jpg", "image/jpeg")), "");
  assert.equal(imageError(file("a.PNG", "")), "");
  assert.match(imageError(file("a.heic", "image/heic")), /この形式/);
  assert.match(
    imageError(file("a.png", "image/png", MAX_IMAGE_BYTES + 1)),
    /10MBを超え/,
  );
});

test("photoState: 選択前・エラーあり・枚数超過は押せない", () => {
  assert.equal(photoState([], false).blocked, true);
  assert.equal(photoState(["", "x"], false).blocked, true);
  assert.equal(photoState(Array(11).fill(""), false).blocked, true);
  assert.deepEqual(photoState(["", ""], false), {
    blocked: false,
    reason: "2枚を読み取ります",
  });
});

test("applyTocResult: 章を置き換え、書名は残す。分からない値は空", () => {
  const draft = applyTocResult(
    { ...newBookDraft(), title: "本", total: "200" },
    {
      total_pages: null,
      chapters: [
        { title: "一", page_start: 1 },
        { title: "二", page_start: null },
        { title: "三", page_start: 50 },
      ],
      sources: [],
      warnings: [],
    },
  );
  assert.equal(draft.title, "本");
  assert.equal(draft.total, "200");
  assert.deepEqual(
    draft.chapters.map((c) => [c.title, c.start, c.endAuto]),
    [
      ["一", "1", true],
      ["二", "", true],
      ["三", "50", true],
    ],
  );
  assert.equal(new Set(draft.chapters.map((c) => c.key)).size, 3);
  assert.ok(draft.nextKey > Math.max(...draft.chapters.map((c) => c.key)));
  assert.equal(deriveDraft(draft).reason, "");
});

test("applyTocResult: 前の読み取りの総ページ数は引き継がない", () => {
  const result = (total_pages: number | null) => ({
    total_pages,
    chapters: [{ title: "一", page_start: 1 }],
    sources: [],
    warnings: [],
  });
  const first = applyTocResult(newBookDraft(), result(200));
  assert.equal(first.total, "200");
  assert.equal(applyTocResult(first, result(null)).total, "");
  assert.equal(
    applyTocResult({ ...first, total: "180" }, result(null)).total,
    "180",
  );
});

test("failText: 種類ごとの表示", () => {
  assert.match(failText("AIRateLimitError: x").title, /利用上限/);
  assert.match(failText("AITimeoutError: x").title, /時間内/);
  assert.match(failText("TocNotFoundError: x").title, /目次が見つかりません/);
  assert.match(failText(null).title, /うまく処理できません/);
});

test("elapsedText", () => {
  const at = "2026-01-01T00:00:00Z";
  assert.equal(elapsedText(at, Date.parse(at) + 75_000), "1:15");
  assert.equal(elapsedText(null, 0), "0:00");
});
