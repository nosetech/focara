// `node --require` で事前読み込みし、`ps` 上のプロセス名を PROCESS_TITLE にする(空・未設定なら何もしない)。
// Next.js が起動後に process.title へ代入しても戻らないよう、setter を無効化する。
//
// macOS では process.title が起動時の argv の領域に書かれる。収まらないと `ps` に環境変数
// (secrets)が表示されるため、名前は MAX_BYTES で切り詰め、起動側も argv を短くしないこと
// (`node server.js` のような起動では、このスクリプトを NODE_OPTIONS ではなく引数 --require で渡す)。
const MAX_BYTES = 32;

let title = "";
for (const char of process.env.PROCESS_TITLE ?? "") {
  if (Buffer.byteLength(title + char) > MAX_BYTES) break;
  title += char;
}

if (title) {
  process.title = title;
  Object.defineProperty(process, "title", {
    get: () => title,
    set: () => {},
    enumerable: true,
    configurable: true,
  });
}
