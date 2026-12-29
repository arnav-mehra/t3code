import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import { TextGenerationError } from "@t3tools/contracts/git";
import { isProviderAvailable, type ServerProvider } from "@t3tools/contracts/server";
import {
  resolveProjectProviderInstanceEnabled,
  type AutopilotConfig,
} from "@t3tools/contracts/settings";
import type { AutopilotDecision } from "@t3tools/provider-core/server/textGenerationOperations";
import * as Equal from "effect/Equal";
import {
  createModelSelection,
  resolveAutopilotModel,
  getProviderOptionCurrentValue,
} from "@t3tools/shared/model";
import { exhaustedUsageWindow } from "@t3tools/shared/usageLimits";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import { ProviderInstanceRegistry } from "../provider/ProviderInstanceRegistry.ts";
import { ProviderInstallationGate } from "../provider/ProviderInstallationGate.ts";
import { ServerSettingsService } from "../serverSettings.ts";

interface Request {
  config: AutopilotConfig;
  prompt: string;
  projectId: ProjectId | null;
  attachments: readonly ChatAttachment[];
}

export class AutopilotSupervisor extends Context.Service<
  AutopilotSupervisor,
  {
    decide: (input: Request) => Effect.Effect<typeof AutopilotDecision.Type, TextGenerationError>;
  }
>()("t3/textGeneration/AutopilotSupervisor") {}

// Never use the normal text-generation fallback. It can switch to a different account or company.
export function supervisorModel(config: AutopilotConfig, snapshot: ServerProvider) {
  const { auth } = snapshot;
  if (
    snapshot.instanceId !== config.instanceId ||
    snapshot.driver !== (config.provider === "Codex" ? "codex" : "claudeAgent") ||
    !snapshot.enabled ||
    !snapshot.installed ||
    !isProviderAvailable(snapshot) ||
    snapshot.supportsTextGeneration === false ||
    auth.status !== "authenticated" ||
    auth.endpoint ||
    auth.endpointUnknown ||
    (config.provider === "Codex"
      ? auth.type !== "chatgpt"
      : ["apiKey", "cloudProvider", "bedrock", "customEndpoint"].includes(auth.type ?? ""))
  )
    return undefined;
  const model = resolveAutopilotModel(snapshot, config.model);
  if (!model) return undefined;
  const options = config.options ?? [];
  const descriptors = model.capabilities?.optionDescriptors ?? [];
  for (const { id, value } of options) {
    const descriptor = descriptors.find((option) => option.id === id);
    if (!descriptor) return undefined;
    if (
      descriptor.type === "boolean"
        ? typeof value !== "boolean"
        : !descriptor.options.some((choice) => choice.id === value) ||
          descriptor.promptInjectedValues?.some((choice) => choice === value)
    )
      return undefined;
  }
  // An unmodified workflow follows the chat picker's default, including on Codex.
  const effort = descriptors.find((descriptor) => descriptor.id === "reasoningEffort");
  const defaultEffort = getProviderOptionCurrentValue(effort);
  if (
    snapshot.driver === "codex" &&
    typeof defaultEffort === "string" &&
    !options.some((option) => option.id === "reasoningEffort")
  )
    return createModelSelection(config.instanceId, model.slug, [
      ...options,
      { id: "reasoningEffort", value: defaultEffort },
    ]);
  return createModelSelection(config.instanceId, model.slug, options);
}

const failure = (detail: string) => new TextGenerationError({ operation: "autopilot", detail });

export const layer = Layer.effect(
  AutopilotSupervisor,
  Effect.gen(function* () {
    const registry = yield* ProviderInstanceRegistry;
    const gate = yield* ProviderInstallationGate;
    const fs = yield* FileSystem.FileSystem;
    const settings = yield* ServerSettingsService;
    const decide = Effect.fn("AutopilotSupervisor.decide")(function* ({
      config,
      projectId,
      prompt,
      attachments,
    }: Request) {
      const { instanceId } = config;
      return yield* gate.execute(
        instanceId,
        Effect.gen(function* () {
          const active = yield* settings.getSettings.pipe(
            Effect.mapError(() => failure("Could not read settings.")),
          );
          if (
            !resolveProjectProviderInstanceEnabled(active, projectId, instanceId) ||
            !active.autopilots.some((item) => Equal.equals(item, config))
          )
            return yield* failure("The agent or workflow is no longer available.");
          const instance = yield* registry.getInstance(instanceId);
          if (!instance?.enabled || !instance.autopilot)
            return yield* failure("Agent unavailable.");
          const snapshot = yield* instance.snapshot.getSnapshot;
          const modelSelection = supervisorModel(config, snapshot);
          if (
            !modelSelection ||
            instance.driverKind !== snapshot.driver ||
            exhaustedUsageWindow(
              snapshot,
              DateTime.toEpochMillis(yield* DateTime.now),
              modelSelection.model,
            )
          )
            return yield* failure("The selected agent cannot supervise this chat.");
          const cwd = yield* fs
            .makeTempDirectoryScoped({ prefix: "t3-autopilot-" })
            .pipe(Effect.mapError(() => failure("Could not create an isolated directory.")));
          return yield* instance.autopilot({
            prompt,
            cwd,
            attachments,
            modelSelection,
          });
        }).pipe(Effect.scoped),
      );
    });
    return AutopilotSupervisor.of({ decide });
  }),
);
