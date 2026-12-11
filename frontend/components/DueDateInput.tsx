import { useState, type ComponentPropsWithRef } from "react";
import { isCompleteDate } from "@/lib/due";

type Props = Omit<
  ComponentPropsWithRef<"input">,
  "type" | "value" | "onChange"
> & {
  value: string;
  /** 日付がそろったとき(解除は空文字)にだけ呼ぶ */
  onCommit: (value: string) => void;
};

/** 対応期限の日付入力。打っている途中の値は手元に持ち、フォーカスを外したら捨てる。 */
export function DueDateInput({ value, onCommit, onBlur, ...rest }: Props) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input
      {...rest}
      type="date"
      value={draft ?? value}
      onChange={(e) => {
        const next = e.target.value;
        if (isCompleteDate(next)) {
          setDraft(null);
          onCommit(next);
        } else setDraft(next);
      }}
      onBlur={(e) => {
        setDraft(null);
        onBlur?.(e);
      }}
    />
  );
}
