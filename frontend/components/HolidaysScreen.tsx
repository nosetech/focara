"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ApiError, apiFetch } from "@/lib/api";
import {
  KIND_LABEL,
  formatHolidayDate,
  groupByMonth,
  holidaySummary,
  type Holiday,
} from "@/lib/holidays";
import { HolidaySheet, type HolidayPanel } from "./HolidaySheet";
import { useOrganize } from "./OrganizeContext";
import { OrganizeError, OrganizeLoading } from "./OrganizeStates";
import { useIsDesktop } from "./TaskDetailHost";
import shell from "./OrganizeShell.module.css";
import states from "./OrganizeStates.module.css";
import styles from "./HolidaysScreen.module.css";

type Load = "loading" | "error" | "ready";

const errorMessage = (e: unknown, fallback: string) =>
  e instanceof ApiError && typeof e.body === "object" && e.body !== null
    ? typeof (e.body as { detail?: unknown }).detail === "string"
      ? (e.body as { detail: string }).detail
      : fallback
    : fallback;

const chevron = (d: string) => (
  <svg
    width="16"
    height="16"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    aria-hidden="true"
  >
    <path d={d} />
  </svg>
);

/** 整理画面の「休日」。年ごとの祝日・独自休日の一覧と、追加・編集・CSV取り込みのパネル。 */
export function HolidaysScreen() {
  const { panelEl, toolbarEl, setScreenSub, showToast } = useOrganize();
  const desktop = useIsDesktop();
  // 今日の年はハイドレーション後に決める(静的生成したHTMLとずれないように。それまでは読み込み中)
  const [year, setYear] = useState<number | null>(null);
  // 再取得は常に表示中の年で行う(年を移ったあとの元に戻す・保存でも)
  const yearRef = useRef<number | null>(null);
  // 年を素早く切り替えたとき、古い年の応答で一覧を上書きしないための要求番号
  const requestId = useRef(0);
  const [holidays, setHolidays] = useState<Holiday[]>([]);
  const [load, setLoad] = useState<Load>("loading");
  const [panel, setPanel] = useState<HolidayPanel | null>(null);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setYear(new Date().getFullYear());
  }, []);

  const fetchYear = useCallback(
    async (y: number, initial: boolean) => {
      const id = ++requestId.current;
      if (initial) setLoad("loading");
      try {
        const list = await apiFetch<Holiday[]>("/holidays", {
          query: { year: y },
        });
        if (id !== requestId.current) return;
        setHolidays(list);
        setLoad("ready");
      } catch {
        if (id !== requestId.current) return;
        if (initial) setLoad("error");
        else showToast({ msg: "更新できませんでした。もう一度お試しください" });
      }
    },
    [showToast],
  );

  useEffect(() => {
    yearRef.current = year;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (year !== null) void fetchYear(year, true);
  }, [year, fetchYear]);

  /** 表示中の年を取り直す(読み込み中表示にはしない) */
  const refresh = useCallback(() => {
    if (yearRef.current !== null) void fetchYear(yearRef.current, false);
  }, [fetchYear]);

  useEffect(() => {
    setScreenSub(
      year !== null && load === "ready" ? holidaySummary(year, holidays) : "",
    );
  }, [year, load, holidays, setScreenSub]);
  useEffect(() => () => setScreenSub(null), [setScreenSub]);

  const moveYear = (delta: number) => {
    if (year === null) return;
    setYear(year + delta);
    // 取り込みパネルは年をまたいでも開いたままにする
    setPanel((p) => (p?.mode === "import" ? p : null));
  };

  const openImport = () => setPanel({ mode: "import" });
  const openNew = () => setPanel({ mode: "new" });
  const close = useCallback(() => setPanel(null), []);

  const save = async (v: { date: string; name: string }) => {
    const editing = panel?.mode === "edit" ? panel.holiday : null;
    let saved: Holiday;
    try {
      saved = editing
        ? await apiFetch<Holiday>(`/holidays/${editing.id}`, {
            method: "PATCH",
            body: v,
          })
        : await apiFetch<Holiday>("/holidays", { method: "POST", body: v });
    } catch (e) {
      throw new Error(errorMessage(e, "保存できませんでした"));
    }
    showToast({
      msg: editing
        ? `「${saved.name}」を保存しました`
        : `休日「${saved.name}」を追加しました`,
    });
    setPanel({ mode: "edit", holiday: saved });
    const savedYear = Number(saved.date.slice(0, 4));
    if (savedYear !== yearRef.current) setYear(savedYear);
    else refresh();
  };

  const remove = async () => {
    if (panel?.mode !== "edit") return;
    const h = panel.holiday;
    try {
      await apiFetch(`/holidays/${h.id}`, { method: "DELETE" });
    } catch (e) {
      throw new Error(errorMessage(e, "削除できませんでした"));
    }
    setPanel(null);
    refresh();
    showToast({
      msg: `「${h.name}」を削除しました`,
      undo: () => {
        void apiFetch("/holidays", {
          method: "POST",
          body: { date: h.date, name: h.name },
        })
          .then(refresh)
          .catch(() =>
            showToast({ msg: "元に戻せませんでした。もう一度お試しください" }),
          );
      },
    });
  };

  const ready = load === "ready";
  const toolbar = toolbarEl
    ? createPortal(
        load === "error" ? null : (
          <>
            <div className={styles.yearNav}>
              <button
                className={shell.iconButton}
                aria-label="前の年"
                disabled={year === null}
                onClick={() => moveYear(-1)}
              >
                {chevron("M15 6l-6 6 6 6")}
              </button>
              <span className={styles.yearLabel} aria-live="polite">
                {year !== null ? `${year}年` : ""}
              </span>
              <button
                className={shell.iconButton}
                aria-label="次の年"
                disabled={year === null}
                onClick={() => moveYear(1)}
              >
                {chevron("M9 6l6 6-6 6")}
              </button>
            </div>
            {ready && (
              <>
                <button className={styles.toolButton} onClick={openImport}>
                  <svg
                    width="15"
                    height="15"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.7"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M12 15V4M7.5 8.5L12 4l4.5 4.5M5 14v4.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V14" />
                  </svg>
                  {desktop ? "祝日CSVを取り込む" : "CSV取り込み"}
                </button>
                <button className={styles.toolButton} onClick={openNew}>
                  <svg
                    width="15"
                    height="15"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    aria-hidden="true"
                  >
                    <path d="M12 5v14M5 12h14" />
                  </svg>
                  {desktop ? "休日を追加" : "追加"}
                </button>
              </>
            )}
          </>
        ),
        toolbarEl,
      )
    : null;

  const sheet = panel ? (
    <HolidaySheet
      key={panel.mode === "import" ? "import" : undefined}
      variant={desktop ? "panel" : "sheet"}
      panel={panel}
      holidays={holidays}
      onClose={close}
      onSave={save}
      onDelete={remove}
      onOpenImport={openImport}
      onImported={refresh}
    />
  ) : null;
  const panelContent = desktop
    ? panelEl &&
      createPortal(
        sheet ?? (
          <div className={shell.panelEmpty}>
            休日を選ぶと
            <br />
            ここで編集できます
          </div>
        ),
        panelEl,
      )
    : sheet;

  if (load === "loading")
    return (
      <>
        {toolbar}
        <OrganizeLoading />
      </>
    );
  if (load === "error")
    return (
      <OrganizeError
        label="休日"
        onRetry={() => {
          if (year !== null) void fetchYear(year, true);
        }}
      />
    );

  const groups = groupByMonth(holidays);
  const current =
    panel?.mode === "edit" || panel?.mode === "national"
      ? panel.holiday.id
      : null;

  return (
    <>
      {toolbar}
      {groups.length === 0 ? (
        <div className={states.message}>
          <div className={states.title}>この年の休日はまだありません</div>
          <div className={states.text}>
            内閣府の祝日CSVを取り込むと、国民の祝日がまとめて登録されます。会社の休業日などは「休日を追加」から登録できます。
          </div>
          <div className={styles.emptyActions}>
            <button className={styles.emptyPrimary} onClick={openImport}>
              祝日CSVを取り込む
            </button>
            <button className={styles.emptyLink} onClick={openNew}>
              休日を追加
            </button>
          </div>
        </div>
      ) : (
        <div className={styles.list}>
          {groups.map((g) => (
            <section key={g.month} aria-label={`${g.month}月`}>
              <div className={styles.month}>
                {g.month}月<span className={styles.mono}>{g.items.length}</span>
                <span className={styles.rule} aria-hidden="true" />
              </div>
              {g.items.map((h) => {
                const national = h.kind === "national";
                const label = formatHolidayDate(h.date);
                return (
                  <button
                    key={h.id}
                    className={styles.row}
                    aria-current={current === h.id ? "true" : undefined}
                    aria-label={`${label} ${h.name}（${national ? "祝日・読み取り専用" : "独自休日・編集"}）`}
                    onClick={() =>
                      setPanel(
                        national
                          ? { mode: "national", holiday: h }
                          : { mode: "edit", holiday: h },
                      )
                    }
                  >
                    <span className={styles.date}>{label}</span>
                    <span className={styles.name}>{h.name}</span>
                    <span className={styles.tag} data-kind={h.kind}>
                      {KIND_LABEL[h.kind]}
                    </span>
                    <span className={styles.chevron} aria-hidden="true">
                      {!national && (
                        <svg
                          width="14"
                          height="14"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.8"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        >
                          <path d="M9 6l6 6-6 6" />
                        </svg>
                      )}
                    </span>
                  </button>
                );
              })}
            </section>
          ))}
        </div>
      )}
      {panelContent}
    </>
  );
}
