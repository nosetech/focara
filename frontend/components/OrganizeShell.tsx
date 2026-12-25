"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { apiFetch } from "@/lib/api";
import { DEFAULT_FILTERS, effectiveFilters } from "@/lib/inbox";
import {
  ORGANIZE_GROUPS,
  ORGANIZE_ICONS,
  ORGANIZE_SCREENS,
  addDays,
  countTasks,
  dateNavLabel,
  hasDateNav,
  isListScreen,
  screenSub,
  type OrganizeCounts,
  type OrganizeScreenKey,
} from "@/lib/organize";
import type { Book } from "@/lib/reading";
import { assignableProjects } from "@/lib/projects";
import {
  OrganizeContext,
  type OrganizeProject,
  type ScreenBack,
} from "./OrganizeContext";
import { ThemeIconButton } from "./ThemeIconButton";
import { Toast, type ToastMessage } from "./Toast";
import { Brand } from "./Brand";
import { DetailResizeHandle } from "./DetailResizeHandle";
import { SidebarToggle } from "./SidebarToggle";
import { useDetailWidth } from "./useDetailWidth";
import { useSidebarCollapse } from "./useSidebarCollapse";
import { shortcutKeyFor } from "@/lib/shortcuts";
import styles from "./OrganizeShell.module.css";

const KEYS = [
  { k: "J / K", l: "移動" },
  { k: "X", l: "選択" },
  { k: "1", l: "次にやる" },
  { k: "2", l: "いつか" },
  { k: "3", l: "条件待ち" },
  { k: "4", l: "習慣にする" },
  { k: "N", l: "inboxに追加" },
  { k: "Esc", l: "選択解除" },
];

const STATUS_OPTIONS = [
  { v: "inbox", l: "未整理" },
  { v: "next", l: "次にやる" },
  { v: "waiting", l: "条件待ち" },
  { v: "someday", l: "いつか" },
];

const PRIORITY_OPTIONS = ["高", "中", "低"];

const SORT_OPTIONS = [
  { v: "default", l: "並び順: 追加順" },
  { v: "pri", l: "優先度順" },
  { v: "est", l: "見積もりが短い順" },
  { v: "project", l: "プロジェクト順" },
];

const ESTIMATE_SORT_OPTIONS = SORT_OPTIONS.flatMap((o) =>
  o.v === "est"
    ? [
        { ...o, l: "見積順" },
        { v: "due", l: "期限順" },
      ]
    : [o],
);

const TOAST_MS = 4000;
const PANEL_DEFAULT_WIDTH = 400;

const chevron = (d: string) => (
  <svg
    width="16"
    height="16"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
  >
    <path d={d} />
  </svg>
);

