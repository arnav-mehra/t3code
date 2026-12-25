import type { PullRequestCheck } from "@t3tools/contracts/pullRequest";
import { useGT, useMessages } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import type { ReactNode } from "react";
import { groupPullRequestChecks } from "./pullRequestDetail.logic";
import { PullRequestCheckStatusIcon, pullRequestCheckStatusLabel } from "./pullRequestPresentation";

const sections = [
  "action-required",
  "pending",
  "queued",
  "success",
  "skipped",
  "cancelled",
  "neutral",
] as const;

export function PullRequestCheckGroups({
  checks,
  children,
}: {
  checks: ReadonlyArray<PullRequestCheck>;
  children: (check: PullRequestCheck) => ReactNode;
}) {
  const resolve = useMessages();
  const gt = useGT();
  const groups = groupPullRequestChecks(checks);
  const rows = (items: ReadonlyArray<PullRequestCheck>) => (
    <ul>
      {items.map((check, index) => (
        /* oxlint-disable react/no-array-index-key -- Names and URLs can repeat. The check rows are stateless. */
        <li key={`${index}:${check.name}:${check.url ?? ""}`}>{children(check)}</li>
        /* oxlint-enable react/no-array-index-key */
      ))}
    </ul>
  );
  return (
    <div className="min-w-0 space-y-1">
      {groups.failure && rows(groups.failure)}
      {sections.map((status) => {
        const items = groups[status];
        if (!items?.length) return null;
        const queued = status === "queued";
        const label =
          status === "pending"
            ? gt({ context: "check status" })`In progress`
            : pullRequestCheckStatusLabel(
                { status: queued ? "pending" : status, queued, url: null },
                resolve,
              );
        return (
          <details key={status} open className="group/checks">
            <summary className="flex cursor-pointer list-none items-center gap-2 rounded-md px-1.5 py-1.5 text-xs font-medium hover:bg-accent/60 [&::-webkit-details-marker]:hidden">
              <ChevronRightIcon
                aria-hidden
                className="size-3.5 text-muted-foreground group-open/checks:rotate-90"
              />
              <PullRequestCheckStatusIcon status={status} />
              {label}
              <span className="ms-auto text-muted-foreground tabular-nums">{items.length}</span>
            </summary>
            <div className="ps-4">{rows(items)}</div>
          </details>
        );
      })}
    </div>
  );
}
