import { projectQualifiedConnectedAccountGroupSelectorMembersV4, type QualifiedConnectedAccountGroupMemberV4 } from '../connect/qualifiedConnectedAccountProjectionsV4.js';
import { deriveQuotaUtilizationPct, isConnectedServiceQuotaMeterPercentRankable } from '../connect/connectedServiceComparableQuota.js';
import { resolveConnectedServiceQuotaMeterLimitIdentity } from '../connect/connectedServiceQuotaLimitSelection.js';
import { providerAccountUsageResetIdentityAtMs } from '../connect/deriveProviderAccountUsagePace.js';
import { isConnectedServiceQuotaObservationFresh } from '../connect/quotaObservationTime.js';
import type { ConnectedServiceQuotaGetResultV1 } from '../connect/providerAccountUsageHistorySchemasV1.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import type { UsageQueryPoolSnapshot, UsageQuerySourceState } from './projectUsageQueryDelivery.js';

type AccountRef = ConnectedServiceQuotaGetResultV1['source']['ref'];

const accountKey = (service: AccountRef['service'], accountId: string) =>
  JSON.stringify([service.pluginId, service.localId, accountId]);

type Cohort = {
  duration: number;
  service: AccountRef['service'];
  windowLabel: string;
  segments: Map<string, { accountId: string; meterId: string }>;
  remainingUnits: number;
  totalUnits: number;
};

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
  return { memberAccountIds, ...(borrowedMemberAccountIds.length ? { borrowedMemberAccountIds } : {}) };
}

/** One Limits headline for the admitted roster. Borrowed windows disclose no absolute cap. */
export function projectUsagePoolHeadline(
  pools: readonly UsageQueryPoolSnapshot[] | undefined,
  reads: readonly ConnectedServiceQuotaGetResultV1[] | undefined,
  sources: readonly UsageQuerySourceState[],
  nowMs: number | undefined,
) {
  const members = new Set<string>();
  for (const { group, memberAccountIds, borrowedMemberAccountIds, selection } of pools ?? []) {
    const borrowed = new Set(borrowedMemberAccountIds ?? (selection.value && 'selection' in selection.value
      ? selection.value.borrowedQuota?.map(member => member.profileId) : undefined));
    for (const id of memberAccountIds) {
      members.add(borrowed.has(id) ? JSON.stringify([group.service, group.groupId, id]) : accountKey(group.service, id));
    }
  }
  const accountCount = members.size;
  if (accountCount < 2) return undefined;
  const count = { kind: 'member_count' as const, accountCount };
  if (nowMs === undefined) return count;

  const stateByKey = new Map(sources.map(source => [source.source, source.status]));
  if (stateByKey.get('quota') === 'stale') return count;
  const readsByAccount = new Map((reads ?? []).map(read => [accountKey(read.source.ref.service, read.source.ref.accountId), read]));
  const cohorts = new Map<string, Cohort>();
  for (const member of members) {
    const read = readsByAccount.get(member);
    const current = read?.current;
    if (!read || current?.state !== 'loaded_data'
      || !isConnectedServiceQuotaObservationFresh({ observedAtMs: current.observedAtMs, maxAgeMs: current.staleAfterMs, nowMs })) return count;
    const state = stateByKey.get(`quota:${createCanonicalJsonSigningInput(read.source)}`);
    if (state !== undefined && state !== 'available' && state !== 'partial') return count;
    const { service, accountId } = read.source.ref;
    for (const meter of current.meters) {
      const { limit, unit, currency, windowDurationMs } = meter;
      const usedPct = deriveQuotaUtilizationPct(meter);
      const reset = meter.resetAtMs ?? meter.resetsAt;
      if (!isConnectedServiceQuotaMeterPercentRankable(meter) || usedPct === null || limit == null || limit <= 0
        || (unit === 'unknown' && !currency) || (reset != null && reset <= nowMs)) continue;
      const key = JSON.stringify([service, resolveConnectedServiceQuotaMeterLimitIdentity(meter),
        meter.scope ?? meter.details?.scope, meter.modelId ?? null, windowDurationMs, unit, currency,
        reset == null ? null : providerAccountUsageResetIdentityAtMs(reset)]);
      const cohort = cohorts.get(key) ?? { duration: windowDurationMs ?? 0, service, windowLabel: meter.label,
        segments: new Map(), remainingUnits: 0, totalUnits: 0 };
      if (cohort.segments.has(member)) continue;
      cohort.segments.set(member, { accountId, meterId: meter.meterId });
      cohort.remainingUnits += (1 - usedPct / 100) * limit;
      cohort.totalUnits += limit;
      cohorts.set(key, cohort);
    }
  }
  let best: Cohort | undefined;
  for (const cohort of cohorts.values()) {
    if (cohort.segments.size === accountCount && (!best || cohort.duration > best.duration)) best = cohort;
  }
  if (!best) return count;
  return { kind: 'available' as const, accountCount, service: best.service, windowLabel: best.windowLabel,
    remainingFraction: best.remainingUnits / best.totalUnits, segments: [...best.segments.values()] };
}
