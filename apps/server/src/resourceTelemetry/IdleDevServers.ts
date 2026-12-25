import { type ResourceMonitorProcessSample } from "@t3tools/contracts/resourceTelemetry";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { AgentScope, type AgentProcess } from "@t3tools/shared/AgentScope";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { ServerSettingsService } from "../serverSettings.ts";
import {
  signalVerified,
  protectedBranches,
  AgentActivity,
  verifyCleanup,
  agentTree,
} from "./AgentResources.ts";
import { NativeTelemetryClient } from "./NativeTelemetryClient.ts";

const idleMs = 30 * 60_000;

// Outbound database and cache connections are normal even on an unused server.
export function idleListeners(output: string): string | null {
  const listeners = new Set<string>();
  const connections = new Set<string>();
  for (const file of output.split(/^f\d+$/m).slice(1)) {
    const port = /^n[^\n]*?:(\d+)(?:->|$)/m.exec(file)?.[1];
    if (!port || !/^TST=/m.test(file)) return null;
    if (/^TST=LISTEN$/m.test(file)) listeners.add(port);
    else connections.add(port);
  }
  if (!listeners.size || [...listeners].some((port) => connections.has(port))) return null;
  return [...listeners].sort().join(",");
}

export function devServers(
  samples: readonly ResourceMonitorProcessSample[],
  roots: ReadonlyMap<number, AgentProcess>,
  active: ReadonlySet<string>,
) {
  const groups = new Map<number, ResourceMonitorProcessSample[]>();
  const tree = agentTree(samples, roots);
  const protectedPids = protectedBranches(tree);
  for (const { process: child, root } of tree) {
    if (root) continue;
    const parent = groups.get(child.ppid);
    if (parent) {
      parent.push(child);
      groups.set(child.pid, parent);
    } else if (child.devServer && child.startTimeMs > 0) {
      groups.set(child.pid, [child]);
    }
  }
  return [...new Set(groups.values())].flatMap(([launcher, ...children]) => {
    if (!launcher) return [];
    // A shell can export the marker after exec. Only infer it from another recognized
    // server in that launcher's own tree, and reject mixed ownership.
    const threadMarker =
      launcher.threadMarker ?? children.find((p) => p.devServer && p.threadMarker)?.threadMarker;
    if (
      protectedPids.has(launcher.pid) ||
      children.some((p) => protectedPids.has(p.pid)) ||
      !threadMarker ||
      active.has(threadMarker) ||
      children.some((p) => p.threadMarker && p.threadMarker !== threadMarker)
    )
      return [];
    return [[{ ...launcher, threadMarker }, ...children]];
  });
}

// macOS may hide the environment of system wrappers. devServers has already
// rejected explicit exemptions and checked the recognized descendants' ownership.
export function verifiedIdleTargets(
  before: readonly ResourceMonitorProcessSample[],
  after: readonly ResourceMonitorProcessSample[],
) {
  const stable = (rows: readonly ResourceMonitorProcessSample[]) =>
    rows.filter((p) => p.name !== "sleep");
  const identities = new Map(stable(before).map((p) => [p.pid, p]));
  const current = stable(after);
  if (current.length !== identities.size || after.some((p) => p.cleanupAllowed === false))
    return [];
  for (const p of current) {
    const old = identities.get(p.pid);
    if (
      !old ||
      !p.startTimeMs ||
      old.startTimeMs !== p.startTimeMs ||
      old.ppid !== p.ppid ||
      old.name !== p.name ||
      old.threadMarker !== p.threadMarker
    )
      return [];
  }
  return current.reverse();
}

