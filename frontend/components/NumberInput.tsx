"use client";

import type { ComponentProps } from "react";
import { digits } from "@/lib/reading";

/** 数字だけの入力欄。IME の変換中は置き換えず(数字が重複しないように)、確定時に整える。 */
export function NumberInput({
  onValue,
  ...props
}: Omit<ComponentProps<"input">, "onChange" | "inputMode"> & {
  onValue: (value: string) => void;
}) {
  return (
    <input
      {...props}
      inputMode="numeric"
      autoComplete="off"
      onChange={(e) => {
        const composing = (e.nativeEvent as InputEvent).isComposing;
        onValue(composing ? e.target.value : digits(e.target.value));
      }}
      onCompositionEnd={(e) => onValue(digits(e.currentTarget.value))}
    />
  );
}
