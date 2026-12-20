import {
  DEFAULT_CLIENT_SETTINGS,
  SourceControlProviderKind,
  type ClientSettings,
} from "@t3tools/contracts";
import { EnvironmentId, ProjectId, type PullRequestDetailView } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

const state = vi.hoisted(() => ({
  update: vi.fn(),
  canUpdate: true,
  sections: undefined as ClientSettings["pullRequestExpandedSections"] | undefined,
  timestampFormat: "locale" as "locale" | "12-hour" | "24-hour",
  openLink: vi.fn(async () => {}),
}));

vi.mock(import("~/browser/useOpenLink"), () => ({ useOpenLink: () => state.openLink }));

vi.mock(import("~/state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => state.update) as never,
}));
vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  readEnvironmentScope: () => true,
  useEnvironmentScope: () => true,
}));
vi.mock(import("~/hooks/useSettings"), async (original) => ({
  ...(await original()),
  useClientSettings: ((select?: (settings: ClientSettings) => unknown) => {
    const settings = {
      ...DEFAULT_CLIENT_SETTINGS,
      pullRequestExpandedSections:
        state.sections ?? DEFAULT_CLIENT_SETTINGS.pullRequestExpandedSections,
      timestampFormat: state.timestampFormat,
    };
    return select ? select(settings) : settings;
  }) as never,
}));
vi.mock(import("~/state/pullRequests"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const allowed = Atom.make(true);
  const denied = Atom.make(false);
  return {
    ...actual,
    pullRequestEnvironment: {
      ...actual.pullRequestEnvironment,
      update: {
        ...actual.pullRequestEnvironment.update,
        permissionAtom: () => (state.canUpdate ? allowed : denied),
      },
    },
  };
});

function setup() {
  state.sections = undefined;
  state.update.mockReset();
  state.update.mockResolvedValue({ _tag: "Success", value: undefined });
  state.canUpdate = true;
  state.timestampFormat = "locale";
  state.openLink.mockClear();
}

import "~/index.css";
import { act, render as renderUi } from "../../../test/render";
import { PullRequestSummaryTab } from "./PullRequestSummaryTab";

const detail: PullRequestDetailView = {
  provider: SourceControlProviderKind.make("github"),
  projectId: ProjectId.make("project"),
  projectTitle: "Project",
  workspaceRoot: "/workspace",
  repository: "owner/repo",
  number: 1,
  title: "Test pull request",
  body: "Original description",
  url: "https://github.com/owner/repo/pull/1",
  author: { login: "author", name: null, avatarUrl: null },
  viewer: "author",
  state: "open",
  isDraft: false,
  mergeability: "mergeable",
  additions: 1,
  deletions: 0,
  changedFiles: 1,
  headBranch: "feature",
  baseBranch: "main",
  createdAt: "2026-09-01T00:00:00Z",
  updatedAt: "2026-09-01T00:00:00Z",
  mergedAt: null,
  closedAt: null,
  reviewers: [],
  labels: [],
  checks: [{ name: "Unit tests", status: "success", description: null, url: null }],
  comments: [],
  commentCount: 0,
  commentsTruncated: false,
  reviewThreads: [],
  commits: [],
  mergeCapabilities: { merge: false, squash: false, rebase: false },
  capabilities: {
    diff: true,
    comment: true,
    search: true,
    actions: [],
    mergeMethods: [],
    review: { inlineComment: false, reply: false, resolve: false, verdicts: [] },
    reviewers: { request: false, listCandidates: false },
    edit: { changeRequest: true, comment: true },
  },
  viewerPermissions: {
    actions: [],
    comment: true,
    resolve: false,
    verdicts: [],
    requestReviewers: false,
  },
};

// The comment filter persists to localStorage, so tests that touch it start and end empty.

const tab = (
  value = detail,
  revealUrl?: string,
  activityPending = false,
  view: "summary" | "comments" | "checks" = "summary",
) => (
  <PullRequestSummaryTab
    view={view}
    scrollerRef={() => {}}
    revealUrl={revealUrl}
    environmentId={EnvironmentId.make("environment")}
    threadRef={null}
    reference={value}
    detail={value}
    observedAt={value.observedAt}
    activityPending={activityPending}
    activityError={null}
    onRefresh={() => {}}
  />
);

async function render(value = detail, view: "summary" | "comments" | "checks" = "summary") {
  const screen = await renderUi(tab(value, undefined, false, view));
  const { container } = screen;
  const heading = (title: string) => {
    const section = container.querySelector(`section[aria-label="${title}"]`);
    expect(section, `section ${title}`).not.toBeNull();
    return [...section!.querySelectorAll("button")].find(
      (button) => button.querySelector("span")?.textContent === title,
    )!;
  };
  return Object.assign(screen, {
    click: (title: string) => act(async () => heading(title).click()),
    expanded: (title: string) => heading(title).getAttribute("aria-expanded"),
    visibleText: () => container.innerText,
  });
}

