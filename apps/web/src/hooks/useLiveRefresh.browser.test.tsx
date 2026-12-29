import { describe, expect, it, vi } from "vite-plus/test";

import { OwnerWindowContext } from "../lib/ownerWindow";
import { act, fakeTimers, render } from "../../test/render";
import { usePullRequestChecksRefresh } from "./usePullRequestChecksRefresh";
import { LIVE_REFRESH_MIN_INTERVAL_MS, useLiveRefresh } from "./useLiveRefresh";

function Probe(props: {
  readonly refresh: (() => boolean | void) | null;
  readonly viewKey: string;
  readonly enabled?: boolean;
  readonly keepRefreshing?: boolean;
  readonly intervalMs?: number | null;
  readonly refreshOnShow?: boolean;
}) {
  useLiveRefresh(props.refresh, {
    key: props.viewKey,
    keepRefreshing: props.keepRefreshing ?? false,
    enabled: props.enabled ?? true,
    ...(props.intervalMs !== undefined ? { intervalMs: props.intervalMs } : {}),
    ...(props.refreshOnShow !== undefined ? { refreshOnShow: props.refreshOnShow } : {}),
  });
  return null;
}

describe("useLiveRefresh", () => {
  it("polls queued checks on the PR page and pauses while hidden", async () => {
    using _timers = fakeTimers({ now: 1_000_000 });
    const refresh = vi.fn();
    function Checks() {
      usePullRequestChecksRefresh({
        key: "queued-page",
        refresh,
        enabled: true,
        livePage: true,
        checks: [{ name: "build", status: "pending", queued: true, url: null, description: null }],
      });
      return null;
    }
    using visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    await using _screen = await render(<Checks />, { router: false });
    await act(() => vi.advanceTimersByTime(18_000));
    expect(refresh).toHaveBeenCalledTimes(1);
    const change = (state: DocumentVisibilityState) => {
      visibility.mockReturnValue(state);
      document.dispatchEvent(new Event("visibilitychange"));
    };
    await act(() => change("hidden"));
    await act(() => vi.advanceTimersByTime(7 * 60_000));
    expect(refresh).toHaveBeenCalledTimes(1);
    await act(() => change("visible"));
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("keeps a visible dashboard current beyond the normal idle cutoff", async () => {
    using _timers = fakeTimers({ now: 1_000_000 });
    const dashboard = vi.fn();
    const ordinary = vi.fn();
    await using _screen = await render(
      <>
        <Probe refresh={dashboard} viewKey="dashboard" intervalMs={35_000} keepRefreshing />
        <Probe refresh={ordinary} viewKey="ordinary" intervalMs={35_000} />
      </>,
      { router: false },
    );
    await act(() => vi.advanceTimersByTime(420_000));
    expect(dashboard).toHaveBeenCalledTimes(12);
    expect(ordinary).toHaveBeenCalledTimes(10);
  });

  it("does not charge skipped reads against the focus cooldown", async () => {
    using _timers = fakeTimers({ now: 1_000_000 });
    const refresh = vi.fn(() => false);
    await using _screen = await render(
      <Probe refresh={refresh} viewKey="busy" intervalMs={18_000} keepRefreshing />,
      { router: false },
    );
    await act(() => vi.advanceTimersByTime(18_000));
    await act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("with refreshOnShow, reads on every show unless it read within the floor", async () => {
    const refresh = vi.fn();
    // The first enable reads the clock.
    using _timers = fakeTimers({ now: 1_000_000 });
    const probe = (enabled: boolean) => (
      <Probe refresh={refresh} viewKey="show" enabled={enabled} refreshOnShow intervalMs={null} />
    );
    // A bare hook probe; nothing here navigates.
    await using screen = await render(probe(true), { router: false });
    expect(refresh).toHaveBeenCalledTimes(1);

    await screen.rerender(probe(false));
    await act(() => vi.advanceTimersByTime(LIVE_REFRESH_MIN_INTERVAL_MS - 1));
    await screen.rerender(probe(true));
    expect(refresh).toHaveBeenCalledTimes(1);

    await screen.rerender(probe(false));
    await act(() => vi.advanceTimersByTime(1));
    await screen.rerender(probe(true));
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("with intervalMs null, never refreshes on a timer", async () => {
    const periodic = vi.fn();
    const untimed = vi.fn();
    // The interaction clock starts when the first view mounts.
    using _timers = fakeTimers({ now: 1_000_000 });
    await using _screen = await render(
      <>
        <Probe refresh={periodic} viewKey="periodic" intervalMs={60_000} />
        <Probe refresh={untimed} viewKey="untimed" intervalMs={null} />
      </>,
      // A bare hook probe; nothing here navigates.
      { router: false },
    );

    // Past the default 5 minute interval, but inside the 6 minute idle cutoff.
    await act(() => vi.advanceTimersByTime(5.5 * 60_000));

    expect(periodic).toHaveBeenCalledTimes(5);
    expect(untimed).not.toHaveBeenCalled();
  });

  it("follows focus and interaction in the pop-out that shows it", async () => {
    const popout = window.open("about:blank", "", "popup,width=480,height=320");
    if (!popout) throw new Error("expected a pop-out window");
    try {
      const refresh = vi.fn();
      // The interaction clock starts when the first view mounts.
      using _timers = fakeTimers({ now: 1_000_000 });
      // A bare hook probe; nothing here navigates.
      await using _screen = await render(
        <OwnerWindowContext value={popout}>
          <Probe refresh={refresh} viewKey="popout" />
        </OwnerWindowContext>,
        { router: false },
      );

      await act(() => vi.advanceTimersByTime(LIVE_REFRESH_MIN_INTERVAL_MS));
      await act(() => void popout.dispatchEvent(new Event("focus")));
      expect(refresh).toHaveBeenCalledTimes(1);

      await act(() => vi.advanceTimersByTime(5 * 60_000 - LIVE_REFRESH_MIN_INTERVAL_MS));
      expect(refresh).toHaveBeenCalledTimes(2);
      await act(() => void popout.document.dispatchEvent(new Event("pointermove")));
      await act(() => vi.advanceTimersByTime(5 * 60_000));
      expect(refresh).toHaveBeenCalledTimes(3);

      // Work in the main window keeps the pop-out beside it refreshing.
      await act(() => void document.dispatchEvent(new Event("pointermove")));
      await act(() => vi.advanceTimersByTime(5 * 60_000));
      expect(refresh).toHaveBeenCalledTimes(4);

      await act(() => vi.advanceTimersByTime(LIVE_REFRESH_MIN_INTERVAL_MS));
      await act(() => void window.dispatchEvent(new Event("focus")));
      expect(refresh).toHaveBeenCalledTimes(5);
    } finally {
      popout.close();
    }
  });
});
