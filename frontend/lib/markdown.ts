/** メモのMarkdown表示で許可するリンクのスキーム。 */
const ALLOWED_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

/**
 * リンクのURLを検査する。http / https / mailto と、同一ページ内・相対パスのみ許可し、
 * それ以外(javascript: / data: など)は空文字を返す(react-markdown の urlTransform 用)。
 */
export function safeUrl(url: string): string {
  const trimmed = url.trim();
  // 制御文字・空白を除いたうえでスキームを判定する(`java\tscript:` 等の回避対策)
  const compact = trimmed.replace(/[\u0000- \u007f]/g, "");
  // プロトコル相対(//host)は外部サイトを指すため拒否する
  if (compact.startsWith("//")) return "";
  const m = /^([a-zA-Z][a-zA-Z0-9+.-]*:)/.exec(compact);
  if (!m) return trimmed; // スキームなし(相対・#アンカー)
  return ALLOWED_PROTOCOLS.has(m[1].toLowerCase()) ? trimmed : "";
}