it("keeps an unsaved description when collapsed and reopened, and after a failed save", async () => {
  setup();
  state.update.mockResolvedValue({ _tag: "Failure", cause: new Error("offline") });
  await using screen = await render();
  await act(async () =>
    screen.container.querySelector<HTMLButtonElement>('[aria-label="Edit description"]')!.click(),
  );
  const textarea = screen.container.querySelector("textarea")!;
  await userEvent.clear(textarea);
  await userEvent.type(textarea, "Unsaved description");
  await screen.click("Description");
  expect(screen.expanded("Description")).toBe("false");
  await screen.click("Description");
  expect(screen.container.querySelector("textarea")!.value).toBe("Unsaved description");

  await userEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(state.update).toHaveBeenCalledTimes(1);
  await expect.element(screen.getByRole("button", { name: "Save" })).toBeEnabled();
  expect(screen.container.querySelector("textarea")!.value).toBe("Unsaved description");
});

it("ticks a description checkbox placed after an attachment and edits from the ticked body", async () => {
  setup();
  let finishSave = (_result: unknown) => {};
  state.update.mockReturnValueOnce(new Promise((resolve) => (finishSave = resolve)));
  const body = "Intro\n\nhttps://example.com/shot.png\n\n## Test plan\n- [ ] First\n- [ ] Second";
  const ticked = body.replace("- [ ] Second", "- [x] Second");
  await using screen = await render({ ...detail, body, observedAt: 1 });
  const boxes = () => screen.container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
  expect([...boxes()].map((box) => box.disabled)).toEqual([false, false]);

  await userEvent.click(boxes()[1]!);
  expect(state.update).toHaveBeenCalledWith({
    environmentId: "environment",
    input: expect.objectContaining({ number: 1, body: ticked }),
  });
  expect([...boxes()].map((box) => box.checked)).toEqual([false, true]);
  await act(async () => finishSave({ _tag: "Success", value: undefined }));

  // The host has not been read since the save, so the editor starts from the ticked body.
  await act(async () =>
    screen.container.querySelector<HTMLButtonElement>('[aria-label="Edit description"]')!.click(),
  );
  expect(screen.container.querySelector("textarea")!.value).toBe(ticked);
});

it("keeps failures visible and expands queued and running checks independently", async () => {
  setup();
  const base = { description: null, url: null };
  await using screen = await render(
    {
      ...detail,
      checks: [
        { ...base, name: "Lint", status: "success" },
        { ...base, name: "Build", status: "pending", queued: true },
        { ...base, name: "Deploy", status: "skipped" },
        { ...base, name: "Unit", status: "failure" },
        { ...base, name: "Browser", status: "pending" },
      ],
    },
    "checks",
  );
  expect(screen.container.querySelector('section[aria-label="Description"]')).toBeNull();
  if (screen.expanded("Checks") !== "true") await screen.click("Checks");
  const section = screen.container.querySelector('section[aria-label="Checks"]')!;
  const summaries = [...section.querySelectorAll("summary")];
  expect(summaries.map((row) => row.textContent)).toEqual([
    "In progress1",
    "Queued1",
    "Passed1",
    "Skipped1",
  ]);
  expect(section.querySelectorAll("details[open]")).toHaveLength(0);
  expect(section.querySelector("li")?.textContent).toContain("Unit");
  await userEvent.click(summaries[1]!);
  expect(section.querySelector("details[open] li")?.textContent).toContain("Build");
  await userEvent.click(summaries[0]!);
  expect(section.querySelectorAll("details[open]")).toHaveLength(2);
  await userEvent.click(summaries[1]!);
  expect(section.querySelector("details[open] li")?.textContent).toContain("Browser");
});

it("applies section defaults each time the same pull request opens", async () => {
  setup();
  {
    await using screen = await render();
    expect(screen.expanded("Description")).toBe("true");
    expect(screen.container.querySelector('section[aria-label="Checks"]')).toBeNull();
    await using checks = await render(detail, "checks");
    expect(checks.expanded("Checks")).toBe("false");
    await using comments = await render(detail, "comments");
    expect(comments.expanded("Comments (0)")).toBe("true");
  }
  state.sections = { description: false, checks: true, comments: false };
  {
    await using screen = await render();
    expect(screen.expanded("Description")).toBe("false");
    await using checks = await render(detail, "checks");
    expect(checks.expanded("Checks")).toBe("true");
    await using comments = await render(detail, "comments");
    expect(comments.expanded("Comments (0)")).toBe("false");
    await checks.click("Checks");
    expect(checks.expanded("Checks")).toBe("false");
  }
  await using reopened = await render(detail, "checks");
  expect(reopened.expanded("Checks")).toBe("true");
});

it("shows placeholders, not zero reviewers and comments, until activity loads", async () => {
  setup();
  await using screen = await renderUi(tab(detail, undefined, true));
  await using comments = await renderUi(tab(detail, undefined, true, "comments"));
  expect(comments.container.innerText).toContain("Comments (…)");
  expect(screen.container.innerText).not.toContain("None");

  await screen.rerender(tab(detail));
  await comments.rerender(tab(detail, undefined, false, "comments"));
  expect(comments.container.innerText).toContain("Comments (0)");
  expect(screen.container.innerText).toContain("None");
});
