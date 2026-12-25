import type {
  ResourceMonitorProcessSample,
  ResourceMonitorSnapshotEvent,
} from "@t3tools/contracts/resourceTelemetry";
import type { ServerSettings } from "@t3tools/contracts/settings";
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
    survivors?: Set<string>;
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

export function protectedBranches(tree: ReturnType<typeof agentTree>) {
  const protectedPids = new Set<number>();
  for (const { process: p } of tree) {
    if (p.cleanupAllowed === false || protectedPids.has(p.ppid)) protectedPids.add(p.pid);
  }
  return protectedPids;
}

// Require explicit ownership. A shared provider's MCP helpers can inherit the T3
// marker too, but only Codex command shells also carry CODEX_THREAD_ID.
export function cleanupTargets(
  samples: readonly ResourceMonitorProcessSample[],
  roots: Roots,
  threadId: string,
  cutoff: number,
) {
  const tree = agentTree(samples, roots);
  const providers = new Map<number, AgentProcess>();
  const blocked = protectedBranches(tree);
  const eligible = new Map<number, ResourceMonitorProcessSample>();
  for (const { process: p, root } of tree) {
    const provider = root ? roots.get(p.pid) : providers.get(p.ppid);
    if (!provider) continue;
    providers.set(p.pid, provider);
    if (root) {
      blocked.add(p.pid);
      continue;
    }
    if (
      blocked.has(p.pid) ||
      !p.cleanupAllowed ||
      (p.threadMarker && p.threadMarker !== threadId) ||
      (provider.threadId && provider.threadId !== threadId) ||
      (provider.agent === "codex" && !p.codexShell) ||
      p.startTimeMs <= 0 ||
      p.startTimeMs > cutoff
    ) {
      blocked.add(p.pid);
      continue;
    }
    if (p.threadMarker === threadId) eligible.set(p.pid, p);
  }
  // Protect ancestors of exempt or mixed-owner work from signal forwarding.
  const targets = [];
  for (const { process: p } of tree.reverse()) {
    if (blocked.has(p.pid)) blocked.add(p.ppid);
    else if (eligible.has(p.pid)) targets.push(p);
  }
  return targets;
}

// Both callers supply freshly verified identities in child-before-parent order.
export const signalVerified = (targets: readonly ResourceMonitorProcessSample[]) =>
  Effect.forEach(
    targets,
    (p) =>
      Effect.try({
        try: () => process.kill(p.pid, "SIGTERM"),
        catch: () => ({ _tag: "ThreadProcessSignalFailed" as const }),
      }).pipe(Effect.ignore),
    { discard: true },
  );

export const stopThreadProcesses = Effect.fn("stopThreadProcesses")(function* (
  threadId: string,
  cutoff: number,
  roots: Roots | undefined,
  monitor: NativeTelemetryClient["Service"] | undefined,
  active: Effect.Effect<ReadonlySet<string>> | undefined,
  verify?: (targets: readonly ResourceMonitorProcessSample[]) => Effect.Effect<unknown>,
) {
  if (
    !roots?.size ||
    !monitor ||
    !active ||
    (yield* active).has(threadId) ||
    !(yield* monitor.capabilities).threadMarkers
  )
    return;
  const first = yield* monitor.sampleNow;
  const initial = new Map(
    cleanupTargets(first.snapshot.processes, roots, threadId, cutoff).map((p) => [p.pid, p]),
  );
  if (!initial.size) return;
  const fresh = yield* monitor.sampleNow;
  if (fresh.generation !== first.generation || (yield* active).has(threadId)) return;
  const attempted = [];
  for (const p of cleanupTargets(fresh.snapshot.processes, roots, threadId, cutoff)) {
    const prior = initial.get(p.pid);
    if (
      !prior ||
      prior.startTimeMs !== p.startTimeMs ||
      prior.ppid !== p.ppid ||
      prior.name !== p.name
    )
      continue;
    attempted.push(p);
  }
  yield* signalVerified(attempted);
  if (attempted.length && verify) yield* verify(attempted);
});

export function markSurvivors(
  targets: readonly ResourceMonitorProcessSample[],
  samples: readonly ResourceMonitorProcessSample[],
  survivors: Set<string>,
) {
  const live = new Map(samples.map((p) => [p.pid, p]));
  const remaining = [];
  for (const target of targets) {
    const current = live.get(target.pid);
    if (
      !current ||
      current.startTimeMs !== target.startTimeMs ||
      current.name !== target.name ||
      current.status.toLowerCase() === "zombie"
    )
      continue;
    survivors.add(processIdentityKey(target.pid, target.startTimeMs));
    remaining.push(target.pid);
  }
  while (survivors.size > 512) survivors.delete(survivors.values().next().value!);
  return remaining;
}

export const verifyCleanup = Effect.fn("verifyCleanup")(
  function* (
    monitor: NativeTelemetryClient["Service"] | undefined,
    activity: AgentActivity["Service"] | undefined,
    targets: readonly ResourceMonitorProcessSample[],
  ) {
    if (!monitor || !activity || !targets.length) return;
    yield* Effect.sleep("3 seconds");
    const { snapshot } = yield* monitor.sampleNow.pipe(Effect.timeout("4 seconds"));
    const pids = markSurvivors(targets, snapshot.processes, (activity.survivors ??= new Set()));
    if (pids.length) yield* Effect.logWarning("Processes still running after cleanup", { pids });
  },
  (effect) =>
    effect.pipe(
      Effect.catch((cause) => Effect.logWarning("Could not verify process cleanup", { cause })),
    ),
);
