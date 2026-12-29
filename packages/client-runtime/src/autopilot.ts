import {
  ProviderInstanceId,
  type ProviderInstanceConfigMap,
} from "@t3tools/contracts/providerInstance";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  createModelSelection,
  resolveAutopilotModel,
  getProviderOptionCurrentLabel,
  getProviderOptionDescriptors,
} from "@t3tools/shared/model";
import type { AutopilotConfig } from "@t3tools/contracts/settings";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";

export const newAutopilot: AutopilotConfig = {
  id: "",
  title: "",
  prompt: "",
  provider: "Codex",
  instanceId: ProviderInstanceId.make("codex"),
  model: "default",
};

type Agent = Pick<AutopilotConfig, "instanceId" | "provider"> & { label: string };
export function autopilotAgents(instances: ProviderInstanceConfigMap) {
  const agents: Agent[] = [
    { instanceId: ProviderInstanceId.make("codex"), provider: "Codex", label: "Codex" },
    { instanceId: ProviderInstanceId.make("claudeAgent"), provider: "Claude", label: "Claude" },
  ];
  for (const [id, instance] of Object.entries(instances)) {
    if (instance.driver !== "codex" && instance.driver !== "claudeAgent") continue;
    const provider = instance.driver === "codex" ? "Codex" : "Claude";
    const existing = agents.find((a) => a.instanceId === id);
    if (existing) {
      if (instance.displayName) existing.label = instance.displayName;
    } else
      agents.push({
        instanceId: ProviderInstanceId.make(id),
        provider,
        label: instance.displayName ?? provider + " · " + id,
      });
  }
  return agents;
}

export function autopilotModelOptions<T extends { selection: ModelSelection }>(
  options: readonly T[],
  providers: readonly ServerProvider[],
) {
  return options.filter(({ selection }) => {
    const provider = providers.find((entry) => entry.instanceId === selection.instanceId);
    return provider && resolveAutopilotModel(provider, selection.model)?.slug === selection.model;
  });
}

export function autopilotSelection(item: AutopilotConfig, providers: readonly ServerProvider[]) {
  const provider = providers.find((entry) => entry.instanceId === item.instanceId);
  const model = provider && resolveAutopilotModel(provider, item.model);
  return createModelSelection(item.instanceId, model?.slug ?? item.model, item.options);
}

export function autopilotModelLabel(
  item: AutopilotConfig,
  providers: readonly ServerProvider[],
  defaultLabel: string,
) {
  const provider = providers.find((entry) => entry.instanceId === item.instanceId);
  const model = provider && resolveAutopilotModel(provider, item.model);
  const effortId = item.provider === "Codex" ? "reasoningEffort" : "effort";
  const descriptor =
    model?.capabilities &&
    getProviderOptionDescriptors({ caps: model.capabilities, selections: item.options }).find(
      (option) => option.id === effortId,
    );
  const effort =
    getProviderOptionCurrentLabel(descriptor) ??
    item.options?.find((option) => option.id === effortId)?.value;
  return [model?.name ?? (item.model === "default" ? defaultLabel : item.model), effort]
    .filter(Boolean)
    .join(" · ");
}

export function selectAutopilotModel(
  draft: AutopilotConfig,
  providers: readonly ServerProvider[],
  selection: ModelSelection,
): AutopilotConfig {
  const provider = providers.find((entry) => entry.instanceId === selection.instanceId);
  if (!provider || !resolveAutopilotModel(provider, selection.model)) return draft;
  const { options: _previous, ...base } = draft;
  return { ...base, ...selection, provider: provider.driver === "codex" ? "Codex" : "Claude" };
}

export function saveAutopilot(
  list: readonly AutopilotConfig[],
  draft: AutopilotConfig,
  id: string,
) {
  const config = {
    ...draft,
    id,
    title: draft.title.trim(),
    prompt: draft.prompt.trim(),
    model: draft.model.trim(),
  };
  if (
    !config.title ||
    !config.prompt ||
    !config.model ||
    config.title.length > 80 ||
    config.prompt.length > 16000 ||
    config.model.length > 128 ||
    list.some(
      (item) => item.id !== draft.id && item.title.toLowerCase() === config.title.toLowerCase(),
    )
  )
    return null;
  if (!draft.id) return list.length < 32 ? [...list, config] : null;
  return list.some((item) => item.id === draft.id)
    ? list.map((item) => (item.id === draft.id ? config : item))
    : null;
}

export function autopilotChoices(
  list: readonly AutopilotConfig[],
  current: OrchestrationV2ThreadShell["autopilot"],
  off: string,
) {
  return [
    ...(current ? [{ id: "autopilot:" as const, title: off, checked: false }] : []),
    ...list.map((item) => ({
      id: `autopilot:${item.id}` as const,
      title: item.title,
      checked: current?.configId === item.id && !current.paused,
    })),
  ];
}

export function autopilotTitle(title: string, current: OrchestrationV2ThreadShell["autopilot"]) {
  return current ? `${current.paused ? "Ⅱ" : "✈"} ${title}` : title;
}
