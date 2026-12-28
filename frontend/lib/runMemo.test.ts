import assert from "node:assert/strict";
import test from "node:test";
import {
  createMemoSaver,
  keyboardInset,
  memoStatusLabel,
  readRangeText,
  type MemoStatus,
} from "./runMemo.ts";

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

function setup(draft?: string) {
  const sent: string[] = [];
  const statuses: MemoStatus[] = [];
  const state = { fail: false, onPut: () => {} };
  const saver = createMemoSaver({
    initial: "",
    draft,
    put: async (text) => {
      sent.push(text);
      state.onPut();
      if (state.fail) throw new Error("fail");
    },
    onStatus: (s) => statuses.push(s),
  });
  return { saver, sent, statuses, state };
}

test("変更がなければ送らない", async () => {
  const { saver, sent } = setup();
  assert.equal(await saver.flush(), true);
  assert.deepEqual(sent, []);
});

test("保存中に進んだ入力も flush で送る", async () => {
  const { saver, sent, state } = setup();
  saver.edit("a");
  state.onPut = () => {
    state.onPut = () => {};
    saver.edit("ab");
  };
  assert.equal(await saver.flush(), true);
  assert.deepEqual(sent, ["a", "ab"]);
});

test("失敗した入力は残り、再試行で送る", async () => {
  const { saver, sent, statuses, state } = setup();
  state.fail = true;
  saver.edit("a");
  assert.equal(await saver.flush(), false);
  assert.equal(statuses.at(-1), "error");
  // 別の場所の内容で上書きしない
  assert.equal(saver.sync("他"), null);
  assert.equal(saver.value(), "a");
  state.fail = false;
  assert.equal(await saver.save(), true);
  assert.deepEqual(sent, ["a", "a"]);
  assert.equal(statuses.at(-1), "saved");
});

test("残っていた下書きは未保存として扱う", async () => {
  const { saver, sent } = setup("下書き");
  assert.equal(saver.value(), "下書き");
  assert.equal(await saver.flush(), true);
  assert.deepEqual(sent, ["下書き"]);
});
