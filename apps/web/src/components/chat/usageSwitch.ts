import { msg, type useMessages } from "gt-react";
import type { UnifiedSettings } from "@t3tools/contracts/settings";
import {
  exhaustedUsageWindow,
  sameUsageAccount,
  planUsageWindows,
  windowLimitsModel,
} from "@t3tools/shared/usageLimits";
import { getAppModelOptionsForInstance } from "../../modelSelection";
import { isProviderInstancePickerReady, type ProviderInstanceEntry } from "../../providerInstances";

export function accountUsage(
  snapshot: ProviderInstanceEntry["snapshot"],
  model: string,
  now: number,
  resolve: ReturnType<typeof useMessages>,
) {
  const windows = planUsageWindows(snapshot.driver, snapshot.usageLimits?.windows ?? []).filter(
    (w) =>
      w.usedPercent != null &&
      (!w.modelIds || w.modelIds.includes(model)) &&
      (!w.providerIds || w.providerIds.includes(model.split("/")[0]!)) &&
      windowLimitsModel(w, model) &&
      !(Date.parse(w.resetsAt ?? "") <= now),
  );
  const window =
    exhaustedUsageWindow(snapshot, now, model) ??
    windows.toSorted((a, b) => (b.usedPercent ?? 0) - (a.usedPercent ?? 0))[0];
  if (!window || window.usedPercent == null) return null;
  const remaining = Math.max(0, 100 - window.usedPercent);
  const reset = Date.parse(window.resetsAt ?? "");
  const percent = new Intl.NumberFormat(undefined, {
    style: "percent",
    maximumFractionDigits: 1,
  }).format(remaining / 100);
  if (!Number.isFinite(reset)) return resolve(msg`${{ percent }} left`);
  const date = new Date(reset).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
  return resolve(msg`${{ percent }} left · Resets ${{ date }}`);
}

// Approximate capability tiers only break ties when the exact model isn't offered.
function tier(slug: string) {
  if (/(?:^|[-_. /])(mini|nano|lite|flash|haiku|fast|spark)(?:$|[-_. /])/i.test(slug)) return 0;
  if (/(?:^|[-_. /])(opus|pro|max|ultra)(?:$|[-_. /])/i.test(slug)) return 2;
  return 1;
}

export function usageSwitchOptions(
  source: ProviderInstanceEntry,
  slug: string,
  entries: readonly ProviderInstanceEntry[],
  settings: UnifiedSettings,
  now: number,
  workspaceLimit: boolean,
) {
  const original = source.models.find((m) => m.slug === slug || m.aliases?.includes(slug));
  const wanted = original?.slug ?? slug;
  const fallback = settings.fallbackModelSelection;
  return entries
    .flatMap((entry) => {
      const { snapshot } = entry;
      if (
        entry.instanceId === source.instanceId ||
        !entry.installed ||
        entry.status === "error" ||
        entry.status === "disabled" ||
        (snapshot.usageLimits?.zeroSpendCap && !snapshot.usageLimits.windows.length) ||
        !isProviderInstancePickerReady(entry) ||
        snapshot.auth.status === "unauthenticated" ||
        sameUsageAccount(source.snapshot, entry.snapshot) ||
        (workspaceLimit &&
          source.snapshot.auth.workspaceId &&
          source.snapshot.auth.workspaceId === snapshot.auth.workspaceId)
      )
        return [];
      const sameService = source.driverKind === entry.driverKind;
      return getAppModelOptionsForInstance(settings, entry).flatMap((model) => {
        if (
          model.isLegacy ||
          model.isUnavailable ||
          (model.subProvider &&
            snapshot.subProviders?.some(
              (sub) => sub.name === model.subProvider && sub.unavailableReason,
            )) ||
          exhaustedUsageWindow(snapshot, now, model.slug)
        )
          return [];
        const exact =
          model.slug === wanted ||
          model.aliases?.includes(wanted) ||
          (model.slug.includes("/") && model.slug.split("/").at(-1) === wanted);
        const preferred =
          fallback?.instanceId === entry.instanceId && fallback.model === model.slug;
        const score =
          (sameService ? 1000 : 0) +
          (exact ? 500 : 0) +
          (preferred ? 200 : 0) -
          50 * Math.abs(tier(wanted) - tier(model.slug)) +
          (model.isDefault ? 10 : 0) +
          (snapshot.usageLimits?.windows.length ? 5 : 0) +
          (model.badge === "new" ? 1 : 0);
        return [{ entry, model, score }];
      });
    })
    .sort((a, b) => b.score - a.score);
}

export function automaticUsageSwitch(
  source: ProviderInstanceEntry,
  model: string,
  options: ReturnType<typeof usageSwitchOptions>,
  settings: UnifiedSettings,
) {
  const mode = settings.usageFailover;
  if (!mode || mode === "ask") return;
  const available = options.filter(
    ({ entry }) => entry.status === "ready" && entry.snapshot.auth.status === "authenticated",
  );
  const account = available.find(
    (o) => o.entry.driverKind === source.driverKind && o.model.slug === model,
  );
  if (mode === "account") return account;
  const fallback = available.find(
    (o) =>
      o.entry.instanceId === settings.fallbackModelSelection?.instanceId &&
      o.model.slug === settings.fallbackModelSelection.model,
  );
  return mode === "fallback-first" ? (fallback ?? account) : (account ?? fallback);
}
