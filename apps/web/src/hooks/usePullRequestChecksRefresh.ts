import { pullRequestChecksRefreshIntervalMs } from "@t3tools/client-runtime/pull-request-checks";
import type { PullRequestCheck } from "@t3tools/contracts/pullRequest";

import { useLiveRefresh } from "./useLiveRefresh";

export function usePullRequestChecksRefresh(input: {
  refresh: (() => boolean | void) | null;
  livePage?: boolean;
  enabled: boolean;
  key: string;
  checks: ReadonlyArray<PullRequestCheck>;
}) {
  useLiveRefresh(input.refresh, {
    key: input.key,
    enabled: input.enabled,
    keepRefreshing: input.livePage ?? false,
    // The server shares check reads for 15s. The page also gets a complete check
    // snapshot with each detail poll, so only unsettled checks need an extra timer.
    intervalMs: input.livePage
      ? input.checks.length === 0 ||
        input.checks.some(
          (check) => check.status === "pending" || check.status === "action-required",
        )
        ? 18_000
        : null
      : pullRequestChecksRefreshIntervalMs(input.checks),
  });
}
