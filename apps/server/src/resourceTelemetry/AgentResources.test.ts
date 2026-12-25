import {
  verifiedIdleTargets,
  devServers,
  idleListeners,
  IdleServerTimer,
} from "./IdleDevServers.ts";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import {
  type ResourceMonitorProcessSample,
  type ResourceMonitorSnapshotEvent,
} from "@t3tools/contracts/resourceTelemetry";
import { describe, it, expect } from "@effect/vitest";
import {
  markSurvivors,
  cleanupTargets,
  agentTree,
  LeftoverTracker,
  budgetReason,
} from "./AgentResources.ts";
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

describe("idle development server safeguards", () => {
  it("only selects marked servers under agent roots outside active turns", () => {
    const server = sample(1, { pid: 200, ppid: 123, devServer: true, threadMarker: "t" });
    const child = sample(1, { pid: 201, ppid: 200, devServer: true, threadMarker: "t" });
    const samples = [sample(1), server, child];
    expect(devServers(samples, roots, new Set())).toEqual([[server, child]]);
    const wrapper = sample(1, { pid: 200, ppid: 123, devServer: true });
    expect(devServers([sample(1), wrapper, child], roots, new Set())).toEqual([[server, child]]);
    expect(devServers([sample(1), wrapper, child], roots, new Set(["t"]))).toEqual([]);
    expect(
      devServers([sample(1), server, { ...child, threadMarker: "other" }], roots, new Set()),
    ).toEqual([]);
    expect(devServers(samples, roots, new Set(["t"]))).toEqual([]);
    expect(devServers(samples, new Map(), new Set())).toEqual([]);
    expect(
      devServers(
        [sample(1), sample(1, { pid: 200, ppid: 123, devServer: true })],
        roots,
        new Set(),
      ),
    ).toEqual([]);
  });
  it("distinguishes inbound clients from outbound database connections", () => {
    const listen = "p123\nf9\nn*:3000\nTST=LISTEN\n";
    expect(idleListeners(listen + "f12\nn127.0.0.1:54321->127.0.0.1:5432\nTST=ESTABLISHED\n")).toBe(
      "3000",
    );
    expect(idleListeners(listen + "f12\nn[::1]:3000->[::1]:54321\nTST=ESTABLISHED\n")).toBeNull();
    expect(idleListeners("")).toBeNull();
  });
  it("requires 30 continuous idle minutes and resets on work, restart or sleep", () => {
    const timer = new IdleServerTimer();
    const read = (t: number, cpuTimeMs = 0, startTimeMs = 1) =>
      timer.ready(t * 1000, [sample(t, { cpuTimeMs, startTimeMs })], "3000");
    for (let i = 0; i < 1800; i += 30) expect(read(i)).toBe(false);
    expect(read(1800)).toBe(true);
    expect(read(1830, 2000)).toBe(false);
    for (let i = 1860; i < 3630; i += 30) read(i, 2000);
    expect(read(3630, 2000, 2)).toBe(false);
    expect(read(7200, 2000, 2)).toBe(false);
  });
});

it("limits lifecycle cleanup to the closing thread's verified commands", () => {
  const child = (pid: number, extra: Partial<ResourceMonitorProcessSample> = {}) =>
    sample(1, {
      pid,
      ppid: 123,
      threadMarker: "thread",
      cleanupAllowed: true,
      codexShell: true,
      ...extra,
    });
  const rows = [
    sample(1),
    child(200),
    child(201, { ppid: 200 }),
    child(202, { threadMarker: "other" }),
    child(203, { codexShell: false }),
    child(204, { startTimeMs: 11 }),
    child(205),
    child(206, { ppid: 205, cleanupAllowed: false }),
    child(207, { ppid: 999 }),
    child(208),
    child(209, { ppid: 208, threadMarker: "other" }),
  ];
  expect(cleanupTargets(rows, roots, "thread", 10).map((p) => p.pid)).toEqual([201, 200]);
});

it("protects Claude MCP helpers and their descendants even if a worker clears the marker", () => {
  const claude = new Map([[123, { registeredAt: 10, agent: "claude", threadId: "t" }]]);
  const helper = sample(1, { pid: 200, ppid: 123, threadMarker: "t", cleanupAllowed: false });
  const worker = sample(1, {
    pid: 201,
    ppid: 200,
    threadMarker: "t",
    devServer: true,
    cleanupAllowed: true,
  });
  const command = sample(1, { pid: 202, ppid: 123, threadMarker: "t", cleanupAllowed: true });
  const rows = [sample(1), helper, worker, command];
  expect(cleanupTargets(rows, claude, "t", 10)).toEqual([command]);
  expect(devServers(rows, claude, new Set())).toEqual([]);
});

it("flags only surviving process identities, ignoring exited, reused and zombie PIDs", () => {
  const targets = [1, 2, 3, 4].map((pid) => sample(1, { pid }));
  const survivors = new Set<string>();
  const observed = [
    sample(2, { pid: 1 }),
    sample(2, { pid: 2, startTimeMs: 20 }),
    sample(2, { pid: 3, status: "Zombie" }),
  ];
  expect(markSurvivors(targets, observed, survivors)).toEqual([1]);
  expect(survivors.size).toBe(1);
});

it("signals an opaque macOS launcher after its verified worker despite sleep heartbeat churn", () => {
  const shell = sample(1, { pid: 200, ppid: 123, name: "bash", devServer: true });
  const worker = sample(1, {
    pid: 201,
    ppid: 200,
    name: "node",
    devServer: true,
    threadMarker: "t",
    cleanupAllowed: true,
  });
  const tree = (pid: number) =>
    devServers(
      [sample(1), shell, worker, sample(1, { name: "sleep", pid, ppid: 200 })],
      roots,
      new Set(),
    )[0]!;
  const before = tree(202),
    after = tree(203);
  expect(verifiedIdleTargets(before, after).map((p) => p.pid)).toEqual([201, 200]);
  expect(verifiedIdleTargets(before, [after[0]!, { ...worker, startTimeMs: 5 }])).toEqual([]);
  expect(verifiedIdleTargets(before, [after[0]!, { ...worker, cleanupAllowed: false }])).toEqual(
    [],
  );
});
