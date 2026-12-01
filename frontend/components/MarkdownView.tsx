"use client";

import type { ComponentProps } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { safeUrl } from "@/lib/markdown";
import styles from "./MarkdownView.module.css";

const REMARK_PLUGINS = [remarkGfm];
// 画像はメモの対象外。生HTMLは rehype-raw を使わないため解釈されず文字として表示される
const DISALLOWED = ["img"];

const components: Components = {
  a: ({ href, children }) => (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  ),
  // GFMのチェックリスト(表示専用)。デザインの md-cb に合わせた印にする
  input: ({ checked, type }: ComponentProps<"input">) =>
    type === "checkbox" ? (
      <span
        className={styles.cb}
        data-on={checked ? "" : undefined}
        role="img"
        aria-label={checked ? "完了" : "未完了"}
      >
        {checked && (
          <svg
            width="10"
            height="10"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="3.2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M5 12.5l4.5 4.5L19 7.5" />
          </svg>
        )}
      </span>
    ) : null,
  // コード・表は枠内だけ横スクロールさせる(キーボードでもスクロールできるよう tabIndex)
  pre: ({ children }) => <pre tabIndex={0}>{children}</pre>,
  table: ({ children }) => (
    <div className={styles.tableWrap} tabIndex={0}>
      <table>{children}</table>
    </div>
  ),
};

/**
 * メモ(Markdown文字列)の表示用。生HTMLは解釈せず、リンクは http / https / mailto のみ。
 * 文字サイズ・行間・色は親から継承する。
 */
export function MarkdownView({ source }: { source: string }) {
  return (
    <div className={styles.md}>
      <ReactMarkdown
        remarkPlugins={REMARK_PLUGINS}
        components={components}
        urlTransform={safeUrl}
        disallowedElements={DISALLOWED}
        unwrapDisallowed
      >
        {source}
      </ReactMarkdown>
    </div>
  );
}
