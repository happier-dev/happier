import { projectQualifiedConnectedAccountGroupSelectorMembersV4, readQualifiedConnectedAccountGroupQuotaRefusalsV4, type QualifiedConnectedAccountGroupMemberV4 } from '../connect/qualifiedConnectedAccountProjectionsV4.js';
import { projectQuotaRefusals, type QuotaRefusal, resolveComparableConnectedServiceQuotaAmount } from '../connect/connectedServiceComparableQuota.js';
import { resolveConnectedServiceQuotaMeterLimitIdentity } from '../connect/connectedServiceQuotaLimitSelection.js';
import { ProviderAccountUsageWindowGroups, readProviderAccountUsageMeterWindow } from '../connect/deriveProviderAccountUsagePace.js';
import { readFreshConnectedServiceQuotaObservationUntilMs } from '../connect/quotaObservationTime.js';
import type { ConnectedServiceQuotaGetResultV1 } from '../connect/providerAccountUsageHistorySchemasV1.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import type { UsageQueryPoolSnapshot, UsageQueryResultSlice, UsageQuerySourceState } from './projectUsageQueryDelivery.js';

type AccountRef = ConnectedServiceQuotaGetResultV1['source']['ref'];

const accountKey = (service: AccountRef['service'], accountId: string) =>
  JSON.stringify([service.pluginId, service.localId, accountId]);

type Cohort = {
  duration: number;
  resetAtMs: number;
  service: AccountRef['service'];
  windowLabel: string;
  segments: Map<string, { accountId: string; meterId: string }>;
  remainingUnits: number;
  totalUnits: number;
};

type UsagePoolHeadlineQualification = Readonly<{
  headline: UsageQueryResultSlice['pooledHeadline'];
  nextExpiryAtMs: number | null;
}>;

export function projectUsagePoolRoster(members: readonly QualifiedConnectedAccountGroupMemberV4[]) {
  const memberAccountIds: string[] = [];
  const borrowedMemberAccountIds: string[] = [];
  for (const row of projectQualifiedConnectedAccountGroupSelectorMembersV4(members)) {
    if (row.kind === 'borrowed') {
      if (!row.member.enabled) continue;
      borrowedMemberAccountIds.push(row.profileId);
    }
    memberAccountIds.push(row.profileId);
  }
  const quotaRefusals = readQualifiedConnectedAccountGroupQuotaRefusalsV4(members);
  return { memberAccountIds, ...(borrowedMemberAccountIds.length ? { borrowedMemberAccountIds } : {}),
    ...(quotaRefusals.length ? { quotaRefusals } : {}) };
}

/** An account that a pool saw refused has nothing left until its reset, whatever its last reading says. */
export function projectUsageQuotaRefusals(
  pools: readonly UsageQueryPoolSnapshot[] | undefined,
  reads: readonly ConnectedServiceQuotaGetResultV1[],
  nowMs: number,
): ConnectedServiceQuotaGetResultV1[] {
  const refusalsByAccount = new Map<string, QuotaRefusal[]>();
  for (const { group, quotaRefusals } of pools ?? []) for (const { accountId, ...refusal } of quotaRefusals ?? []) {
    const key = accountKey(group.service, accountId);
    refusalsByAccount.set(key, [...refusalsByAccount.get(key) ?? [], refusal]);
  }
  return reads.map(read => {
    const current = read.current
      && projectQuotaRefusals(read.current, refusalsByAccount.get(accountKey(read.source.ref.service, read.source.ref.accountId)) ?? [], nowMs);
    if (!current || current === read.current) return read;
    // The pace was measured on the reading before the refusal.
    const refused = new Set(current.meters.filter((meter, index) => meter !== read.current?.meters[index]).map(({ meterId }) => meterId));
    return { ...read, current, pace: read.pace.filter(({ meterId }) => !refused.has(meterId)) };
  });
}