export class IdleServerTimer {
  private since = 0;
  private last = 0;
  private cpu = 0;
  private writes = 0;
  private signature = "";
  ready(now: number, tree: readonly ResourceMonitorProcessSample[], ports: string) {
    // Shell wrappers often use a fresh sleep process for each heartbeat.
    const stable = tree.filter((p) => p.name !== "sleep");
    const signature =
      ports +
      ":" +
      stable
        .map((p) => p.pid + "@" + p.startTimeMs)
        .sort()
        .join(",");
    const cpu = stable.reduce((total, p) => total + p.cpuTimeMs, 0);
    const writes = stable.reduce((total, p) => total + p.ioWriteBytes, 0);
    const elapsed = now - this.last;
    if (
      elapsed <= 0 ||
      elapsed > 45_000 ||
      signature !== this.signature ||
      cpu < this.cpu ||
      cpu - this.cpu > elapsed * 0.02 ||
      writes < this.writes ||
      writes - this.writes > 1024 * 1024
    )
      this.since = now;
    this.signature = signature;
    this.cpu = cpu;
    this.writes = writes;
    this.last = now;
    return now - this.since >= idleMs;
  }
}

export const startIdleDevServers = Effect.fn("startIdleDevServers")(function* (
  active: Effect.Effect<Set<ThreadId>>,
) {
  if ((yield* HostProcess.Platform) !== "darwin") return;
  const activity = Option.getOrUndefined(yield* Effect.serviceOption(AgentActivity));
  const settings = Option.getOrUndefined(yield* Effect.serviceOption(ServerSettingsService));
  const monitor = Option.getOrUndefined(yield* Effect.serviceOption(NativeTelemetryClient));
  const spawner = Option.getOrUndefined(
    yield* Effect.serviceOption(ChildProcessSpawner.ChildProcessSpawner),
  );
  const roots = (yield* AgentScope).processes?.roots;
  if (!settings || !monitor || !roots || !spawner) return;
  let timers = new Map<string, IdleServerTimer>();
  const listeners = (tree: readonly ResourceMonitorProcessSample[]) =>
    spawner
      .string(
        ChildProcess.make(
          "/usr/sbin/lsof",
          ["-nP", "-a", "-p", tree.map((p) => p.pid).join(","), "-iTCP", "-FpntT"],
          { stdin: "ignore", stderr: "ignore" },
        ),
      )
      .pipe(
        Effect.timeout("3 seconds"),
        Effect.map(idleListeners),
        Effect.orElseSucceed(() => null),
      );
  const poll = Effect.gen(function* () {
    const previous = timers;
    timers = new Map();
    if (
      !roots.size ||
      !(yield* settings.getSettings).idleDevServerCleanup ||
      !(yield* monitor.capabilities).threadMarkers
    )
      return;
    const { snapshot, generation } = yield* monitor.sampleNow;
    const attempted: ResourceMonitorProcessSample[] = [];
    const groups = devServers(snapshot.processes, roots, yield* active);
    for (const tree of groups) {
      const server = tree[0]!;
      const ports = yield* listeners(tree);
      if (!ports) continue;
      const key = [generation, server.threadMarker, server.pid, server.startTimeMs].join(":");
      const timer = previous.get(key) ?? new IdleServerTimer();
      if (!timer.ready(snapshot.sampledAtUnixMs, tree, ports)) {
        timers.set(key, timer);
        continue;
      }
      // Recheck identity, ownership, clients and settings immediately before graceful shutdown.
      const fresh = yield* monitor.sampleNow;
      if (fresh.generation !== generation) return;
      const verified = devServers(fresh.snapshot.processes, roots, yield* active).find(
        ([p]) =>
          p?.pid === server.pid &&
          p.startTimeMs === server.startTimeMs &&
          p.threadMarker === server.threadMarker,
      );
      if (
        !verified ||
        (yield* listeners(verified)) !== ports ||
        !(yield* settings.getSettings).idleDevServerCleanup ||
        !server.threadMarker ||
        (yield* active).has(ThreadId.make(server.threadMarker))
      )
        continue;
      const targets = verifiedIdleTargets(tree, verified);
      if (!targets.length) {
        timers.set(key, timer);
        continue;
      }
      attempted.push(...targets);
      yield* signalVerified(targets);
    }
    yield* verifyCleanup(monitor, activity, attempted);
  });
  yield* Effect.sleep("30 seconds").pipe(
    Effect.andThen(poll),
    Effect.catchCause(() => Effect.sync(() => timers.clear())),
    Effect.forever,
    Effect.forkScoped,
  );
});
