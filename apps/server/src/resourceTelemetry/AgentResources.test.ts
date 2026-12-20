import {
  DEFAULT_SERVER_SETTINGS,
  type ResourceMonitorProcessSample,
  type ResourceMonitorSnapshotEvent,
} from "@t3tools/contracts";
import { describe, it, expect } from "@effect/vitest";
import { agentTree, LeftoverTracker, budgetReason } from "./AgentResources.ts";
const sample = (
  seconds: number,
  overrides: Partial<ResourceMonitorProcessSample> = {},
): ResourceMonitorProcessSample => ({
  pid: 123,
  ppid: process.pid,
  startTimeMs: 1,
  runTimeMs: seconds * 1000,
  cpuTimeMs: seconds * 3200,
  residentBytes: 0,
  command: "private argument",
  name: "tool",
  status: "running",
  cpuPercent: 0,
  virtualBytes: 0,
  ioReadBytes: 0,
  ioWriteBytes: 0,
  ioSemantics: "storage",
  ...overrides,
});
const roots = new Map([[123, { registeredAt: 10, agent: "codex" }]]);
function snapshot(t: number, startTimeMs = 2, marked = true): ResourceMonitorSnapshotEvent {
  return {
    version: 3,
    type: "snapshot",
    sequence: t,
    ...(marked ? { requestId: "request" } : {}),
    sampledAtUnixMs: t * 1000,
    collectionDurationMicros: 1,
    scannedProcessCount: 4,
    retainedProcessCount: 4,
    inaccessibleProcessCount: 0,
    processes: [
      sample(t),
      sample(t, {
        pid: 200,
        ppid: 123,
        startTimeMs,
        ...(marked ? { threadMarker: "thread" } : {}),
      }),
      sample(t, { pid: 201, ppid: 123 }),
      sample(t, { pid: 202, threadMarker: "thread" }),
    ],
  };
}
describe("agent resources", () => {
  it("excludes terminals, shared provider helpers and live work, and resets on PID reuse", () => {
    const tracker = new LeftoverTracker();
    const tick = (seconds: number, start = 2, active = false, marked = true) => [
      ...tracker.update(snapshot(seconds, start, marked), roots, new Set(active ? ["thread"] : [])),
    ];
    expect(tick(0)).toEqual([]);
    tick(10);
    tick(20);
    expect(tick(30, 2, false, false)).toEqual([200]);
    expect(tick(31, 2, true)).toEqual([]);
    tick(32);
    tick(42);
    tick(52);
    expect(tick(62, 5)).toEqual([]);
    expect(tick(100, 5)).toEqual([]);
  });
  it("ignores reused agent root pids", () => {
    expect(
      agentTree(snapshot(1).processes, new Map([[123, { registeredAt: 0, agent: "codex" }]])),
    ).toEqual([]);
  });
  it("enforces configured aggregate limits independently and only when enabled", () => {
    const settings = {
      ...DEFAULT_SERVER_SETTINGS,
      agentBudgetsEnabled: true,
      agentMaxTurns: 2,
      agentCpuBudget: 600,
      agentMemoryBudget: 8192,
    };
    expect(budgetReason(DEFAULT_SERVER_SETTINGS, 100, 5000, 40000)).toBeUndefined();
    expect(budgetReason(settings, 1, 599, 8191)).toBeUndefined();
    expect(budgetReason(settings, 2, 0, 0)).toContain("concurrency");
    expect(budgetReason(settings, 1, 600, 0)).toContain("CPU");
    expect(budgetReason(settings, 1, 0, 8192)).toContain("memory");
  });
});
