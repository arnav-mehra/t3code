import type { ServerProvider } from "@t3tools/contracts/server";
import {
  autopilotAgents,
  selectAutopilotModel,
  autopilotSelection,
  autopilotModelLabel,
  newAutopilot,
  saveAutopilot,
} from "@t3tools/client-runtime/autopilot";
import type { AutopilotConfig } from "@t3tools/contracts/settings";
import { useGT, useMessages } from "gt-react";
import { useState } from "react";
import { randomUUID } from "../../lib/utils";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { autopilotModels, createModelSelection, pickModelSelection } from "@t3tools/shared/model";
import { getAppModelOptionsForInstance } from "../../modelSelection";
import { providerInstanceEntriesFor } from "../../providerInstances";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import {
  ComposerEffortColumn,
  ComposerPickerFooter,
  describeComposerEffort,
} from "../chat/ComposerModelEffort";
import type { TraitsSelectionInput } from "../chat/TraitsPicker";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingsRow, SETTINGS_PICKER_TRIGGER_CLASSNAME } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

export function AutopilotSettings({ providers }: { providers: readonly ServerProvider[] }) {
  const gt = useGT();
  const setting = useSearchableSetting();
  const { autopilots: list, providerInstances } = useScopedSettings();
  const agents = autopilotAgents(providerInstances);
  const agentLabel = (item: AutopilotConfig) =>
    agents.find((a) => a.instanceId === item.instanceId)?.label ?? item.instanceId;

  const mixed = useScopedSettingsMixed(["autopilots"]);
  const update = useUpdateScopedSettings();
  const [draft, edit] = useState<AutopilotConfig | null>(null);
  const save = (autopilots: readonly AutopilotConfig[]) => {
    update({ autopilots }, { onFailed: () => edit(draft) });
    edit(null);
  };
  return (
    <SettingsRow
      serverScoped
      {...setting("autopilot")}
      settingKeys={["autopilots"]}
      description={gt`Right-click a chat to start. Codex or Claude uses your existing sign-in to review recent messages and screenshots and send up to 20 follow-ups.`}
      control={
        <Button
          size="sm"
          variant="outline"
          disabled={mixed || draft !== null || list.length >= 32}
          onClick={() => edit(newAutopilot)}
        >{gt`Add workflow`}</Button>
      }
    >
      {mixed ? (
        <p className="text-sm text-muted-foreground">{gt`Select one environment to edit workflows.`}</p>
      ) : draft ? (
        <div className="flex flex-col gap-3 rounded-lg border border-border p-3">
          <label className="grid gap-1 text-xs">
            {gt`Title`}
            <Input
              autoFocus
              value={draft.title}
              maxLength={80}
              onChange={(e) => edit({ ...draft, title: e.currentTarget.value })}
            />
          </label>
          <div className="flex flex-col items-start gap-1 text-xs" data-autopilot-model>
            {gt`Default agent`}
            <AutopilotModelPicker providers={providers} draft={draft} edit={edit} />
          </div>
          <label className="grid gap-1 text-xs">
            {gt`Workflow prompt`}
            <Textarea
              rows={9}
              value={draft.prompt}
              maxLength={16000}
              onChange={(e) => edit({ ...draft, prompt: e.currentTarget.value })}
            />
          </label>
          <div className="flex items-center justify-end gap-2">
            {draft.id ? (
              <div className="mr-auto">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => save(list.filter((item) => item.id !== draft.id))}
                >{gt`Delete`}</Button>
              </div>
            ) : null}
            <Button variant="ghost" size="sm" onClick={() => edit(null)}>{gt`Cancel`}</Button>
            <Button
              size="sm"
              disabled={!saveAutopilot(list, draft, "preview")}
              onClick={() => {
                const next = saveAutopilot(list, draft, randomUUID());
                if (next) save(next);
              }}
            >{gt`Save`}</Button>
          </div>
        </div>
      ) : (
        <div className="divide-y divide-border/50">
          {list.map((item) => (
            <div key={item.id} className="flex items-center justify-between gap-3 py-2">
              <div className="min-w-0">
                <div className="truncate text-sm font-medium">{item.title}</div>
                <div className="truncate text-xs text-muted-foreground">
                  {agentLabel(item)} · {autopilotModelLabel(item, providers, gt`Default`)}
                </div>
              </div>
              <Button variant="ghost" size="sm" onClick={() => edit(item)}>{gt`Edit`}</Button>
            </div>
          ))}
        </div>
      )}
    </SettingsRow>
  );
}

function AutopilotModelPicker({
  providers,
  draft,
  edit,
}: {
  providers: readonly ServerProvider[];
  draft: AutopilotConfig;
  edit: (config: AutopilotConfig) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environment } = useSettingsScope();
  const settings = useScopedSettings();
  const selection = autopilotSelection(draft, providers);
  const entries = providerInstanceEntriesFor(
    providers.filter(
      (provider) =>
        (provider.driver === "codex" || provider.driver === "claudeAgent") &&
        provider.supportsTextGeneration !== false,
    ),
    settings,
    null,
  );
  const models = new Map(
    entries.map((entry) => {
      const available = autopilotModels(entry.snapshot);
      const options = getAppModelOptionsForInstance(
        settings,
        entry,
        entry.instanceId === selection.instanceId ? selection.model : null,
        { keepHiddenSelection: true },
      );
      return [
        entry.instanceId,
        options.filter((option) => available.some((model) => model.slug === option.slug)),
      ];
    }),
  );
  const active = entries.find((entry) => entry.instanceId === selection.instanceId);
  const traits: TraitsSelectionInput | null =
    active && selection.model !== "default"
      ? {
          provider: active.driverKind,
          instanceId: selection.instanceId,
          model: selection.model,
          models: active.models,
          modelOptions: selection.options,
          allowPromptInjectedEffort: false,
          onModelOptionsChange: (options) =>
            edit(
              selectAutopilotModel(
                draft,
                providers,
                createModelSelection(selection.instanceId, selection.model, options),
              ),
            ),
        }
      : null;
  const effort = describeComposerEffort(traits, settings.effortDisplay, "sm", m);
  return (
    <ProviderModelPicker
      environmentId={environment?.environmentId ?? null}
      activeInstanceId={selection.instanceId}
      model={selection.model}
      lockedProvider={null}
      instanceEntries={entries}
      modelOptionsByInstance={models}
      triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME + " group/model-trigger max-w-full"}
      triggerAriaLabel={gt`Default agent`}
      {...(selection.model === "default"
        ? { triggerLabel: draft.provider + " · " + gt`Default` }
        : {})}
      triggerSuffix={effort.suffix}
      triggerDetail={effort.detail}
      effortColumn={<ComposerEffortColumn traits={traits} />}
      footer={<ComposerPickerFooter traits={traits} />}
      onInstanceModelChange={(instanceId, model) =>
        edit(
          selectAutopilotModel(draft, providers, pickModelSelection(selection, instanceId, model)),
        )
      }
    />
  );
}
