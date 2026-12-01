import assert from "node:assert/strict";
import { test } from "node:test";
import { safeUrl } from "./markdown.ts";

test("http / https / mailto は許可する", () => {
  assert.equal(
    safeUrl("https://example.com/a?b=1"),
    "https://example.com/a?b=1",
  );
  assert.equal(safeUrl("http://example.com"), "http://example.com");
  assert.equal(safeUrl("mailto:a@example.com"), "mailto:a@example.com");
});

test("スキームなしの相対・アンカーは許可する", () => {
  assert.equal(safeUrl("#top"), "#top");
  assert.equal(safeUrl("/path/x"), "/path/x");
});

test("javascript: / data: / vbscript: は拒否する(大文字・空白混じり含む)", () => {
  assert.equal(safeUrl("javascript:alert(1)"), "");
  assert.equal(safeUrl("JavaScript:alert(1)"), "");
  assert.equal(safeUrl("  java\tscript:alert(1)"), "");
  assert.equal(safeUrl("data:text/html,<script>1</script>"), "");
  assert.equal(safeUrl("vbscript:x"), "");
});

test("プロトコル相対URLは拒否する", () => {
  assert.equal(safeUrl("//evil.example.com"), "");
});
