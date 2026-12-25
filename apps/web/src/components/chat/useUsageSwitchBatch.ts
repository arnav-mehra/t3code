import { exhaustedUsageWindow } from "@t3tools/shared/usageLimits";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  threadRuntimeIsActive,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import {
  canSwitchUsageProvider,
  usageBlockedRunId,
  usageSwitchTargets,
} from "@t3tools/client-runtime/state/usage-switch";
import { createModelSelection, normalizeSelectionOptions } from "@t3tools/shared/model";
import { draftSendState } from "./chatViewSend";
import { useGT } from "gt-react";
import { useComposerDraftStore } from "../../composerDraftStore";
import { newMessageId } from "../../lib/utils";
import type { ProviderInstanceEntry } from "../../providerInstances";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { useContext } from "react";
import { environmentThreadShells, threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { waitForAtomValue } from "../../state/waitForAtomValue";
import { toastManager } from "../ui/toast";
import type { usageSwitchOptions } from "./usageSwitch";

type Option = ReturnType<typeof usageSwitchOptions>[number];
const inFlight = new Set<string>();

// A busy provider cannot be replaced mid-turn. Follow only the exact run the
// user approved, even if the dialog unmounts or they navigate to another chat.
export function useUsageSwitchBatch(
  environmentId: string,
  source: ProviderInstanceEntry,
  model: string,
  now: number,
  threadKey: string | undefined,
  allowRetry: () => void,
) {
  const gt = useGT();
  const registry = useContext(RegistryContext);
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const changeModel = useOrchestrationCommand(threadEnvironment.setModelSelection, {
    reportFailure: false,
  });
  const threads = useAtomValue(environmentThreadShells.quietThreadShellsAtom);
  return usageSwitchBatch({
    environmentId,
    source,
    model,
    now,
    threadKey,
    registry,
    threads,
    threadShellAtom: environmentThreadShells.threadShellAtom,
    startTurn,
    changeModel,
    onFailure: (thread) => {
      allowRetry();
      toastManager.add({
        type: "error",
        title: gt`Could not switch model`,
        description: thread.title,
      });
    },
  });
}

type Command<Name extends "startTurn" | "setModelSelection"> = (
  request: Parameters<(typeof threadEnvironment)[Name]["run"]>[1],
) => Promise<{ readonly _tag: "Success" | "Failure" }>;

export function usageSwitchBatch({
  environmentId,
  source,
  model,
  now,
  threadKey,
  registry,
  threads,
  threadShellAtom,
  startTurn,
  changeModel,
  onFailure,
}: {
  environmentId: string;
  source: ProviderInstanceEntry;
  model: string;
  now: number;
  threadKey: string | undefined;
  registry: AtomRegistry.AtomRegistry;
  threads: readonly EnvironmentThreadShell[];
  threadShellAtom: typeof environmentThreadShells.threadShellAtom;
  startTurn: Command<"startTurn">;
  changeModel: Command<"setModelSelection">;
  onFailure: (thread: EnvironmentThreadShell) => void;
}) {
  const targets = usageSwitchTargets(threads, environmentId, source.snapshot, model, now).filter(
    (thread) =>
      thread.modelSelection.model === model ||
      usageBlockedRunId(thread, now) ||
      exhaustedUsageWindow(source.snapshot, now, thread.modelSelection.model),
  );

  const apply = async (original: EnvironmentThreadShell, option: Option) => {
    const ref = { environmentId: original.environmentId, threadId: original.id };
    const key = scopedThreadKey(ref);
    if (inFlight.has(key)) return;
    inFlight.add(key);
    const runId = original.latestRun?.runId;
    let lock: { current: boolean } | undefined;
    const atom = threadShellAtom(ref);
    const current = () => {
      const thread = registry.get(atom);
      if (
        !thread ||
        thread.latestRun?.runId !== runId ||
        !canSwitchUsageProvider(thread, source.snapshot, Date.now()) ||
        thread.modelSelection.model !== original.modelSelection.model
      )
        return null;
      return thread;
    };
    try {
      if (threadRuntimeIsActive(original.runtime)) {
        const ended = await waitForAtomValue({
          registry,
          atom,
          predicate: (thread) =>
            !thread ||
            thread.latestRun?.runId !== runId ||
            !threadRuntimeIsActive(thread.runtime) ||
            !canSwitchUsageProvider(thread, source.snapshot, Date.now()),
          timeoutMs: 60 * 60_000,
        });
        if (!ended) throw new Error("Turn is still active");
      }
      const thread = current();
      if (!thread || threadRuntimeIsActive(thread.runtime)) return;
      const store = useComposerDraftStore.getState();
      const draft = store.getComposerDraft(ref);
      if (
        draft?.modelSelectionExplicit &&
        draft.activeProvider &&
        draft.activeProvider !== source.instanceId
      )
        return;
      const previous = draft?.modelSelectionByProvider[source.instanceId];
      const { entry, model: target } = option;
      const options = store.stickyOptionsByModelByProvider[entry.instanceId]?.[target.slug];
      const modelSelection = normalizeSelectionOptions(
        createModelSelection(entry.instanceId, target.slug, options),
        entry.driverKind,
        entry.models.find((candidate) => candidate.slug === target.slug)?.capabilities,
      );
      const { sendInFlight } = draftSendState(key);
      if (sendInFlight.current) return;
      lock = sendInFlight;
      lock.current = true;
      const resume = usageBlockedRunId(thread, Date.now());
      const result = resume
        ? await startTurn({
            environmentId: ref.environmentId,
            input: {
              threadId: ref.threadId,
              manualContinuationOfRunId: resume,
              modelSelection,
              message: { messageId: newMessageId(), role: "user", text: "", attachments: [] },
              runtimeMode: thread.runtimeMode,
              interactionMode: thread.interactionMode,
              dispatchMode: "start",
            },
          })
        : await changeModel({
            environmentId: ref.environmentId,
            input: { threadId: ref.threadId, modelSelection },
          });
      if (result._tag === "Failure") throw new Error("Switch failed");
      if (previous) store.releaseModelSelection(ref, previous);
    } catch {
      onFailure(original);
    } finally {
      if (lock) lock.current = false;
      inFlight.delete(key);
    }
  };

  const switchAll = async (option: Option) => {
    // Start observers immediately. Dispatch API calls sequentially so a large
    // sidebar doesn't start a burst of provider sessions.
    for (const thread of targets) {
      if (threadRuntimeIsActive(thread.runtime)) void apply(thread, option);
    }
    const ready = targets.filter((thread) => !threadRuntimeIsActive(thread.runtime));
    const priority = (thread: EnvironmentThreadShell) =>
      thread.id === threadKey ? 0 : usageBlockedRunId(thread, now) ? 1 : 2;
    for (const thread of ready.sort((a, b) => priority(a) - priority(b))) {
      await apply(thread, option);
    }
  };
  const switchCurrent = async (option: Option) => {
    const current = targets.find((thread) => thread.id === threadKey);
    if (current) await apply(current, option);
  };
  return { targets, switchAll, switchCurrent };
}
