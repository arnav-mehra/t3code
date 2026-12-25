import { useEnvironmentLabel } from "../../state/environments";
import { useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { useEnvironmentScope } from "../../state/session";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { UnifiedSettings } from "@t3tools/contracts/settings";
import {
  exhaustedUsageWindow,
  CHATGPT_WORKSPACE_USAGE_LIMIT_CODE,
} from "@t3tools/shared/usageLimits";
import { T, useGT, useMessages } from "gt-react";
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
import { accountUsage, automaticUsageSwitch, usageSwitchOptions } from "./usageSwitch";

export function AccountSwitcher(props: {
  environmentId: EnvironmentId;
  threadKey: string;
  source: ProviderInstanceEntry;
  model: string;
  entries: readonly ProviderInstanceEntry[];
  settings: UnifiedSettings;
  disabledReason: (id: ProviderInstanceId, model: string) => string | null;
  select: (id: ProviderInstanceId, model: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [open, setOpen] = useState(false);
  const { source, model, entries, settings, environmentId } = props;
  const label = useEnvironmentLabel(environmentId);
  const now = useNowAfterDeadlines(
    entries.flatMap(
      (entry) => entry.snapshot.usageLimits?.windows.map((w) => Date.parse(w.resetsAt ?? "")) ?? [],
    ),
  );
  if (
    !entries.some(
      (entry) =>
        entry.instanceId !== source.instanceId &&
        entry.driverKind === source.driverKind &&
        entry.enabled,
    )
  )
    return null;
  const usage = accountUsage(source.snapshot, model, now, m);
  const options = open
    ? usageSwitchOptions(source, model, entries, settings, now, false).filter(
        (o) => o.entry.driverKind === source.driverKind,
      )
    : [];
  return (
    <>
      <Button
        size="xs"
        variant="outline"
        className="max-w-24 sm:max-w-48 shrink-0 [-webkit-app-region:no-drag]"
        aria-label={gt`Switch account`}
        title={[label, source.displayName, usage].filter(Boolean).join(" · ")}
        onClick={() => setOpen(true)}
      >
        <span className="truncate">{source.displayName}</span>
        {usage && (
          <span className="hidden sm:inline text-muted-foreground tabular-nums">
            {usage.split(" · ")[0]}
          </span>
        )}
      </Button>
      {open && (
        <SwitchPrompt
          {...props}
          key={props.threadKey}
          now={now}
          notice=""
          options={options}
          manualClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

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
  manualClose,
  disabledReason,
}: {
  disabledReason?: (id: ProviderInstanceId, model: string) => string | null;
  manualClose?: () => void;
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
  const m = useMessages();
  const machineId = environmentId as EnvironmentId;
  const machine = useEnvironmentLabel(machineId);
  const canSave = useEnvironmentScope(machineId, AuthSettingsWriteScope);
  const update = useUpdateEnvironmentSettings(machineId);
  const { targets, switchAll, switchCurrent } = useUsageSwitchBatch(
    environmentId,
    source,
    model,
    now,
    threadKey,
    () => dismissed.delete(notice),
  );
  const [open, setOpen] = useState(true);
  const [scope, setScope] = useState<"current" | "all" | "future">(
    threadKey ? "current" : targets.length ? "all" : "current",
  );
  const current = targets.find((thread) => thread.id === threadKey);
  const all = scope === "all" && targets.length > 0;
  const future = scope === "future";
  const idOf = (option: (typeof options)[number]) =>
    JSON.stringify([option.entry.instanceId, option.model.slug]);
  const [choice, setChoice] = useState(() => (options[0] ? idOf(options[0]) : ""));
  const selected = options.find((o) => idOf(o) === choice);
  const blocked =
    selected && !future ? disabledReason?.(selected.entry.instanceId, selected.model.slug) : null;
  const close = () => {
    if (manualClose) return manualClose();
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
          <DialogTitle>
            {manualClose
              ? gt`Switch account`
              : gt`${{ provider: source.displayName }} reached its usage limit`}
          </DialogTitle>
          <div className="text-xs text-muted-foreground">
            {[machine, source.displayName, accountUsage(source.snapshot, model, now, m)]
              .filter(Boolean)
              .join(" · ")}
          </div>
          <DialogDescription>
            {future ? (
              gt`Set the default for new chats on this machine. Project overrides still apply. Existing chats stay on their accounts.`
            ) : all ? (
              <T>
                Switch active chats on this account. Chats stopped by the limit will resume and may
                share their history with the selected provider. Running turns will finish first.
              </T>
            ) : current ? (
              gt`Only this chat will switch. A turn stopped by the limit will resume. Its history may be shared with the selected account.`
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
                {[
                  o.entry.displayName,
                  o.model.name,
                  accountUsage(o.entry.snapshot, o.model.slug, now, m),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </option>
            ))}
          </select>
          {blocked && <p className="mt-2 text-sm text-muted-foreground">{blocked}</p>}
          {!options.length && (
            <p className="mt-2 text-sm">{gt`No other account is available for this chat.`}</p>
          )}
          <div className="mt-3 flex flex-col gap-2 text-sm">
            <label>
              <input
                type="radio"
                name="account-scope"
                checked={!all && !future}
                onChange={() => setScope("current")}
              />{" "}
              {gt`This chat only`}
            </label>
            {targets.length > 0 && (
              <label>
                <input
                  type="radio"
                  name="account-scope"
                  checked={all}
                  onChange={() => setScope("all")}
                />{" "}
                {gt`All affected chats on this machine`}
              </label>
            )}
            {canSave && (
              <label>
                <input
                  type="radio"
                  name="account-scope"
                  checked={future}
                  onChange={() => setScope("future")}
                />{" "}
                {gt`Future chats on this machine`}
              </label>
            )}
          </div>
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
            disabled={!selected || !!blocked}
            onClick={() => {
              if (!selected || blocked) return;
              close();
              if (future) {
                update(
                  {
                    defaultModelSelection: {
                      instanceId: selected.entry.instanceId,
                      model: selected.model.slug,
                    },
                  },
                  {
                    onSaved: () =>
                      toastManager.add({
                        type: "success",
                        title: gt`Default account saved`,
                        description: selected.entry.displayName,
                      }),
                  },
                );
              } else if (all) {
                void switchAll(selected);
                if (!current) select(selected.entry.instanceId, selected.model.slug);
              } else if (current) void switchCurrent(selected);
              else select(selected.entry.instanceId, selected.model.slug);
            }}
          >
            {future ? (
              gt`Save default`
            ) : manualClose && !all && !current?.runtime?.lastErrorClass ? (
              gt`Switch account`
            ) : all || current ? (
              <T>Switch and resume</T>
            ) : (
              <T>Switch model</T>
            )}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
