import type {
  ResourceMonitorProcessSample,
  ResourceMonitorSnapshotEvent,
  ServerSettings,
} from "@t3tools/contracts";
import type { AgentProcess } from "@t3tools/shared/AgentScope";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { processIdentityKey } from "./Model.ts";
import type { NativeTelemetryClient } from "./NativeTelemetryClient.ts";

// Keep the activity source scoped to one server. No source means no cleanup candidates.
export class AgentActivity extends Context.Service<
  AgentActivity,
  {
    read?: Effect.Effect<ReadonlySet<string>>;
  }
>()("t3/resourceTelemetry/AgentResources/AgentActivity") {}
export const activityLayer = Layer.effect(
  AgentActivity,
  Effect.sync(() => AgentActivity.of({})),
);

type Roots = ReadonlyMap<number, AgentProcess>;
export function agentTree(samples: readonly ResourceMonitorProcessSample[], roots: Roots) {
  const children = new Map<number, ResourceMonitorProcessSample[]>();
  const queue = [];
  for (const process of samples) {
    const root = roots.get(process.pid);
    if (root && process.startTimeMs <= root.registeredAt) {
      queue.push({ process, owner: root.threadId, root: true });
    } else {
      const group = children.get(process.ppid) ?? [];
      group.push(process);
      children.set(process.ppid, group);
    }
  }
  for (const parent of queue) {
    for (const child of children.get(parent.process.pid) ?? []) {
      if (child.startTimeMs < parent.process.startTimeMs) continue;
      queue.push({ process: child, owner: child.threadMarker ?? parent.owner, root: false });
    }
  }
  return queue;
}

export class LeftoverTracker {
  private lastSample = 0;
  private owners = new Map<string, string>();
  private since = new Map<string, number>();
  update(snapshot: ResourceMonitorSnapshotEvent, roots: Roots, active: ReadonlySet<string>) {
    const now = snapshot.sampledAtUnixMs;
    if (now < this.lastSample || now - this.lastSample > 15000) {
      this.owners.clear();
      this.since.clear();
    }
    this.lastSample = now;
    const owners = new Map<string, string>();
    const next = new Map<string, number>();
    const candidates = new Set<number>();
    for (const { process, root, owner: reported } of agentTree(snapshot.processes, roots)) {
      if (root || !process.startTimeMs) continue;
      // The native monitor only reads thread markers for explicit samples.
      const identity = processIdentityKey(process.pid, process.startTimeMs);
      const owner = snapshot.requestId ? reported : (this.owners.get(identity) ?? reported);
      if (!owner) continue;
      owners.set(identity, owner);
      if (active.has(owner)) continue;
      const key = identity + ":" + owner;
      const since = this.since.get(key) ?? snapshot.sampledAtUnixMs;
      next.set(key, since);
      if (snapshot.sampledAtUnixMs - since >= 30000) candidates.add(process.pid);
    }
    this.owners = owners;
    this.since = next;
    return candidates;
  }
}

export function budgetReason(settings: ServerSettings, count: number, cpu: number, memory: number) {
  if (!settings.agentBudgetsEnabled) return;
  if (count >= settings.agentMaxTurns)
    return `Agent concurrency limit reached (${settings.agentMaxTurns} turns).`;
  if (cpu >= settings.agentCpuBudget)
    return `Agent CPU budget reached (${Math.round(cpu)}% of ${settings.agentCpuBudget}%).`;
  if (memory >= settings.agentMemoryBudget)
    return `Agent memory budget reached (${Math.round(memory)} of ${settings.agentMemoryBudget} MiB).`;
  return;
}

export const checkBudget = Effect.fn("checkBudget")(function* (
  settings: ServerSettings,
  count: number,
  roots: Roots | undefined,
  monitor: NativeTelemetryClient["Service"] | undefined,
) {
  const reason = budgetReason(settings, count, 0, 0);
  if (reason || !settings.agentBudgetsEnabled || !roots?.size || !monitor) return reason;
  const before = yield* monitor.sampleNow;
  yield* Effect.sleep("350 millis");
  const after = yield* monitor.sampleNow;
  const previous = new Map(
    before.snapshot.processes.map((p) => [processIdentityKey(p.pid, p.startTimeMs), p.cpuTimeMs]),
  );
  const elapsed = after.snapshot.sampledAtUnixMs - before.snapshot.sampledAtUnixMs;
  let cpuMs = 0,
    bytes = 0;
  for (const { process: p } of agentTree(after.snapshot.processes, roots)) {
    bytes += p.residentBytes;
    const prior = previous.get(processIdentityKey(p.pid, p.startTimeMs));
    if (prior !== undefined) cpuMs += Math.max(0, p.cpuTimeMs - prior);
  }
  return budgetReason(
    settings,
    count,
    elapsed > 0 ? (cpuMs * 100) / elapsed : 0,
    bytes / 1024 ** 2,
  );
});
