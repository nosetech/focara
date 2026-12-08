// `node --require` で事前読み込みし、`ps` 上のプロセス名を PROCESS_TITLE にする(空・未設定なら何もしない)。
// Next.js が起動後に process.title へ代入しても戻らないよう、setter を無効化する。
//
// macOS では process.title が起動時の argv の領域に書かれる。収まらないと `ps` に環境変数
// (secrets)が表示されるため、名前は MAX_BYTES で切り詰め、起動側も argv を短くしないこと
// (`node server.js` のような起動では、このスクリプトを NODE_OPTIONS ではなく引数 --require で渡す)。
// NODE_OPTIONS 経由では npm 本体にも読み込まれる。npm は argv が短いので改名しない。
// PROCESS_TITLE_SUFFIX(動作確認用の -dev)は切り詰めても残す。
const MAX_BYTES = 32;

function truncate(text, maxBytes) {
  let result = "";
  for (const char of text) {
    if (Buffer.byteLength(result + char) > maxBytes) break;
    result += char;
  }
  return result;
}

const isNpm = /[\\/](npm|npx)(-cli\.js)?$/.test(process.argv[1] ?? "");
const name = process.env.PROCESS_TITLE ?? "";
const suffix = process.env.PROCESS_TITLE_SUFFIX ?? "";
const title =
  name && !isNpm
    ? truncate(name, MAX_BYTES - Buffer.byteLength(suffix)) + suffix
    : "";

if (title) {
  process.title = title;
  Object.defineProperty(process, "title", {
    get: () => title,
    set: () => {},
    enumerable: true,
    configurable: true,
  });
}
