import { retryClerkLoad } from "../clerk/clerkLoadFailure";
import { useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import { connectionStatusTitle } from "@t3tools/client-runtime/connection";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  threadRuntimeIsActive,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { threadCanStartHandoff } from "@t3tools/client-runtime/state/peerLinks";
import { AuthOrchestrationOperateScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import { availableDelegateAccount, exhaustedUsageWindow } from "@t3tools/shared/usageLimits";
import { useGT, useMessages } from "gt-react";
import { MonitorCogIcon } from "lucide-react";
import { useState } from "react";
import { environmentCatalog } from "~/connection/catalog";
import { useNowAfterDeadlines } from "~/hooks/useDeadline";
import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "~/hooks/useSettings";
import { deriveProviderInstanceEntries, isProviderInstancePickerReady } from "~/providerInstances";
import { useQuietThreadShells } from "~/state/entities";
import {
  useEnvironmentProvidersIgnoringCheckedAt,
  useEnvironments,
  type EnvironmentPresentation,
} from "~/state/environments";
import { useEnvironmentScope } from "~/state/session";
import { canMoveThreadsAtom, openThreadHandoffDialog } from "~/state/threadHandoff";
import { threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { buildThreadRouteParams } from "~/threadRoutes";
import { accountUsage } from "../chat/usageSwitch";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogPanel,
} from "../ui/dialog";
import { savedBackendStatus } from "./SavedEnvironmentRows";

export function Reconnect({ environment }: { readonly environment: EnvironmentPresentation }) {
  const gt = useGT();
  const m = useMessages();
  const retryNow = useAtomCommand(environmentCatalog.retryNow);
  const { phase, signInMissing } = environment.connection;
  if (!environment.entry.enabled || phase === "connected" || phase === "unsupported") return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-muted-foreground">{savedBackendStatus(environment, m).text}</span>
      <Button
        size="xs"
        variant="outline"
        disabled={phase === "connecting"}
        onClick={signInMissing ? retryClerkLoad : () => void retryNow(environment.environmentId)}
      >
        {signInMissing ? gt`Reload` : gt`Reconnect`}
      </Button>
    </div>
  );
}

export function ResumeDelegate({ thread }: { thread: EnvironmentThreadShell }) {
  const gt = useGT();
  const environmentId = thread.environmentId;
  const providers = useEnvironmentProvidersIgnoringCheckedAt().get(environmentId) ?? [];
  const settings = useEnvironmentSettings(environmentId);
  const resume = useOrchestrationCommand(threadEnvironment.resumeThreadQueue);
  const [pending, setPending] = useState(false);
  const runId = thread.runtime?.activeRunId ?? thread.latestRun?.runId;
  const selection = thread.modelSelection;
  const source = providers.find((p) => p.instanceId === selection.instanceId);
  const delay = Date.parse(thread.runtime?.activityStartedAt ?? thread.createdAt) + 30000;
  const now = useNowAfterDeadlines([
    delay,
    ...providers.flatMap(
      (p) => p.usageLimits?.windows.map((w) => Date.parse(w.resetsAt ?? "")) ?? [],
    ),
  ]);
  if (
    !runId ||
    thread.runtime?.status !== "starting" ||
    (!thread.delegatedFrom && thread.lineage.relationshipToParent !== "subagent") ||
    (!exhaustedUsageWindow(source, now, selection.model) && now < delay)
  )
    return null;
  const alternate = providers.find((p) =>
    availableDelegateAccount(
      selection,
      providers,
      settings,
      thread.projectId,
      now,
      [],
      p.instanceId,
    ),
  );
  if (!alternate) return null;
  return (
    <Button
      className="shrink-0 [-webkit-app-region:no-drag]"
      variant="outline"
      size="xs"
      disabled={pending}
      title={gt`Only tasks waiting for quota can resume on a different account.`}
      onClick={() => {
        setPending(true);
        void resume({
          environmentId,
          input: { threadId: thread.id, runId, resumeWithAccount: alternate.instanceId },
        }).finally(() => setPending(false));
      }}
    >{gt`Resume with ${{ account: alternate.displayName ?? alternate.instanceId }}`}</Button>
  );
}

export function MachineActivity({
  environment,
  close,
}: {
  environment: EnvironmentPresentation;
  close?: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId } = environment;
  const settings = useEnvironmentSettings(environmentId);
  const update = useUpdateEnvironmentSettings(environmentId);
  const writable = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const operate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const move = useAtomValue(canMoveThreadsAtom(environmentId));
  const interrupt = useOrchestrationCommand(threadEnvironment.interruptTurn);
  const cancel = useOrchestrationCommand(threadEnvironment.cancelQueuedRun);
  const providers = useEnvironmentProvidersIgnoringCheckedAt().get(environmentId) ?? [];
  const entries = deriveProviderInstanceEntries(providers).filter((entry) => entry.enabled);
  const now = useNowAfterDeadlines(
    entries.flatMap(
      (e) => e.snapshot.usageLimits?.windows.map((w) => Date.parse(w.resetsAt ?? "")) ?? [],
    ),
  );
  const threads = useQuietThreadShells().filter(
    (t) => t.environmentId === environmentId && !t.deletedAt && !t.archivedAt,
  );
  const busy = threads.filter(
    (t) =>
      threadRuntimeIsActive(t.runtime) ||
      t.hasPendingApprovals ||
      t.hasPendingUserInput ||
      t.pendingSubagentRequest,
  );
  const [search, setSearch] = useState("");
  const visible = search.trim()
    ? threads
        .filter((t) => t.title.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()))
        .slice(0, 50)
    : busy;
  const quotaHeld = (thread: EnvironmentThreadShell) =>
    thread.runtime?.status === "starting" &&
    (thread.delegatedFrom != null || thread.lineage.relationshipToParent === "subagent") &&
    !!exhaustedUsageWindow(
      providers.find((provider) => provider.instanceId === thread.modelSelection.instanceId),
      now,
      thread.modelSelection.model,
    );
  const queued = busy.filter((t) => t.runtime?.status === "queued" || quotaHeld(t)).length;
  const approvals = busy.filter((t) => t.hasPendingApprovals).length;
  const running = busy.filter(
    (t) =>
      threadRuntimeIsActive(t.runtime) &&
      t.runtime?.status !== "queued" &&
      t.runtime?.status !== "waiting" &&
      !quotaHeld(t),
  ).length;
  const selection = settings.defaultModelSelection;
  return (
    <div className="min-w-0 space-y-2 text-xs">
      <div className="divide-y rounded-md border px-2">
        {entries.map((entry) => {
          const current = selection?.instanceId === entry.instanceId;
          const model =
            entry.models.find((m) => m.slug === selection?.model) ??
            entry.models.find((m) => m.isDefault) ??
            entry.models.find((m) => !m.isLegacy);
          const ready =
            isProviderInstancePickerReady(entry) &&
            entry.installed &&
            entry.snapshot.auth.status !== "unauthenticated" &&
            entry.status !== "error";
          const usage = model ? accountUsage(entry.snapshot, model.slug, now, m) : null;
          return (
            <div
              key={entry.instanceId}
              className="flex flex-wrap items-center justify-between gap-1 py-2"
            >
              <div>
                <strong>{entry.displayName}</strong> ·{" "}
                {ready ? (usage ?? gt`Ready`) : gt`Unavailable`}
                {model && <div className="text-muted-foreground">{model.name}</div>}
              </div>
              {current ? (
                <span className="text-primary">{gt`Default`}</span>
              ) : writable && ready && model ? (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={!!exhaustedUsageWindow(entry.snapshot, now, model.slug)}
                  onClick={() =>
                    update({
                      defaultModelSelection: { instanceId: entry.instanceId, model: model.slug },
                    })
                  }
                >{gt`Set default`}</Button>
              ) : null}
            </div>
          );
        })}
        {writable && selection && (
          <Button
            variant="ghost"
            size="xs"
            onClick={() => update({ defaultModelSelection: null })}
          >{gt`Use automatic default`}</Button>
        )}
      </div>
      <p className="text-muted-foreground">{gt`${{ running }} running · ${{ queued }} queued · ${{ approvals }} awaiting approval`}</p>
      <input
        type="search"
        className="w-full rounded-md border bg-background px-2 py-1.5"
        aria-label={gt`Find a chat`}
        placeholder={gt`Find a chat on this machine`}
        value={search}
        onChange={(event) => setSearch(event.currentTarget.value)}
      />
      <div className="max-h-56 overflow-auto">
        {visible.map((thread) => {
          const ref = scopeThreadRef(environmentId, thread.id);
          const runId = thread.runtime?.activeRunId ?? thread.latestRun?.runId;
          const queued = thread.runtime?.status === "queued";
          const active = threadRuntimeIsActive(thread.runtime);
          const status = thread.hasPendingApprovals
            ? gt`Approval needed`
            : thread.hasPendingUserInput || thread.pendingSubagentRequest
              ? gt`Input needed`
              : queued
                ? gt`Queued`
                : quotaHeld(thread)
                  ? gt`Waiting for quota`
                  : thread.runtime?.status === "starting"
                    ? gt`Starting`
                    : thread.runtime?.status === "waiting"
                      ? gt`Waiting`
                      : active
                        ? gt`Running`
                        : gt`Idle`;
          return (
            <div key={thread.id} className="flex items-center gap-1 py-1">
              <Link
                className="min-w-0 flex-1 truncate hover:underline"
                to="/$environmentId/$threadId"
                params={buildThreadRouteParams(ref)}
                onClick={close}
              >
                <span className="text-muted-foreground">{status} · </span>
                {thread.title}
              </Link>
              {operate && thread.runtime?.status === "starting" && (
                <ResumeDelegate thread={thread} />
              )}
              {operate && active && runId && (
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    const args = { environmentId, input: { threadId: thread.id, runId } };
                    void (queued ? cancel(args) : interrupt(args));
                  }}
                >{gt`Cancel`}</Button>
              )}
              {move &&
                threadCanStartHandoff(thread.handoff) &&
                !thread.delegatedFrom &&
                thread.lineage.relationshipToParent !== "subagent" && (
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => {
                      close?.();
                      openThreadHandoffDialog(ref);
                    }}
                  >{gt`Move`}</Button>
                )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function Machines() {
  const gt = useGT();
  const m = useMessages();
  const [open, setOpen] = useState(false);
  const { environments } = useEnvironments();
  return (
    <>
      <Button
        variant="ghost"
        size="xs"
        aria-label={gt`Machines`}
        title={gt`Machines`}
        className="shrink-0 [-webkit-app-region:no-drag]"
        onClick={() => setOpen(true)}
      >
        <MonitorCogIcon className="size-4" />
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogPopup className="max-w-xl">
          <DialogHeader>
            <DialogTitle>{gt`Machines`}</DialogTitle>
            <DialogDescription>{gt`Manage accounts, open requests and move chats between linked machines.`}</DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="space-y-4">
              {open &&
                environments.map((environment) => (
                  <section key={environment.environmentId} className="space-y-2">
                    <h3 className="text-sm font-medium">
                      {environment.label} · {connectionStatusTitle(environment.connection, m)}
                    </h3>
                    {environment.connection.phase === "connected" ? (
                      <MachineActivity environment={environment} close={() => setOpen(false)} />
                    ) : (
                      <Reconnect environment={environment} />
                    )}
                  </section>
                ))}
            </div>
          </DialogPanel>
        </DialogPopup>
      </Dialog>
    </>
  );
}
