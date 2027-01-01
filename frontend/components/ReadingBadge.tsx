import { BOOK_ICON } from "./BookIcon";
import styles from "./ReadingBadge.module.css";

const ICON = (size: number, stroke: number, className?: string) => (
  <svg
    className={className}
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={stroke}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d={BOOK_ICON} />
  </svg>
);

/**
 * 読書の章タスクの印。card は実行画面の「いま着手」カード用の大きいピル型、
 * list は実行画面の一覧用、pill は整理画面用(デザインに合わせて線が少し太い)、
 * icon は狭い場所(週カレンダー)用のアイコンのみ表示。
 */
export function ReadingBadge({
  variant = "pill",
}: {
  variant?: "pill" | "list" | "card" | "icon";
}) {
  return variant === "icon" ? (
    <span
      className={styles.icon}
      role="img"
      aria-label="読書のタスク"
      title="読書のタスク"
    >
      {ICON(10, 2.4)}
    </span>
  ) : (
    <span
      className={variant === "card" ? styles.card : styles.pill}
      title="読書のタスク"
    >
      {ICON(10, variant === "pill" ? 2.2 : 2, styles.glyph)}
      読書
    </span>
  );
}
