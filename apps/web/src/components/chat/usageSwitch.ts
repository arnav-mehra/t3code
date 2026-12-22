import type { UnifiedSettings } from "@t3tools/contracts/settings";
import { exhaustedUsageWindow } from "@t3tools/shared/usageLimits";
import { getAppModelOptionsForInstance } from "../../modelSelection";
import { isProviderInstancePickerReady, type ProviderInstanceEntry } from "../../providerInstances";

function sameAccount(a: ProviderInstanceEntry, b: ProviderInstanceEntry) {
  const left = a.snapshot,
    right = b.snapshot;
  const fingerprint = left.usageLimits?.credentialFingerprint;
  if (fingerprint && fingerprint === right.usageLimits?.credentialFingerprint) return true;
  if (a.driverKind !== b.driverKind) return false;
  if (
    left.auth.workspaceId &&
    right.auth.workspaceId &&
    left.auth.workspaceId !== right.auth.workspaceId
  )
    return false;
  return Boolean(
    (left.auth.profileId && left.auth.profileId === right.auth.profileId) ||
    (left.auth.email && left.auth.email.toLowerCase() === right.auth.email?.toLowerCase()),
  );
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
        sameAccount(source, entry) ||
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