/** One Limits headline and its next expiry for the admitted roster. */
export function qualifyUsagePoolHeadline(
  pools: readonly UsageQueryPoolSnapshot[] | undefined,
  reads: readonly ConnectedServiceQuotaGetResultV1[] | undefined,
  sources: readonly UsageQuerySourceState[],
  nowMs: number | undefined,
): UsagePoolHeadlineQualification {
  const members = new Set<string>();
  for (const { group, memberAccountIds, borrowedMemberAccountIds, selection } of pools ?? []) {
    const borrowed = new Set(borrowedMemberAccountIds ?? (selection.value && 'selection' in selection.value
      ? selection.value.borrowedQuota?.map(member => member.profileId) : undefined));
    for (const id of memberAccountIds) {
      members.add(borrowed.has(id) ? JSON.stringify([group.service, group.groupId, id]) : accountKey(group.service, id));
    }
  }
  const accountCount = members.size;
  const fallback = { headline: accountCount < 2 ? undefined : { kind: 'member_count' as const, accountCount }, nextExpiryAtMs: null };
  if (accountCount < 2 || nowMs === undefined) return fallback;

  const stateByKey = new Map(sources.map(source => [source.source, source.status]));
  if (stateByKey.get('quota') === 'stale') return fallback;
  const readsByAccount = new Map((reads ?? []).map(read => [accountKey(read.source.ref.service, read.source.ref.accountId), read]));
  const cohorts = new ProviderAccountUsageWindowGroups<Cohort>();
  let expiresAtMs = Infinity;
  for (const member of members) {
    const read = readsByAccount.get(member);
    const current = read?.current;
    // Borrowed windows disclose no absolute cap.
    if (!read || current?.state !== 'loaded_data') return fallback;
    const freshUntilMs = readFreshConnectedServiceQuotaObservationUntilMs({
      observedAtMs: current.observedAtMs, maxAgeMs: current.staleAfterMs, nowMs,
    });
    if (freshUntilMs === null) return fallback;
    expiresAtMs = Math.min(expiresAtMs, freshUntilMs);
    const state = stateByKey.get(`quota:${createCanonicalJsonSigningInput(read.source)}`);
    if (state !== undefined && state !== 'available' && state !== 'partial') return fallback;
    const { service, accountId } = read.source.ref;
    for (const meter of current.meters) {
      const window = readProviderAccountUsageMeterWindow(meter);
      if (!window || window.resetAtMs <= nowMs) continue;
      const amount = resolveComparableConnectedServiceQuotaAmount(meter);
      if (!amount) continue;
      const key = JSON.stringify([service, amount.family, resolveConnectedServiceQuotaMeterLimitIdentity(meter),
        meter.scope ?? meter.details?.scope, meter.limitScope, meter.modelId,
        meter.currency]);
      const cohort = cohorts.find(key, window.resetAtMs, window.windowDurationMs)
        ?? cohorts.add(key, window.resetAtMs, window.windowDurationMs,
          { duration: window.windowDurationMs, resetAtMs: window.resetAtMs, service, windowLabel: meter.label,
            segments: new Map(), remainingUnits: 0, totalUnits: 0 });
      if (cohort.segments.has(member)) continue;
      cohort.segments.set(member, { accountId, meterId: meter.meterId });
      cohort.resetAtMs = Math.min(cohort.resetAtMs, window.resetAtMs);
      cohort.remainingUnits += amount.remaining;
      cohort.totalUnits += amount.limit;
    }
  }
  let best: Cohort | undefined;
  for (const cohort of cohorts.values()) {
    if (cohort.segments.size === accountCount && (!best || cohort.duration > best.duration)) best = cohort;
  }
  if (!best) return fallback;
  return {
    headline: { kind: 'available', accountCount, service: best.service, windowLabel: best.windowLabel,
      remainingFraction: best.remainingUnits / best.totalUnits, segments: [...best.segments.values()] },
    nextExpiryAtMs: Math.min(expiresAtMs, best.resetAtMs),
  };
}

export function projectUsagePoolHeadline(
  pools: readonly UsageQueryPoolSnapshot[] | undefined,
  reads: readonly ConnectedServiceQuotaGetResultV1[] | undefined,
  sources: readonly UsageQuerySourceState[],
  nowMs: number | undefined,
) {
  return qualifyUsagePoolHeadline(pools, reads, sources, nowMs).headline;
}
