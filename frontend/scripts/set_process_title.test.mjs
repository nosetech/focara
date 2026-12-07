import assert from "node:assert";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(
  new URL("./set_process_title.cjs", import.meta.url),
);

// Next.js と同じように後から代入しても、指定名が残るかを子プロセスで確認する
function titleAfterOverwrite(name) {
  const env = { ...process.env };
  delete env.NODE_OPTIONS;
  delete env.PROCESS_TITLE;
  if (name !== undefined) env.PROCESS_TITLE = name;
  const code =
    'process.title = "next-server (v0)"; process.stdout.write(process.title)';
  return execFileSync(process.execPath, ["--require", script, "-e", code], {
    env,
    encoding: "utf8",
  });
}

test("PROCESS_TITLE を固定し、後からの代入を無視する", () => {
  assert.strictEqual(titleAfterOverwrite("focara-frontend"), "focara-frontend");
});

test("空文字・未設定なら上書きしない", () => {
  assert.strictEqual(titleAfterOverwrite(""), "next-server (v0)");
  assert.strictEqual(titleAfterOverwrite(undefined), "next-server (v0)");
});

test("長い名前は 32 バイトに切り詰める(多バイト文字は途中で切らない)", () => {
  assert.strictEqual(titleAfterOverwrite("x".repeat(200)), "x".repeat(32));
  assert.strictEqual(titleAfterOverwrite("あ".repeat(20)), "あ".repeat(10));
});
