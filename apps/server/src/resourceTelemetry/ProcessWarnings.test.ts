import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { type ResourceMonitorProcessSample } from "@t3tools/contracts/resourceTelemetry";
import { describe, it, expect } from "@effect/vitest";
import * as TestClock from "effect/testing/TestClock";
import * as Layer from "effect/Layer";
import * as Effect from "effect/Effect";
import * as ServerSettings from "../serverSettings.ts";
import * as Native from "./NativeTelemetryClient.ts";
import { startProcessWarnings, ProcessWarningTracker } from "./ProcessWarnings.ts";
import { ownedProcesses } from "./ThreadResources.ts";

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
const limits = DEFAULT_SERVER_SETTINGS;
describe("process warnings", () => {
  it("defaults off and reports sustained per-core CPU without exposing command lines", () => {
    expect(limits.processWarningsEnabled).toBe(false);
    const tracker = new ProcessWarningTracker();
    for (let t = 0; t < 30; t += 5)
      expect(tracker.update(t * 1000, [sample(t)], limits)).toBeUndefined();
    const alert = tracker.update(30000, [sample(30)], limits);
    expect(alert).toContain("PID 123: 320% CPU");
    expect(alert).not.toContain("private");
    expect(tracker.update(35000, [sample(35)], limits)).toBeUndefined();
  });
  it("resets on PID reuse, recovery and sample gaps, then warns for sustained RSS", () => {
    const tracker = new ProcessWarningTracker();
    const settings = { ...limits, processWarningMemoryMiB: 50 };
    const tick = (t: number) =>
      tracker.update(
        t * 1000,
        [
          sample(t, {
            cpuTimeMs: 0,
            startTimeMs: t < 25 ? 1 : 2,
            residentBytes: t === 50 ? 0 : 60 * 1024 ** 2,
          }),
        ],
        settings,
      );
    for (const t of [0, 10, 20, 25, 35, 45, 50, 55, 65, 75, 110, 120, 130])
      expect(tick(t)).toBeUndefined();
    expect(tick(140)).toContain("60 MiB resident");
  });
  it("excludes sibling threads and unmarked shared roots", () => {
    const threadId = ThreadId.make("target");
    const samples = [
      sample(0, { pid: 1 }),
      sample(0, { pid: 2, ppid: 1, threadMarker: threadId }),
      sample(0, { pid: 3, ppid: 2 }),
      sample(0, { pid: 4, ppid: 2, threadMarker: "other" }),
    ];
    expect(ownedProcesses(samples, undefined, threadId).map((p) => p.pid)).toEqual([2, 3]);
  });
});

it.effect("samples only while enabled and routes a warning to the owning active thread", () => {
  let sequence = 0;
  const owner = ThreadId.make("owner");
  const received: ThreadId[] = [];
  return Effect.gen(function* () {
    const service = yield* ServerSettings.ServerSettingsService;
    yield* startProcessWarnings(Effect.succeed(new Set([owner, ThreadId.make("other")])), (id) =>
      Effect.sync(() => {
        received.push(id);
      }),
    );
    yield* TestClock.adjust("10 seconds");
    expect(sequence).toBe(0);
    yield* service.updateSettings({ processWarningsEnabled: true });
    yield* TestClock.adjust("40 seconds");
    expect(received).toEqual([owner]);
    const count = sequence;
    yield* service.updateSettings({ processWarningsEnabled: false });
    yield* TestClock.adjust("10 seconds");
    expect(sequence).toBe(count);
  }).pipe(
    Effect.provide(
      Layer.merge(
        ServerSettings.layerTest(),
        Native.layerTest({
          capabilities: Effect.succeed({
            cumulativeCpuTime: true,
            currentCpuPercent: true,
            residentMemory: true,
            virtualMemory: true,
            ioBytes: true,
            processStartTime: true,
            processTree: true,
            threadMarkers: true,
          }),
          sampleNow: Effect.sync(() => ({
            generation: 1,
            snapshot: {
              version: 3 as const,
              type: "snapshot" as const,
              sequence: ++sequence,
              sampledAtUnixMs: sequence * 5000,
              collectionDurationMicros: 1,
              scannedProcessCount: 1,
              retainedProcessCount: 1,
              inaccessibleProcessCount: 0,
              processes: [sample(sequence * 5, { threadMarker: owner })],
            },
          })),
        }),
      ),
    ),
  );
});
