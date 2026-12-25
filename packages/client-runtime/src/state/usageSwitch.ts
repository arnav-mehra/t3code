import type { ServerProvider } from "@t3tools/contracts/server";
import { exhaustedUsageWindow } from "@t3tools/shared/usageLimits";
import type { EnvironmentThreadShell } from "./models.ts";
import { threadAwaitsAdoption, threadCanStartHandoff } from "./peerLinks.ts";
import { threadLimitNoticeResetAt, threadLimitRecoveryOwnsSnooze } from "./threadExecution.ts";

export function usageBlockedRunId(thread: EnvironmentThreadShell, now: number) {
  if (thread.runtime?.status !== "failed" || thread.runtime.lastErrorClass !== "usage_limit")
    return null;
  const resetAt = threadLimitNoticeResetAt(thread, now);
  if (resetAt && Date.parse(resetAt) <= now) return null;
  return thread.latestRun?.runId ?? null;
}

export function canSwitchUsageProvider(
  thread: EnvironmentThreadShell,
  source: ServerProvider,
  now: number,
) {
  return (
    thread.modelSelection.instanceId === source.instanceId &&
    thread.providerInstanceId === source.instanceId &&
    !thread.archivedAt &&
    !thread.deletedAt &&
    thread.settledOverride !== "settled" &&
    !thread.hasPendingApprovals &&
    !thread.hasPendingUserInput &&
    !thread.source.pendingRuntimeRequest &&
    !thread.pendingSubagentRequest &&
    !thread.workflowRun &&
    thread.lineage.relationshipToParent !== "subagent" &&
    !threadAwaitsAdoption(thread) &&
    threadCanStartHandoff(thread.handoff) &&
    (!thread.snoozedUntil ||
      Date.parse(thread.snoozedUntil) <= now ||
      threadLimitRecoveryOwnsSnooze(thread, now))
  );
}

/** Only an exhausted account's affected models should move. A turn failure
 * can arrive before the provider publishes an exhausted usage window. */
export function usageSwitchTargets(
  threads: readonly EnvironmentThreadShell[],
  environmentId: string,
  source: ServerProvider,
  model: string,
  now: number,
) {
  const limit = exhaustedUsageWindow(source, now, model);
  return threads.filter(
    (thread) =>
      thread.environmentId === environmentId &&
      canSwitchUsageProvider(thread, source, now) &&
      (!limit ||
        exhaustedUsageWindow(source, now, thread.modelSelection.model) ||
        usageBlockedRunId(thread, now)),
  );
}
