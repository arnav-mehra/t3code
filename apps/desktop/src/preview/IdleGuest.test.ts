import { it, expect, vi } from "vite-plus/test";
import { idleGuest } from "./IdleGuest.ts";

it("freezes only idle hidden pages, wakes on activation and cancels on disposal", async () => {
  vi.useFakeTimers();
  try {
    let busy = false;
    let playing = true;
    const sendCommand = vi.fn(async () => undefined);
    const guest = idleGuest(
      {
        isDestroyed: () => false,
        isLoading: () => false,
        isBeingCaptured: () => false,
        getBackgroundThrottling: () => true,
        isCurrentlyAudible: () => playing,
        isDevToolsOpened: () => false,
        executeJavaScript: vi.fn(),
        debugger: { sendCommand, isAttached: () => true, attach: vi.fn(), detach: vi.fn() },
      },
      () => busy,
    );
    guest.reset();
    await vi.advanceTimersByTimeAsync(600000);
    expect(sendCommand).not.toHaveBeenCalled();
    playing = false;
    await vi.advanceTimersByTimeAsync(599999);
    expect(sendCommand).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(sendCommand).toHaveBeenCalledWith("Page.setWebLifecycleState", { state: "frozen" });
    busy = true;
    guest.reset();
    expect(sendCommand).toHaveBeenLastCalledWith("Page.setWebLifecycleState", { state: "active" });
    busy = false;
    guest.reset();
    guest.dispose();
    await vi.advanceTimersByTimeAsync(600000);
    expect(sendCommand).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});
