import assert from "node:assert/strict";
import { test } from "node:test";
import { deriveDraft, newBookDraft } from "./reading.ts";
import {
  MAX_IMAGE_BYTES,
  applySearchResult,
  applyTocResult,
  capImages,
  elapsedText,
  failText,
  imageError,
  jobQuery,
  photoState,
  searchState,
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
  assert.equal(photoState(Array(13).fill(""), false).blocked, true);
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
  assert.match(
    failText("TocNotFoundError: x").title,
    /本の情報が読み取れません/,
  );
  assert.match(
    failText("TocNotFoundError: x", true).title,
    /目次が見つかりません/,
  );
  assert.match(failText(null).title, /うまく処理できません/);
});

test("elapsedText", () => {
  const at = "2026-01-01T00:00:00Z";
  assert.equal(elapsedText(at, Date.parse(at) + 75_000), "1:15");
  assert.equal(elapsedText(null, 0), "0:00");
});

test("searchState: 書名が空なら押せない", () => {
  assert.equal(searchState("  ", false).blocked, true);
  assert.equal(searchState("本", false).blocked, false);
  assert.match(searchState("本", true).reason, /置き換わります/);
});

test("jobQuery: 検索のジョブだけ入力を返す", () => {
  const job = {
    id: 1,
    status: "succeeded" as const,
    result: null,
    error: null,
    started_at: null,
  };
  assert.equal(jobQuery(job), null);
  assert.equal(jobQuery({ ...job, params: {} }), null);
  assert.deepEqual(
    jobQuery({
      ...job,
      params: { query: { title: "本", author: null, isbn: null } },
    }),
    { title: "本", author: "", isbn: "" },
  );
});

test("applySearchResult: 書名・著者は検索条件から。別の本の著者は残さない", () => {
  const result = {
    total_pages: 100,
    chapters: [{ title: "一", page_start: 1 }],
    sources: ["https://example.com"],
    warnings: [],
  };
  const old = { ...newBookDraft(), title: "前の本", author: "前の著者" };
  const next = applySearchResult(old, result, {
    title: "次の本",
    author: "",
    isbn: "",
  });
  assert.equal(next.title, "次の本");
  assert.equal(next.author, "");
  assert.equal(next.total, "100");
  assert.equal(
    applySearchResult(old, result, {
      title: "前の本",
      author: "",
      isbn: "",
    }).author,
    "前の著者",
  );
  assert.equal(
    applySearchResult({ ...old, title: "" }, result, {
      title: "次の本",
      author: "",
      isbn: "",
    }).author,
    "前の著者",
  );
});

test("failText: 検索は写真の文言を出さない", () => {
  for (const e of ["AITimeoutError: x", "TocNotFoundError: x"]) {
    assert.match(failText(e).text, /写真|写っている/);
    assert.doesNotMatch(failText(e, true).text, /写真|写っている/);
  }
});

test("applyTocResult: 節があればセクションごと。章の開始がなければ最初の節を使う", () => {
  const draft = applyTocResult(
    { ...newBookDraft(), title: "本", total: "100" },
    {
      total_pages: null,
      chapters: [
        {
          title: "一",
          page_start: null,
          sections: [
            { title: "1.1", page_start: 5 },
            { title: "1.2", page_start: 20 },
          ],
        },
        { title: "付録", page_start: 90, sections: [] },
      ],
      sources: [],
      warnings: [],
    },
  );
  assert.equal(draft.unit, "section");
  assert.deepEqual(
    deriveDraft(draft).rows.map((r) => [r.draft.title, r.start, r.end]),
    [
      ["1.1", 5, 19],
      ["1.2", 20, 89],
      ["付録", 90, 100],
    ],
  );
  const keys = draft.chapters.flatMap((c) => [
    c.key,
    ...(c.sections ?? []).map((s) => s.key),
  ]);
  assert.equal(new Set(keys).size, keys.length);
  assert.ok(draft.nextKey > Math.max(...keys));
});

const bookResult = (
  title: string | null,
  author: string | null,
  chapters = [{ title: "一", page_start: 1 }],
) => ({
  title,
  author,
  total_pages: null,
  chapters,
  sources: [],
  warnings: [],
});

test("applyTocResult: 書名・著者を入れ、次の読み取りで置き換える", () => {
  const first = applyTocResult(newBookDraft(), bookResult("本", "著"));
  assert.deepEqual([first.title, first.author], ["本", "著"]);
  const second = applyTocResult(first, bookResult("別の本", null));
  assert.deepEqual([second.title, second.author], ["別の本", ""]);
});

test("applyTocResult: 手で入力した書名・著者は上書きしない", () => {
  const typed = { ...newBookDraft(), title: "手入力", author: "自分" };
  const draft = applyTocResult(typed, bookResult("本", "著"));
  assert.deepEqual([draft.title, draft.author], ["手入力", "自分"]);
  // 読み取った値を直した場合も、次の読み取りで戻さない
  const edited = {
    ...applyTocResult(newBookDraft(), bookResult("本", "著")),
    title: "直した",
  };
  assert.equal(applyTocResult(edited, bookResult("本", "著")).title, "直した");
});

test("applyTocResult: 章が読めなければ、入力済みの章を消さない", () => {
  const before = applyTocResult(newBookDraft(), bookResult(null, null));
  const after = applyTocResult(before, bookResult("本", null, []));
  assert.equal(after.title, "本");
  assert.deepEqual(after.chapters, before.chapters);
  assert.equal(after.nextKey, before.nextKey);
});

test("capImages: 12枚を超える分は足さず、知らせる", () => {
  assert.equal(capImages(10, ["a", "b"]).message, "");
  const over = capImages(10, ["a", "b", "c"]);
  assert.deepEqual(over.added, ["a", "b"]);
  assert.match(over.message, /1枚は追加していません/);
});

test("applyTocResult: 章が読めなければ、前に読んだ総ページ数も残す", () => {
  const before = applyTocResult(newBookDraft(), {
    ...bookResult(null, null),
    total_pages: 240,
  });
  const after = applyTocResult(before, bookResult("本", null, []));
  assert.deepEqual([after.total, after.aiTotal], ["240", "240"]);
});

test("applySearchResult: 写真で読んだ扱いを解除する", () => {
  const read = applyTocResult(newBookDraft(), bookResult("本", "著"));
  const searched = applySearchResult(read, bookResult(null, null), {
    title: "本",
    author: "著",
    isbn: "",
  });
  assert.deepEqual(
    [searched.aiTitle, searched.aiAuthor],
    [undefined, undefined],
  );
});
