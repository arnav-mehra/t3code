import type * as Electron from "electron";

const delay = 10 * 60_000;

// Freeze in place. Destroying and reloading a guest loses forms, navigation and in-page state.
export function idleGuest(
  contents: Pick<
    Electron.WebContents,
    | "isDestroyed"
    | "isBeingCaptured"
    | "getBackgroundThrottling"
    | "isLoading"
    | "isCurrentlyAudible"
    | "isDevToolsOpened"
    | "executeJavaScript"
  > & { debugger: Pick<Electron.Debugger, "isAttached" | "sendCommand" | "attach" | "detach"> },
  busy: () => boolean,
  privateGuest = false,
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let frozen = false;
  let attachedHere = false;
  let disposed = false;
  let revision = 0;
  const release = () => {
    if (!attachedHere) return;
    attachedHere = false;
    if (!contents.isDestroyed() && contents.debugger.isAttached()) contents.debugger.detach();
  };
  const wake = () => {
    revision++;
    clearTimeout(timer);
    if (!frozen) return;
    frozen = false;
    if (!contents.isDestroyed() && contents.debugger.isAttached()) {
      void contents.debugger
        .sendCommand("Page.setWebLifecycleState", { state: "active" })
        .catch(() => undefined)
        .finally(() => {
          if (!frozen) release();
        });
    } else release();
  };
  const reset = () => {
    wake();
    if (disposed || contents.isDestroyed()) return;
    // oxlint-disable-next-line effecttsgo/global-timers -- Synchronous Electron guest callbacks own and cancel this timer on detach.
    timer = setTimeout(() => {
      void sleep();
    }, delay);
  };
  const sleep = async () => {
    const current = revision;
    try {
      if (disposed || contents.isDestroyed()) return;
      if (
        busy() ||
        contents.isBeingCaptured() ||
        !contents.getBackgroundThrottling() ||
        contents.isLoading() ||
        contents.isCurrentlyAudible() ||
        contents.isDevToolsOpened()
      ) {
        reset();
        return;
      }
      if (privateGuest) {
        // Never return page contents, only whether Dot is still responding.
        const working = await contents.executeJavaScript(
          'Boolean(document.querySelector("[data-testid=stop-button], [aria-busy=true], .result-streaming"))',
        );
        if (current !== revision || disposed || contents.isDestroyed()) return;
        if (working || contents.debugger.isAttached()) {
          reset();
          return;
        }
        contents.debugger.attach("1.3");
        attachedHere = true;
      }
      if (!contents.debugger.isAttached()) {
        reset();
        return;
      }
      frozen = true;
      await contents.debugger.sendCommand("Page.setWebLifecycleState", { state: "frozen" });
    } catch {
      if (current === revision) {
        frozen = false;
        release();
        reset();
      }
    }
  };
  return {
    reset,
    dispose: () => {
      disposed = true;
      wake();
    },
  };
}
