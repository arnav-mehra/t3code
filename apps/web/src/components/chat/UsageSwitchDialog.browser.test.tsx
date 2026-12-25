import { EnvironmentId, ThreadId, RunId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import { expect, it, vi } from "vite-plus/test";
import { act, render } from "../../../test/render";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { UsageSwitchDialog } from "./UsageSwitchDialog";
import { RegistryContext } from "@effect/atom-react";
import { environmentThreadShells } from "../../state/threads";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { makeThreadFixture } from "../../test-fixtures";
import { useComposerDraftStore } from "../../composerDraftStore";
import { usageSwitchBatch } from "./useUsageSwitchBatch";
import { usageSwitchOptions } from "./usageSwitch";

function account(
  id: string,
  usedPercent: number,
  driver = "codex",
  models = ["gpt-5-mini"],
): ServerProvider {
  const checkedAt = "2026-01-01T00:00:00.000Z";
  return {
    instanceId: ProviderInstanceId.make(id),
    driver: ProviderDriverKind.make(driver),
    displayName: id,
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt,
    models: models.map((slug) => ({ slug, name: slug, isCustom: false, capabilities: {} })),
    slashCommands: [],
    skills: [],
    usageLimits: {
      checkedAt,
      windows: [{ id: "weekly", kind: "weekly", label: "Weekly", usedPercent }],
    },
  };
}
const other = account("Other", 0, "claudeAgent", ["claude-opus-4", "claude-haiku-4"]);
function prompt(
  environmentId: string,
  select: () => void,
  providers: ServerProvider[],
  failure: null | { id: string; resetAt: string | null; code: null } = null,
) {
  const entries = deriveProviderInstanceEntries(providers);
  return (
    <UsageSwitchDialog
      environmentId={environmentId}
      autoSelect={vi.fn()}
      select={select}
      source={entries[0]!}
      entries={entries}
      settings={DEFAULT_UNIFIED_SETTINGS}
      model="gpt-5-mini"
      failure={failure}
    />
  );
}
const picker = () =>
  document.querySelector<HTMLSelectElement>("dialog select, [role=dialog] select");
const button = (name: string) =>
  Array.from(document.querySelectorAll("button")).find((b) => b.textContent === name)!;
it("offers a second subscription first and waits for confirmation", async () => {
  const select = vi.fn();
  await using _screen = await render(
    prompt("switch", select, [
      account("First", 100),
      other,
      account("Second", 10),
      account("Empty", 100),
      { ...account("Broken", 0), status: "error", modelsRetained: true },
    ]),
  );
  await vi.waitFor(() => expect(picker()?.value).toBe(JSON.stringify(["Second", "gpt-5-mini"])));
  expect(picker()?.options.length).toBe(3);
  expect(select).not.toHaveBeenCalled();
  await act(() => button("Switch model").click());
  expect(select).toHaveBeenCalledWith("Second", "gpt-5-mini");
});
it("matches a lightweight model on a run failure and respects dismissal", async () => {
  const select = vi.fn();
  const view = () =>
    prompt("dismiss", select, [account("First", 90), other], {
      id: "run",
      resetAt: null,
      code: null,
    });
  await using screen = await render(view());
  await vi.waitFor(() => expect(picker()?.value).toBe(JSON.stringify(["Other", "claude-haiku-4"])));
  await act(() => button("Not now").click());
  await screen.rerender(view());
  await vi.waitFor(() => expect(picker()).toBeNull());
  expect(select).not.toHaveBeenCalled();
});
it("requires a fresh choice if the suggested account runs out", async () => {
  const select = vi.fn();
  const view = (percent: number) =>
    prompt("change", select, [account("First", 100), account("Second", percent), other]);
  await using screen = await render(view(5));
  await vi.waitFor(() => expect(picker()).toBeTruthy());
  await screen.rerender(view(100));
  expect(button("Switch model").disabled).toBe(true);
  expect(select).not.toHaveBeenCalled();
});
it("ignores a past reset and duplicate accounts", async () => {
  const auth = { status: "authenticated" as const, email: "same@example.com" };
  await using screen = await render(
    prompt("past", vi.fn(), [account("First", 10), other], {
      id: "old",
      resetAt: "2020-01-01T00:00:00Z",
      code: null,
    }),
  );
  expect(picker()).toBeNull();
  await screen.rerender(
    prompt("dup", vi.fn(), [
      { ...account("First", 100), auth },
      { ...account("Duplicate", 0), auth },
    ]),
  );
  expect(picker()).toBeNull();
});

it("switches once to a healthy account without resending, respecting fallback priority", async () => {
  const entries = deriveProviderInstanceEntries([
    account("Limited", 100),
    account("Second", 10),
    other,
  ]);
  const select = vi.fn();
  const manual = vi.fn();
  const view = (usageFailover: "account-first" | "fallback-first") => (
    <UsageSwitchDialog
      environmentId="automatic"
      autoSelect={select}
      source={entries[0]!}
      entries={entries}
      model="gpt-5-mini"
      failure={null}
      select={manual}
      settings={{
        ...DEFAULT_UNIFIED_SETTINGS,
        usageFailover,
        fallbackModelSelection: { instanceId: other.instanceId, model: "claude-haiku-4" },
      }}
    />
  );
  await using screen = await render(view("account-first"));
  await vi.waitFor(() => expect(select).toHaveBeenCalledWith("Second", "gpt-5-mini"));
  await screen.rerender(view("account-first"));
  expect(select).toHaveBeenCalledTimes(1);
  expect(manual).not.toHaveBeenCalled();
  await screen.rerender(view("fallback-first"));
  await vi.waitFor(() => expect(select).toHaveBeenLastCalledWith("Other", "claude-haiku-4"));
  expect(picker()).toBeNull();
});

it("dismisses an exhausted subscription across chats for the same limit window", async () => {
  const entries = deriveProviderInstanceEntries([account("Limited", 100), account("Other", 10)]);
  const view = (threadKey: string) => (
    <UsageSwitchDialog
      environmentId="shared-dismissal"
      autoSelect={vi.fn()}
      threadKey={threadKey}
      source={entries[0]!}
      entries={entries}
      model="gpt-5-mini"
      settings={DEFAULT_UNIFIED_SETTINGS}
      failure={null}
      select={vi.fn()}
    />
  );
  await using screen = await render(view("one"));
  await vi.waitFor(() => expect(picker()).toBeTruthy());
  await act(() => button("Not now").click());
  await screen.rerender(view("two"));
  await vi.waitFor(() => expect(picker()).toBeNull());
});

it("previews only chats affected by a model-specific limit before confirmation", async () => {
  const environmentId = EnvironmentId.make("preview");
  const instanceId = ProviderInstanceId.make("First");
  const limited = account("First", 100);
  const threads = ["one", "two", "unaffected"].map((title) =>
    makeThreadFixture({
      environmentId,
      id: ThreadId.make(title),
      title,
      modelSelection: { instanceId, model: title === "unaffected" ? "gpt-5" : "gpt-5-mini" },
    }),
  );
  const registry = AtomRegistry.make({
    initialValues: [Atom.initialValue(environmentThreadShells.quietThreadShellsAtom, threads)],
  });
  const select = vi.fn();
  await using screen = await render(
    <RegistryContext.Provider value={registry}>
      {prompt(environmentId, select, [
        {
          ...limited,
          usageLimits: {
            ...limited.usageLimits!,
            windows: limited.usageLimits!.windows.map((w) => ({ ...w, modelIds: ["gpt-5-mini"] })),
          },
        },
        other,
      ])}
    </RegistryContext.Provider>,
  );
  await vi.waitFor(() => expect(button("Switch and resume")).toBeVisible());
  const summary = document.querySelector("dialog summary, [role=dialog] summary");
  expect(summary?.textContent).toBe("Active chats (2)");
  expect(
    Array.from(summary!.parentElement!.querySelectorAll("li"), (li) => li.textContent),
  ).toEqual(["one", "two"]);
  await act(() => button("Not now").click());
  expect(select).not.toHaveBeenCalled();
  await screen.unmount();
  registry.dispose();
});

it("switches active chats and resumes only runs stopped by the limit, including a later failure", async () => {
  const environmentId = EnvironmentId.make("bulk-switch");
  const providerInstanceId = ProviderInstanceId.make("First");
  const thread = (name: string, status: "failed" | "running" | "completed" = "failed") => {
    const runId = RunId.make("run-" + name);
    return makeThreadFixture({
      id: ThreadId.make(name),
      environmentId,
      providerInstanceId,
      title: name,
      latestRun: {
        runId,
        status,
        requestedAt: null,
        startedAt: null,
        completedAt: null,
        assistantMessageId: null,
      },
      runtime: {
        status,
        activeRunId: status === "running" ? runId : null,
        providerInstanceId,
        providerName: null,
        lastError: null,
        updatedAt: "2026-01-01T00:00:00Z",
        lastErrorClass: status === "failed" ? "usage_limit" : null,
      },
    });
  };
  const first = thread("first");
  const ref = { environmentId, threadId: first.id };
  const store = useComposerDraftStore.getState();
  store.setPrompt(ref, "unsent draft");
  const shells = [
    first,
    thread("second"),
    thread("idle", "completed"),
    thread("busy", "running"),
    thread("finishes", "running"),
    thread("moves", "running"),
    { ...thread("settled"), settledOverride: "settled" as const },
    { ...thread("archived"), archivedAt: "2026-01-01T00:00:00Z" },
    { ...thread("asking"), hasPendingUserInput: true },
    { ...thread("approval"), hasPendingApprovals: true },
    { ...thread("elsewhere"), environmentId: EnvironmentId.make("remote") },
    { ...thread("different"), providerInstanceId: ProviderInstanceId.make("Other") },
    { ...thread("snoozed"), snoozedUntil: "2099-01-01T00:00:00Z" },
  ];
  const registry = AtomRegistry.make();
  const live = Atom.make<readonly EnvironmentThreadShell[]>(shells).pipe(Atom.keepAlive);
  const entries = deriveProviderInstanceEntries([account("First", 100), other]);
  const source = entries[0]!;
  const now = Date.parse("2026-01-02T00:00:00Z");
  const options = usageSwitchOptions(
    source,
    "gpt-5-mini",
    entries,
    DEFAULT_UNIFIED_SETTINGS,
    now,
    false,
  );
  type Input = Parameters<typeof usageSwitchBatch>[0];
  const start = vi.fn<Input["startTurn"]>(async () => ({ _tag: "Success" as const }));
  start.mockResolvedValueOnce({ _tag: "Failure" });
  const onFailure = vi.fn();
  const change = vi.fn<Input["changeModel"]>(async () => ({ _tag: "Success" as const }));
  const batch = usageSwitchBatch({
    environmentId,
    source,
    model: "gpt-5-mini",
    now,
    threadKey: undefined,
    threads: shells,
    registry,
    threadShellAtom: ({ threadId }) =>
      Atom.make((get) => get(live).find((t) => t.id === threadId) ?? null),
    startTurn: start,
    changeModel: change,
    onFailure,
  });
  expect(batch.targets).toHaveLength(6);
  await batch.switchAll(options[0]!);
  expect(change).toHaveBeenCalledTimes(1);
  expect(start).toHaveBeenCalledTimes(2);
  for (const id of ["first", "second"]) {
    expect(start).toHaveBeenCalledWith({
      environmentId,
      input: expect.objectContaining({
        threadId: id,
        manualContinuationOfRunId: "run-" + id,
        modelSelection: { instanceId: "Other", model: "claude-haiku-4" },
        message: expect.objectContaining({ text: "", attachments: [] }),
        dispatchMode: "start",
      }),
    });
  }
  expect(change.mock.calls[0]?.[0].input.threadId).toBe("idle");
  expect(store.getComposerDraft(ref)?.prompt).toBe("unsent draft");
  registry.set(live, [
    thread("busy"),
    thread("finishes", "completed"),
    { ...thread("new-run"), id: ThreadId.make("moves") },
  ]);
  await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(3));
  expect(start.mock.calls[2]?.[0].input.threadId).toBe("busy");
  expect(change).toHaveBeenCalledTimes(2);
  expect(change.mock.calls[1]?.[0].input.threadId).toBe("finishes");
  expect(onFailure).toHaveBeenCalledExactlyOnceWith(first);
  registry.dispose();
  store.setPrompt(ref, "");
});
