import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import { expect, it, vi } from "vite-plus/test";
import { act, render } from "../../../test/render";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { UsageSwitchDialog } from "./UsageSwitchDialog";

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
