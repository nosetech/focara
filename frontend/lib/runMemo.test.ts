import assert from "node:assert/strict";
import test from "node:test";
import { keyboardInset, memoStatusLabel, readRangeText } from "./runMemo.ts";

test("未入力のときは自動保存の案内を出す", () => {
  assert.equal(memoStatusLabel("idle", "  \n"), "自動で保存されます");
  assert.equal(memoStatusLabel("idle", "学び"), "保存済み");
  assert.equal(memoStatusLabel("editing", ""), "入力中");
  assert.equal(memoStatusLabel("error", "学び"), "保存できませんでした");
});

test("読むページ範囲とページ数を出す", () => {
  assert.equal(readRangeText(12, 38), "p.12–38（27ページ）");
  assert.equal(readRangeText(5, 5), "p.5–5（1ページ）");
  assert.equal(readRangeText(12, null), "ページ未設定");
  assert.equal(readRangeText(null, null), "ページ未設定");
});

test("キーボードが覆っている高さだけを返す", () => {
  assert.equal(keyboardInset(844, 508, 0), 336);
  assert.equal(keyboardInset(844, 508, 100), 236);
  // アドレスバーの伸縮程度の差は無視する
  assert.equal(keyboardInset(844, 784, 0), 0);
});
