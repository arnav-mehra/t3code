import { useMessages } from "gt-react";
import { useSyncExternalStore } from "react";
import { useOwnerWindow } from "../lib/ownerWindow";
import { whileDocumentVisible } from "../lib/documentActivity";

import {
  formatRelativeElapsed,
  msUntilRelativeTimeChange,
  relativeTimeElapsedMs,
  type RelativeTimeParts,
} from "@t3tools/client-runtime/relative-time";

export type RelativeTimeState =
  | { status: "missing" }
  | { status: "invalid" }
  | ({ status: "relative" } & RelativeTimeParts);

export function useRelativeTimeState(isoDate: string | null): RelativeTimeState {
  const resolve = useMessages();
  const view = useOwnerWindow();
  const subscribe = (onChange: () => void) => {
    if (isoDate === null) return () => {};
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      const delayMs = msUntilRelativeTimeChange(isoDate);
      if (delayMs === null) return;
      timer = setTimeout(() => {
        onChange();
        schedule();
      }, delayMs);
    };
    return whileDocumentVisible((resumed) => {
      if (resumed) onChange();
      schedule();
      return () => clearTimeout(timer);
    }, view);
  };
  const getSnapshot = () => (isoDate === null ? null : relativeTimeElapsedMs(isoDate));
  const elapsedMs = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  if (isoDate === null) return { status: "missing" };
  if (elapsedMs === null) return { status: "invalid" };
  return { status: "relative", ...formatRelativeElapsed(elapsedMs, resolve) };
}