/** 整理画面群の共通レイアウト(ナビ・見出し・ツールバー・本文・詳細パネル)。 */
export function OrganizeShell({
  children,
  onQuickAdd,
}: {
  children: ReactNode;
  onQuickAdd: () => void;
}) {
  const pathname = usePathname();
  const current = ORGANIZE_SCREENS.find(
    (s) => pathname === `/organize/${s.key}`,
  );
  const screen: OrganizeScreenKey = current?.key ?? "inbox";

  const [navOpen, setNavOpen] = useState(false);
  const side = useSidebarCollapse();
  const panelWidth = useDetailWidth(PANEL_DEFAULT_WIDTH);
  // 今日の日付はハイドレーション後に決める(静的生成したHTMLの日付とずれて不一致にならないように)
  const [date, setDate] = useState<Date | null>(null);
  useEffect(() => setDate(new Date()), []);
  const [counts, setCounts] = useState<OrganizeCounts | null>(null);
  const [projects, setProjects] = useState<OrganizeProject[]>([]);
  const [filters, setFilters] = useState(DEFAULT_FILTERS);
  const [showCompleted, setShowCompleted] = useState(false);
  const [showEndedHabits, setShowEndedHabits] = useState(false);
  const [panelEl, setPanelEl] = useState<HTMLElement | null>(null);
  const [toolbarEl, setToolbarEl] = useState<HTMLElement | null>(null);
  const [actionEl, setActionEl] = useState<HTMLElement | null>(null);
  const [subOverride, setSubOverride] = useState<string | null>(null);
  const [screenBack, setScreenBack] = useState<ScreenBack | null>(null);
  const [panelMinWidth, setPanelMinWidth] = useState(0);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const showToast = useCallback((next: ToastMessage) => {
    clearTimeout(toastTimer.current);
    setToast(next);
    toastTimer.current = setTimeout(() => setToast(null), TOAST_MS);
  }, []);
  useEffect(() => () => clearTimeout(toastTimer.current), []);

  const refreshCounts = useCallback(() => {
    Promise.all([
      apiFetch<Parameters<typeof countTasks>[0]>("/tasks"),
      apiFetch<{ active: boolean; ended: boolean }[]>("/habits"),
      // バッジ用。取れなくても他の件数は出す
      apiFetch<{ unreviewed_count: number }>("/ai/registrations/count")
        .then((c) => c.unreviewed_count)
        .catch(() => 0),
      apiFetch<Book[]>("/books").catch(() => []),
    ])
      .then(([tasks, habits, aiUnreviewed, books]) =>
        setCounts(countTasks(tasks, habits, aiUnreviewed, books)),
      )
      .catch(() => {});
  }, []);

  const refreshProjects = useCallback(() => {
    apiFetch<OrganizeProject[]>("/projects")
      .then(setProjects)
      .catch(() => {});
  }, []);

  useEffect(() => {
    refreshCounts();
    refreshProjects();
  }, [pathname, refreshCounts, refreshProjects]);

  // ナビを開いたまま画面を移動したら閉じる(モバイル)
  useEffect(() => setNavOpen(false), [pathname]);

  const step = screen === "week" ? 7 : 1;
  const activeFilters = effectiveFilters(screen, filters);
  const hasFilter =
    JSON.stringify(activeFilters) !== JSON.stringify(DEFAULT_FILTERS);
  const list = isListScreen(screen);
  const estimate = screen === "estimate";
  const sub = subOverride ?? screenSub(screen, counts, date, showEndedHabits);

  const select = (
    key: keyof typeof filters,
    label: string,
    options: { v: string; l: string }[],
  ) => (
    <select
      key={key}
      className={styles.filter}
      value={filters[key]}
      aria-label={label}
      data-active={
        filters[key] !== "" && filters[key] !== "default" ? "" : undefined
      }
      // 見積・優先度は選択欄が省略表示になることがあるので、全文をツールチップで出す
      title={
        estimate ? options.find((o) => o.v === filters[key])?.l : undefined
      }
      onChange={(e) => setFilters({ ...filters, [key]: e.target.value })}
    >
      {options.map((o) => (
        <option key={o.v} value={o.v}>
          {o.l}
        </option>
      ))}
    </select>
  );

  const countOf = (key: OrganizeScreenKey) => {
    if (
      !counts ||
      key === "projects" ||
      key === "day" ||
      key === "week" ||
      key === "holidays"
    )
      return "";
    return counts[key] || "";
  };

  return (
    <div className={styles.shell}>
      <header className={styles.header}>
        <button
          className={styles.menuButton}
          aria-label="メニュー"
          onClick={() => setNavOpen(true)}
        >
          <svg
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
          >
            <path d="M4 7h16M4 12h16M4 17h16" />
          </svg>
        </button>
        <Brand
          className={styles.brand}
          versionClassName={styles.brandVersion}
        />
        <div className={styles.headSpacer} />
        <ThemeIconButton />
      </header>

      <div className={styles.body}>
        {navOpen && (
          <div className={styles.backdrop} onClick={() => setNavOpen(false)} />
        )}

        <div
          className={styles.navSlot}
          data-collapsed={side.collapsed ? "" : undefined}
        >
          <nav
            className={styles.nav}
            data-open={navOpen ? "" : undefined}
            data-icon-only={side.iconOnly ? "" : undefined}
            data-peek={side.peek ? "" : undefined}
            aria-label="メインナビゲーション"
            onMouseEnter={side.collapsed ? side.onEnter : undefined}
            onMouseLeave={side.collapsed ? side.onLeave : undefined}
          >
            <Link
              href="/"
              className={styles.navLink}
              title="実行画面"
              aria-keyshortcuts={shortcutKeyFor("/")}
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
              >
                <path d="M7 5l11 7-11 7z" />
              </svg>
              <span className={`${styles.label} ${styles.labelGrow}`}>
                実行画面
              </span>
              <kbd
                className={`${styles.kbd} ${styles.label}`}
                aria-hidden="true"
              >
                {shortcutKeyFor("/")}
              </kbd>
              <span
                className={`${styles.countSlot} ${styles.label}`}
                aria-hidden="true"
              />
            </Link>
            <button
              className={styles.addButton}
              onClick={onQuickAdd}
              title="inboxに追加(N)"
              aria-label="inboxに追加"
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
              >
                <path d="M12 5v14M5 12h14" />
              </svg>
              <span className={`${styles.label} ${styles.labelGrow}`}>
                inboxに追加
              </span>
              <kbd className={`${styles.kbd} ${styles.label}`}>N</kbd>
              <span
                className={`${styles.countSlot} ${styles.label}`}
                aria-hidden="true"
              />
            </button>
            {ORGANIZE_GROUPS.map((g) => (
              <div key={g.label} className={styles.group}>
                <div className={styles.groupLabel}>{g.label}</div>
                <div className={styles.groupRule} aria-hidden="true" />
                {g.screens.map((s) => {
                  const count = countOf(s.key);
                  const keyHint = shortcutKeyFor(`/organize/${s.key}`);
                  return (
                    <Link
                      key={s.key}
                      href={`/organize/${s.key}`}
                      className={styles.navItem}
                      title={s.label}
                      aria-label={count ? `${s.label}(${count}件)` : undefined}
                      aria-current={screen === s.key ? "page" : undefined}
                      aria-keyshortcuts={keyHint}
                    >
                      <svg
                        className={styles.navIcon}
                        width="16"
                        height="16"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.7"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <path d={ORGANIZE_ICONS[s.key]} />
                      </svg>
                      <span className={`${styles.label} ${styles.labelGrow}`}>
                        {s.label}
                      </span>
                      {keyHint ? (
                        <kbd
                          className={`${styles.kbd} ${styles.label}`}
                          aria-hidden="true"
                        >
                          {keyHint}
                        </kbd>
                      ) : (
                        <span
                          className={`${styles.keySlot} ${styles.label}`}
                          aria-hidden="true"
                        />
                      )}
                      <span
                        className={`${styles.count} ${styles.label}`}
                        data-badge={
                          s.key === "estimate" && count !== "" ? "" : undefined
                        }
                      >
                        {count}
                      </span>
                      {count !== "" && <span className={styles.dot} />}
                    </Link>
                  );
                })}
              </div>
            ))}
            <div className={styles.navSpacer} />
            <SidebarToggle
              collapsed={side.collapsed}
              onToggle={side.toggle}
              className={styles.collapseButton}
              labelClassName={styles.label}
            />
          </nav>
        </div>

        <main className={styles.main}>
          <div className={styles.head}>
            <div className={styles.titleRow}>
              {screenBack && (
                <button
                  className={styles.back}
                  onClick={screenBack.onBack}
                  aria-label={screenBack.label}
                >
                  {chevron("M15 5l-7 7 7 7")}
                </button>
              )}
              <div className={styles.titles}>
                <h1 className={styles.title}>
                  {screenBack?.title ?? current?.label ?? "整理"}
                </h1>
                <span className={styles.sub}>{sub}</span>
              </div>
              <div className={styles.titleAction} ref={setActionEl} />
            </div>
            <div
              className={styles.toolbar}
              ref={setToolbarEl}
              data-wrap={estimate ? "" : undefined}
            >
              {hasDateNav(screen) && (
                <div className={styles.dateNav}>
                  <button
                    className={styles.iconButton}
                    aria-label="前へ"
                    disabled={!date}
                    onClick={() => date && setDate(addDays(date, -step))}
                  >
                    {chevron("M15 6l-6 6 6 6")}
                  </button>
                  <span className={styles.dateLabel}>
                    {date ? dateNavLabel(screen, date) : ""}
                  </span>
                  <button
                    className={styles.iconButton}
                    aria-label="次へ"
                    disabled={!date}
                    onClick={() => date && setDate(addDays(date, step))}
                  >
                    {chevron("M9 6l6 6-6 6")}
                  </button>
                  <button
                    className={styles.today}
                    onClick={() => setDate(new Date())}
                  >
                    今日
                  </button>
                </div>
              )}
              {(list || estimate) && (
                <>
                  {screen === "projects" && (
                    <>
                      <button
                        className={styles.toggle}
                        role="switch"
                        aria-checked={showCompleted}
                        title="完了したプロジェクトを一覧に含める"
                        onClick={() => setShowCompleted(!showCompleted)}
                      >
                        <span
                          className={styles.track}
                          data-on={showCompleted ? "" : undefined}
                        >
                          <span className={styles.knob} />
                        </span>
                        完了したプロジェクトも表示
                      </button>
                      <span className={styles.divider} aria-hidden="true" />
                    </>
                  )}
                  {screen === "habits" && (
                    <>
                      <button
                        className={styles.chip}
                        aria-pressed={showEndedHabits}
                        title="終了した習慣を一覧に含める"
                        onClick={() => setShowEndedHabits(!showEndedHabits)}
                      >
                        <span
                          className={styles.chipBox}
                          data-on={showEndedHabits ? "" : undefined}
                          aria-hidden="true"
                        >
                          {showEndedHabits && (
                            <svg
                              width="10"
                              height="10"
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="3.2"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                            >
                              <path d="M5 12.5l4.5 4.5L19 7.5" />
                            </svg>
                          )}
                        </span>
                        終了した習慣も表示
                        <span className={styles.chipCount}>
                          {counts?.endedHabits ?? 0}
                        </span>
                      </button>
                      <span className={styles.divider} aria-hidden="true" />
                    </>
                  )}
                  {screen === "projects" &&
                    select("status", "ステータス", [
                      { v: "", l: "ステータス: すべて" },
                      ...STATUS_OPTIONS,
                    ])}
                  {screen !== "projects" &&
                    select("project", "プロジェクト", [
                      { v: "", l: "プロジェクト: すべて" },
                      ...assignableProjects(
                        projects,
                        Number(filters.project) || null,
                      ).map((p) => ({ v: String(p.id), l: p.name })),
                      { v: "none", l: "なし" },
                    ])}
                  {select("pri", "優先度", [
                    { v: "", l: "優先度: すべて" },
                    ...PRIORITY_OPTIONS.map((p) => ({ v: p, l: p })),
                    ...(estimate ? [{ v: "none", l: "未設定" }] : []),
                  ])}
                  {estimate &&
                    select("est", "見積", [
                      { v: "", l: "見積: すべて" },
                      { v: "none", l: "見積: 未設定" },
                    ])}
                  {select(
                    "sort",
                    "並び順",
                    estimate ? ESTIMATE_SORT_OPTIONS : SORT_OPTIONS,
                  )}
                  {hasFilter && (
                    <button
                      className={styles.clear}
                      onClick={() => setFilters(DEFAULT_FILTERS)}
                    >
                      絞り込みを解除
                    </button>
                  )}
                </>
              )}
            </div>
          </div>

          <div className={styles.content}>
            <OrganizeContext.Provider
              value={{
                filters: activeFilters,
                clearFilters: () => setFilters(DEFAULT_FILTERS),
                projects,
                refreshProjects,
                showCompleted,
                showEndedHabits,
                setShowEndedHabits,
                endedHabitCount: counts?.endedHabits ?? 0,
                panelEl,
                toolbarEl,
                actionEl,
                setScreenSub: setSubOverride,
                setScreenBack,
                setPanelMinWidth,
                date,
                setDate,
                refreshCounts,
                showToast,
                openQuickAdd: onQuickAdd,
              }}
            >
              {children}
            </OrganizeContext.Provider>
          </div>

          {screen === "inbox" && (
            <div className={styles.keys}>
              {KEYS.map((k) => (
                <span key={k.k} className={styles.key}>
                  <kbd>{k.k}</kbd>
                  {k.l}
                </span>
              ))}
            </div>
          )}
        </main>

        <div
          className={styles.panelWrap}
          style={
            {
              // 下限は画面幅の4割まで(狭いデスクトップで本文をつぶさない)
              "--detail-w": `max(${panelWidth.width}px, min(${panelMinWidth}px, 40vw))`,
            } as CSSProperties
          }
        >
          <DetailResizeHandle
            width={panelWidth.width}
            onChange={panelWidth.setWidth}
            onCommit={panelWidth.commit}
            onReset={panelWidth.reset}
          />
          <aside className={styles.panel} ref={setPanelEl} />
        </div>
      </div>

      <Toast toast={toast} />

      {screen !== "holidays" &&
        screen !== "aireview" &&
        screen !== "reading" &&
        !estimate && (
          <button
            className={styles.fab}
            onClick={onQuickAdd}
            aria-label="inboxに追加"
          >
            <svg
              width="24"
              height="24"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
            >
              <path d="M12 5v14M5 12h14" />
            </svg>
          </button>
        )}
    </div>
  );
}
