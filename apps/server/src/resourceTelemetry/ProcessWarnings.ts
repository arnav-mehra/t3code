import type { ResourceMonitorProcessSample } from "@t3tools/contracts/resourceTelemetry";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { AgentScope } from "@t3tools/shared/AgentScope";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { ServerSettingsService } from "../serverSettings.ts";
import { NativeTelemetryClient } from "./NativeTelemetryClient.ts";
import { ownedProcesses } from "./ThreadResources.ts";
import { processIdentityKey } from "./Model.ts";

type Limits = Pick<ServerSettings, "processWarningCpuPercent" | "processWarningMemoryMiB">;
interface Reading {
  cpuTimeMs: number;
  cpuSince: number | null;
  memorySince: number | null;
}
export class ProcessWarningTracker {
  private previous = new Map<string, Reading>();
  private last = 0;
  private cooldownUntil = 0;
  idle(now: number) {
    this.previous.clear();
    return now >= this.cooldownUntil;
  }

  update(now: number, samples: readonly ResourceMonitorProcessSample[], limits: Limits) {
    const elapsed = now - this.last;
    const next = new Map<string, Reading>();
    const alerts: string[] = [];
    for (const sample of samples) {
      const key = processIdentityKey(sample.pid, sample.startTimeMs);
      const prev = elapsed > 0 && elapsed <= 15000 ? this.previous.get(key) : undefined;
      const cpu = prev ? ((sample.cpuTimeMs - prev.cpuTimeMs) * 100) / elapsed : 0;
      const memory = sample.residentBytes / 1024 ** 2;
      const cpuSince =
        cpu >= limits.processWarningCpuPercent ? (prev?.cpuSince ?? this.last) : null;
      const memorySince =
        memory >= limits.processWarningMemoryMiB ? (prev?.memorySince ?? now) : null;
      next.set(key, { cpuTimeMs: sample.cpuTimeMs, cpuSince, memorySince });
      const reasons = [];
      if (cpuSince !== null && now - cpuSince >= 30000)
        reasons.push(`${Math.round(cpu)}% CPU (limit ${limits.processWarningCpuPercent}%)`);
      if (memorySince !== null && now - memorySince >= 30000)
        reasons.push(
          `${Math.round(memory)} MiB resident (limit ${limits.processWarningMemoryMiB} MiB)`,
        );
      if (reasons.length) alerts.push(`PID ${sample.pid}: ${reasons.join(", ")}`);
    }
    this.previous = next;
    this.last = now;
    if (!alerts.length || now < this.cooldownUntil) return;
    this.cooldownUntil = now + 600000;
    return `Automated T3 resource warning. Processes attributed to this thread exceeded a threshold for at least 30 seconds. ${alerts.slice(0, 3).join(". ")}. Investigate with t3_resource_usage and verify current ownership and process identity. Protect system responsiveness by reducing concurrency or safely pausing or restarting your own task if needed. This warning grants no additional permissions. Preserve user work.`;
  }
}

export const startProcessWarnings = Effect.fn("startProcessWarnings")(function* (
  active: Effect.Effect<Set<ThreadId>>,
  notify: (id: ThreadId, text: string) => Effect.Effect<void>,
) {
  const client = yield* Effect.serviceOption(NativeTelemetryClient);
  const service = yield* Effect.serviceOption(ServerSettingsService);
  if (Option.isNone(client) || Option.isNone(service)) return;
  const monitor = client.value;
  const { processes } = yield* AgentScope;
  const trackers = new Map<ThreadId, ProcessWarningTracker>();
  let config = "";
  const poll = Effect.gen(function* () {
    const settings = yield* service.value.getSettings;

    if (!settings.processWarningsEnabled) {
      trackers.clear();
      return;
    }
    const ids = yield* active;
    const now = yield* Clock.currentTimeMillis;
    for (const [id, tracker] of trackers)
      if (!ids.has(id) && tracker.idle(now)) trackers.delete(id);
    if (!ids.size || !(yield* monitor.capabilities).threadMarkers) return;
    const { snapshot, generation } = yield* monitor.sampleNow;
    const signature = [
      generation,
      settings.processWarningCpuPercent,
      settings.processWarningMemoryMiB,
    ].join(":");
    if (signature !== config) {
      trackers.clear();
      config = signature;
    }
    for (const id of ids) {
      const tracker = trackers.get(id) ?? new ProcessWarningTracker();
      trackers.set(id, tracker);
      const message = tracker.update(
        snapshot.sampledAtUnixMs,
        ownedProcesses(snapshot.processes, processes?.roots, id),
        settings,
      );
      if (message) yield* notify(id, message).pipe(Effect.forkScoped);
    }
  });
  yield* Effect.sleep("5 seconds").pipe(
    Effect.andThen(poll),
    Effect.catchCause(() => Effect.sync(() => trackers.clear())),
    Effect.forever,
    Effect.forkScoped,
  );
});
