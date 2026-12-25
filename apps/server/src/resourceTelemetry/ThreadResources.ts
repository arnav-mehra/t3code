import type { ResourceMonitorProcessSample } from "@t3tools/contracts/resourceTelemetry";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { AgentScope, type AgentProcess } from "@t3tools/shared/AgentScope";
import * as Effect from "effect/Effect";

import { cleanupTargets } from "./AgentResources.ts";
import { processIdentityKey } from "./Model.ts";
import { NativeTelemetryClient, NativeTelemetryUnavailable } from "./NativeTelemetryClient.ts";

const round = (value: number) => Math.round(value * 10) / 10;
const mib = (bytes: number) => round(bytes / 1024 ** 2);

export function ownedProcesses(
  samples: ReadonlyArray<ResourceMonitorProcessSample>,
  roots: ReadonlyMap<number, AgentProcess> | undefined,
  threadId: ThreadId,
) {
  const children = new Map<number, ResourceMonitorProcessSample[]>();
  for (const sample of samples) {
    const siblings = children.get(sample.ppid) ?? [];
    siblings.push(sample);
    children.set(sample.ppid, siblings);
  }

  // Codex shares one server. Only its marked shells and their descendants belong to a thread.
  const queue = [{ pid: process.pid, owned: false, startTimeMs: 0 }];
  const seen = new Set<number>();
  const result = [];
  for (const parent of queue) {
    if (seen.has(parent.pid)) continue;
    seen.add(parent.pid);
    for (const sample of children.get(parent.pid) ?? []) {
      if (sample.startTimeMs < parent.startTimeMs) continue;
      const root = roots?.get(sample.pid);
      const owned =
        root && sample.startTimeMs <= root.registeredAt
          ? root.threadId === threadId
          : sample.threadMarker === undefined
            ? parent.owned
            : sample.threadMarker === threadId;
      if (owned) result.push(sample);
      queue.push({ pid: sample.pid, owned, startTimeMs: sample.startTimeMs });
    }
  }
  return result;
}

interface Reading {
  readonly sample: ResourceMonitorProcessSample;
  readonly peakBytes: number;
  readonly cpuPercent: number | null;
  readonly measuredCpuMs: number;
}

export const readThreadUsage = Effect.fn("ThreadResources.readThreadUsage")(function* (
  threadId: ThreadId,
  seconds: 1 | 10,
  sortBy: "cpu" | "memory",
  inspector = false,
) {
  const monitor = yield* NativeTelemetryClient;
  const { processes } = yield* AgentScope;
  if (!(yield* monitor.capabilities).threadMarkers) {
    return yield* new NativeTelemetryUnavailable({ reason: "Thread markers unavailable" });
  }
  const stoppable = new Set<number>();
  let latest = new Map<string, Reading>();
  let start = 0;
  let end = 0;
  let peakBytes = 0;
  let totalBytes = 0;
  let totalCpuMs = 0;
  let currentCpu = 0;
  let missingCpuCount = 0;
  let incompleteAverage = false;
  let measuredAnyCpu = false;
  for (let index = 0; index <= seconds; index++) {
    if (index > 0) yield* Effect.sleep("1 second");
    const { snapshot } = yield* monitor.sampleNow;
    if (inspector && index === seconds && processes) {
      for (const p of cleanupTargets(
        snapshot.processes,
        processes.roots,
        threadId,
        snapshot.sampledAtUnixMs,
      ))
        stoppable.add(p.pid);
    }
    if (index === 0) start = snapshot.sampledAtUnixMs;
    const elapsed = snapshot.sampledAtUnixMs - end;
    if (elapsed <= 0)
      return yield* new NativeTelemetryUnavailable({ reason: "Invalid sample interval" });
    end = snapshot.sampledAtUnixMs;
    const next = new Map<string, Reading>();
    totalBytes = 0;
    currentCpu = 0;
    missingCpuCount = 0;
    for (const sample of ownedProcesses(snapshot.processes, processes?.roots, threadId)) {
      const key = processIdentityKey(sample.pid, sample.startTimeMs);
      const previous = latest.get(key);
      const delta =
        previous && sample.cpuTimeMs >= previous.sample.cpuTimeMs
          ? sample.cpuTimeMs - previous.sample.cpuTimeMs
          : null;
      const cpuPercent = delta === null ? null : (delta * 100) / elapsed;
      next.set(key, {
        sample,
        peakBytes: Math.max(previous?.peakBytes ?? 0, sample.residentBytes),
        cpuPercent,
        measuredCpuMs: (previous?.measuredCpuMs ?? 0) + (delta ?? 0),
      });
      totalBytes += sample.residentBytes;
      totalCpuMs += delta ?? 0;
      currentCpu += cpuPercent ?? 0;
      if (cpuPercent === null) missingCpuCount++;
      else measuredAnyCpu = true;
    }
    if (index > 0 && (missingCpuCount > 0 || latest.size !== next.size)) {
      incompleteAverage = true;
    }
    peakBytes = Math.max(peakBytes, totalBytes);
    latest = next;
  }

  const windowMs = end - start;
  const rows = [...latest.values()].sort((left, right) => {
    const cpu = (right.cpuPercent ?? -1) - (left.cpuPercent ?? -1);
    const memory = right.sample.residentBytes - left.sample.residentBytes;
    return sortBy === "memory" ? memory || cpu : cpu || memory;
  });
  return {
    windowMs,
    processCount: rows.length,
    cpuPercent: missingCpuCount === rows.length && rows.length > 0 ? null : round(currentCpu),
    missingCpuCount,
    incompleteAverage,
    averageCpuPercent:
      incompleteAverage && !measuredAnyCpu ? null : round((totalCpuMs * 100) / windowMs),
    memoryMiB: mib(totalBytes),
    peakMemoryMiB: mib(peakBytes),
    truncated: rows.length > 25,
    processes: rows.slice(0, 25).map(({ sample, cpuPercent, measuredCpuMs, peakBytes }) => ({
      startTimeMs: sample.startTimeMs,
      canStop: stoppable.has(sample.pid),
      pid: sample.pid,
      ppid: sample.ppid,
      name: sample.name.slice(0, 128),
      uptimeSeconds: Math.floor(sample.runTimeMs / 1000),
      cpuPercent: cpuPercent === null ? null : round(cpuPercent),
      averageCpuPercent: cpuPercent === null ? null : round((measuredCpuMs * 100) / windowMs),
      memoryMiB: mib(sample.residentBytes),
      peakMemoryMiB: mib(peakBytes),
    })),
  };
});
