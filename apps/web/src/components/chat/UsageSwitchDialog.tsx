import type { ProviderInstanceId } from "@t3tools/contracts";
import type { UnifiedSettings } from "@t3tools/contracts/settings";
import {
  exhaustedUsageWindow,
  CHATGPT_WORKSPACE_USAGE_LIMIT_CODE,
} from "@t3tools/shared/usageLimits";
import { T, useGT } from "gt-react";
import { toastManager } from "../ui/toast";
import { useEffect, useState } from "react";
import { useNowAfterDeadlines } from "../../hooks/useDeadline";
import type { ProviderInstanceEntry } from "../../providerInstances";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
  DialogPanel,
} from "../ui/dialog";
import { useUsageSwitchBatch } from "./useUsageSwitchBatch";
import { automaticUsageSwitch, usageSwitchOptions } from "./usageSwitch";

const dismissed = new Set<string>();

export function UsageSwitchDialog(props: {
  environmentId: string;
  threadKey?: string;
  disabledReason?: (id: ProviderInstanceId, model: string) => string | null;
  source: ProviderInstanceEntry;
  model: string;
  entries: readonly ProviderInstanceEntry[];
  settings: UnifiedSettings;
  failure: { id: string; resetAt: string | null; code: string | null } | null;
  select: (id: ProviderInstanceId, model: string) => void;
  autoSelect: (id: ProviderInstanceId, model: string) => void;
}) {
  const { source, model, entries, settings, failure } = props;
  const reset = Date.parse(failure?.resetAt ?? "");
  const now = useNowAfterDeadlines([
    reset,
    ...entries.flatMap(
      (entry) =>
        entry.snapshot.usageLimits?.windows.flatMap((w) =>
          w.resetsAt ? [Date.parse(w.resetsAt)] : [],
        ) ?? [],
    ),
  ]);
  const limit = exhaustedUsageWindow(source.snapshot, now, model);
  if (!limit && (!failure || reset <= now)) return null;
  const key = JSON.stringify([
    props.environmentId,
    settings.usageFailover,
    source.instanceId,
    limit?.resetsAt ?? failure?.resetAt ?? failure?.id ?? limit?.id,
  ]);

  const options = usageSwitchOptions(
    source,
    model,
    entries,
    settings,
    now,
    failure?.code === CHATGPT_WORKSPACE_USAGE_LIMIT_CODE,
  ).filter((o) => !props.disabledReason?.(o.entry.instanceId, o.model.slug));
  const auto = automaticUsageSwitch(source, model, options, settings);
  if (auto) {
    const notice = JSON.stringify([
      key,
      props.threadKey,
      failure?.id,
      auto.entry.instanceId,
      auto.model.slug,
    ]);
    return <AutoSelect key={notice} notice={notice} target={auto} select={props.autoSelect} />;
  }
  if (dismissed.has(key)) return null;
  if (!options.length) return null;
  return (
    <SwitchPrompt
      key={key}
      environmentId={props.environmentId}
      threadKey={props.threadKey}
      model={model}
      now={now}
      notice={key}
      source={source}
      options={options}
      select={props.select}
    />
  );
}

const switched = new Set<string>();
function AutoSelect({
  notice,
  target,
  select,
}: {
  notice: string;
  target: ReturnType<typeof usageSwitchOptions>[number];
  select: (id: ProviderInstanceId, model: string) => void;
}) {
  const gt = useGT();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Sync a newly exhausted provider with the composer selection once per limit window.
  useEffect(() => {
    if (switched.has(notice)) return;
    if (switched.size >= 256) switched.clear();
    switched.add(notice);
    select(target.entry.instanceId, target.model.slug);
    toastManager.add({
      type: "info",
      title: gt`Next message`,
      description: target.entry.displayName + " · " + target.model.name,
    });
  }, [notice, target, select, gt]);
  return null;
}

function SwitchPrompt({
  environmentId,
  threadKey,
  model,
  now,
  notice,
  source,
  options,
  select,
}: {
  environmentId: string;
  threadKey: string | undefined;
  model: string;
  now: number;
  notice: string;
  source: ProviderInstanceEntry;
  options: ReturnType<typeof usageSwitchOptions>;
  select: (id: ProviderInstanceId, model: string) => void;
}) {
  const gt = useGT();
  const { targets, switchAll } = useUsageSwitchBatch(
    environmentId,
    source,
    model,
    now,
    threadKey,
    () => dismissed.delete(notice),
  );
  const [open, setOpen] = useState(true);
  const idOf = (option: (typeof options)[number]) =>
    JSON.stringify([option.entry.instanceId, option.model.slug]);
  const [choice, setChoice] = useState(() => idOf(options[0]!));
  const selected = options.find((o) => idOf(o) === choice);
  const close = () => {
    if (dismissed.size >= 128) dismissed.clear();
    dismissed.add(notice);
    setOpen(false);
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (!value) close();
      }}
    >
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>{gt`${{ provider: source.displayName }} reached its usage limit`}</DialogTitle>
          <DialogDescription>
            {targets.length ? (
              <T>
                Switch active chats on this account. Chats stopped by the limit will resume and may
                share their history with the selected provider. Running turns will finish first.
              </T>
            ) : (
              <T>
                Switch for your next message? Your draft stays here. Sending a message may share
                this conversation with the selected provider.
              </T>
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <select
            aria-label={gt`Provider and model`}
            className="h-9 w-full rounded-md border bg-background px-2 text-sm"
            value={selected ? choice : ""}
            onChange={(event) => setChoice(event.currentTarget.value)}
          >
            {!selected && <option disabled value="">{gt`Choose another model`}</option>}
            {options.map((o) => (
              <option key={idOf(o)} value={idOf(o)}>
                {o.entry.displayName} · {o.model.name}
              </option>
            ))}
          </select>
          {targets.length > 0 && (
            <details className="mt-3 text-xs text-muted-foreground">
              <summary className="cursor-pointer">{gt`Active chats (${{ count: targets.length }})`}</summary>
              <ul className="mt-2 max-h-36 overflow-y-auto">
                {targets.map((thread) => (
                  <li key={thread.id} className="truncate py-0.5">
                    {thread.title}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={close}>
            <T>Not now</T>
          </Button>
          <Button
            disabled={!selected}
            onClick={() => {
              if (!selected) return;
              close();
              void switchAll(selected);
              // A new local draft has no server shell to switch yet.
              if (!targets.some((thread) => thread.id === threadKey)) {
                select(selected.entry.instanceId, selected.model.slug);
              }
            }}
          >
            {targets.length ? <T>Switch and resume</T> : <T>Switch model</T>}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
