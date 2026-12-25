import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { ServerSettings, type ClientSettings } from "@t3tools/contracts/settings";
import { fromLenientJson } from "@t3tools/shared/schemaJson";
import * as Electron from "electron";
import * as ElectronApp from "./electron/ElectronApp.ts";
import * as DesktopEnvironment from "./app/DesktopEnvironment.ts";
import * as DesktopClientSettings from "./settings/DesktopClientSettings.ts";

// This assertion belongs to the desktop process, independent of windows and remote servers.
export const desktopClientSettings = Layer.effect(
  DesktopClientSettings.DesktopClientSettings,
  Effect.gen(function* () {
    const settings = yield* DesktopClientSettings.make;
    // A local macOS preference can opt this Mac in before the first launch. Once the
    // client saves its settings, the normal switch owns the preference.
    const { platform, stateDir, serverSettingsPath } = yield* DesktopEnvironment.DesktopEnvironment;
    const localOptIn = () =>
      platform === "darwin" &&
      Electron.systemPreferences.getUserDefault("KeepAwakeWhileOpen", "boolean");
    const get = settings.get.pipe(
      Effect.map((saved) =>
        localOptIn()
          ? Option.map(saved, (value) => ({ ...value, keepAwakeWhileOpen: true }))
          : saved,
      ),
    );
    let blocker:
      | { id: number; mode: "prevent-display-sleep" | "prevent-app-suspension" }
      | undefined;
    let written = false;
    let client: ClientSettings | undefined;
    let agentWake = false;
    const apply = () =>
      Effect.sync(() => {
        const mode = !client?.keepAwakeWhileOpen
          ? undefined
          : platform === "darwin" && agentWake && client.keepDisplayAwakeWhileOpen
            ? "prevent-display-sleep"
            : "prevent-app-suspension";
        if (blocker?.mode === mode) return;
        const old = blocker;
        blocker = mode ? { mode, id: Electron.powerSaveBlocker.start(mode) } : undefined;
        if (old) Electron.powerSaveBlocker.stop(old.id);
      });
    const configure = (value: ClientSettings | undefined) =>
      Effect.suspend(() => {
        client = value;
        return apply();
      });
    yield* Effect.addFinalizer(() => configure(undefined));

    // The agent switch belongs to the local server. Watch the parent directory so
    // atomic settings saves also take effect with all renderer windows closed.
    if (platform === "darwin") {
      const fs = yield* FileSystem.FileSystem;
      const decode = Schema.decodeUnknownEffect(
        fromLenientJson(
          Schema.Struct({
            keepAwakeWhileAgentsWork: ServerSettings.fields.keepAwakeWhileAgentsWork,
          }),
        ),
      );
      const refresh = fs.readFileString(serverSettingsPath).pipe(
        Effect.catchTags({
          PlatformError: (error) =>
            error.reason._tag === "NotFound" ? Effect.succeed("{}") : Effect.fail(error),
        }),
        Effect.flatMap(decode),
        Effect.map((settings) => settings.keepAwakeWhileAgentsWork),
        Effect.orElseSucceed(() => false),
        Effect.flatMap((enabled) => {
          agentWake = enabled;
          return apply();
        }),
      );
      yield* Effect.forkScoped(
        Effect.gen(function* () {
          yield* refresh;
          yield* fs.watch(stateDir).pipe(
            Stream.filter(
              (event) => event.path === "settings.json" || event.path === serverSettingsPath,
            ),
            Stream.debounce("80 millis"),
            Stream.runForEach(() => refresh),
          );
        }).pipe(
          Effect.tapError(() => Effect.logWarning("Retrying local sleep settings watch")),
          Effect.retry({ times: 3, schedule: Schedule.spaced("30 seconds") }),
          Effect.catch(() => refresh.pipe(Effect.repeat(Schedule.spaced("1 minute")))),
        ),
      );
    }
    const app = yield* ElectronApp.ElectronApp;
    yield* Effect.forkScoped(
      app.whenReady.pipe(
        Effect.andThen(get),
        Effect.flatMap((saved) =>
          !written && Option.isSome(saved) ? configure(saved.value) : Effect.void,
        ),
        Effect.catch((error) =>
          Effect.logWarning("Could not restore the desktop sleep preference", error),
        ),
      ),
    );
    return DesktopClientSettings.DesktopClientSettings.of({
      get,
      set: Effect.fn("desktop.saveClientPreferences")(function* (value) {
        yield* settings.set(value);
        if (localOptIn()) Electron.systemPreferences.removeUserDefault("KeepAwakeWhileOpen");
        written = true;
        yield* configure(value);
      }),
    });
  }),
);
