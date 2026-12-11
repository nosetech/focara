import { DueDateInput } from "./DueDateInput";
import styles from "./DateInput.module.css";

interface Props {
  value: string;
  onChange: (value: string) => void;
  /** 日付入力に付けるクラス(親の行レイアウトに合わせる) */
  inputClassName?: string;
  "aria-label": string;
  id?: string;
  clearLabel?: string;
  /** 打っている途中の日付では onChange を呼ばない(対応期限用) */
  completeOnly?: boolean;
  "aria-describedby"?: string;
}

/**
 * 日付入力と「クリア」ボタン。ブラウザ標準の日付入力は空に戻せないため、
 * 値があるときだけクリアボタンを隣に出す。親のflex行に直接並べる(Fragment)。
 */
export function DateInput({
  value,
  onChange,
  inputClassName,
  "aria-label": ariaLabel,
  id,
  clearLabel = "日付をクリア",
  "aria-describedby": describedBy,
  completeOnly,
}: Props) {
  const inputProps = {
    id,
    className: inputClassName,
    "aria-label": ariaLabel,
    "aria-describedby": describedBy,
  };
  return (
    <>
      {completeOnly ? (
        <DueDateInput {...inputProps} value={value} onCommit={onChange} />
      ) : (
        <input
          {...inputProps}
          type="date"
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
      {value && (
        <button
          type="button"
          className={styles.clear}
          aria-label={clearLabel}
          onClick={() => onChange("")}
        >
          クリア
        </button>
      )}
    </>
  );
}
