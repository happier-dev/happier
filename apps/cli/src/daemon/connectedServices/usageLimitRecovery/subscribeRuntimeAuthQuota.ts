import type { ConnectedAccountServiceKey, QualifiedConnectedAccountGroupV4 } from '@happier-dev/protocol';
import { buildQualifiedConnectedAccountLocalSubjectId } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';

import { serializeAxiosErrorForLog } from '@/api/client/serializeAxiosErrorForLog';
import { resolveQualifiedConnectedAccountServiceForIngressServiceId } from '@/plugins/projection/registry/connectedAccountPurposeCompatibility';
import { logger } from '@/ui/logger';

import { projectProviderAccountUsageSnapshotToAuthGroupRuntimeState } from '../accountGroups/quotas/projection';
import { projectConnectedServiceAuthGroupQuotaSnapshot } from '../accountGroups/selection/selectConnectedServiceAuthGroupCandidate';
import {
  ACCOUNT_USAGE_REFUSAL_CLEARED_BY_READING,
  CONFIRMED_ACCOUNT_USAGE_REFUSAL,
  canProbeAccountUsageRefusal,
} from '../accountGroups/state/memberRuntimeState';
import {
  buildQualifiedConnectedAccountAuthGroupAccountUsageView,
  resolveAccountUsageSnapshotsByGroupProfile,
} from '../accountGroups/switching/buildConnectedServiceAuthGroupSwitchStateFromAccountUsage';
import type { ProviderAccountUsageStore } from '../accountUsage/store';
import type { QuotaRecoveryWakeMatch } from '../recoveryScheduler/DurableBackoffRecoveryScheduler';
import type { RuntimeAuthRecoveryScheduler } from '../runtimeAuth/RuntimeAuthRecoveryScheduler';
import type { ConnectedServiceTemporaryThrottleRetryScheduler, RunQuotaWake } from '../runtimeAuth/temporaryThrottleRetryScheduler';
import { hasQuotaRecoveryHeadroom, isNewLiveQuotaObservation, listQuotaUsablePoolMembers,
  readQuotaRecoveryProviderBindings, readQuotaRecoveryTrigger } from './readQuotaRecoveryTrigger';

export async function wakePoolWaitersAfterAccountUsageSuccess(input: Readonly<{
  store: ProviderAccountUsageStore;
  sessions: Pick<RuntimeAuthRecoveryScheduler, 'wakePoolWaitersAfterAccountUsageSuccess'>;
  runs: Pick<ConnectedServiceTemporaryThrottleRetryScheduler, 'wakeMatchingQuotaRecoveries'>;
  serviceId: string;
  groupId: string;
  observedAtMs: number;
  owns: (sessionId: string) => Promise<boolean>;
}>): Promise<void> {
  const { sessions, runs, serviceId, groupId, observedAtMs, owns, store } = input;
  await Promise.all([
    sessions.wakePoolWaitersAfterAccountUsageSuccess({ serviceId, groupId, observedAtMs, owns }),
    runs.wakeMatchingQuotaRecoveries({ store, fetchedAtMs: observedAtMs,
      matches: async intent => intent.serviceId === serviceId && intent.groupId === groupId }),
  ]);
}

export function subscribeRuntimeAuthQuota(input: Readonly<{
  store: ProviderAccountUsageStore;
  now: () => number;
  isQuiescing: () => boolean;
  readGroup: (input: { serviceId: ConnectedAccountServiceKey; groupId: string; sessionId: string }) => Promise<QualifiedConnectedAccountGroupV4 | null>;
  wakeMatchingQuotaRecoveries: RuntimeAuthRecoveryScheduler['wakeMatchingQuotaRecoveries'];
  wakeMatchingRunQuotaRecoveries?: ConnectedServiceTemporaryThrottleRetryScheduler['wakeMatchingQuotaRecoveries'];
  owns: (sessionId: string) => Promise<boolean>;
}>): () => void {
  const { store } = input;
  return store.subscribeToAdvancedSnapshots((previous, snapshot, clearedPools) => {
    if (input.isQuiescing()) return;
    const nowMs = input.now();
    const trigger = readQuotaRecoveryTrigger(previous, snapshot, nowMs);
    const freshHeadroom = isNewLiveQuotaObservation(previous, snapshot, nowMs)
      && snapshot.observedAtMs > (previous?.observedAtMs ?? 0)
      && hasQuotaRecoveryHeadroom(snapshot.meters);
    if (!trigger && !freshHeadroom && clearedPools.length === 0) return;
    const bindings = trigger || freshHeadroom ? readQuotaRecoveryProviderBindings(snapshot.providerId) : null;
    // Every matched waiter uses this store's Account, so one read per pool serves them all.
    const usableMembersByPool = new Map<string, Promise<Readonly<{ ordinary: boolean; unrefused: boolean; clearsRefusal: boolean }>>>();
    // The reading earned one early probe of this account across the waiters in this store.
    let accountProbeAdmitted = false;
    const admitAccountProbe = (): boolean => {
      if (accountProbeAdmitted) return false;
      accountProbeAdmitted = true;
      return true;
    };
    const matches = async (target: Readonly<{
      serviceId: string;
      groupId?: string | null;
      profileId?: string | null;
      providerLimitId?: string | null;
      quotaScope?: string | null;
    }>, readGroup: RunQuotaWake['readGroup'], allowsAccountProbe: boolean): Promise<QuotaRecoveryWakeMatch> => {
      const service = resolveQualifiedConnectedAccountServiceForIngressServiceId(target.serviceId);
      if (!service) return false;
      const serviceId = buildQualifiedPluginContributionKey(service);
      const groupId = target.groupId;
      const clearedPool = groupId ? clearedPools.find(pool => pool.serviceId === serviceId && pool.groupId === groupId) : undefined;
      if (clearedPool) return clearedPool.accountRefusalCleared ? allowsAccountProbe && admitAccountProbe : true;
      const allowanceRecovered = trigger?.matchesAllowance(target.providerLimitId ?? null) ?? false;
      if (groupId) {
        const ordinary = Boolean(trigger?.creditRecovered || allowanceRecovered);
        const accountRefusal = freshHeadroom && allowsAccountProbe;
        if ((!ordinary && !accountRefusal)
          || (snapshot.providerId !== serviceId && !bindings?.includesService(serviceId))) return false;
        // A live refusal can block an account whose last reading already showed headroom.
        const poolKey = JSON.stringify([serviceId, groupId]);
        const members = usableMembersByPool.get(poolKey)
          ?? readGroup({ serviceId, groupId }).then(
            group => {
              if (!group) return { ordinary: false, unrefused: false, clearsRefusal: false };
              const view = buildQualifiedConnectedAccountAuthGroupAccountUsageView(group);
              const usable = trigger ? listQuotaUsablePoolMembers({ group: view, snapshot, accountUsageStore: store }) : [];
              const observed = freshHeadroom ? resolveAccountUsageSnapshotsByGroupProfile({ group: view, accountUsageStore: store }) : null;
              const quotaSnapshot = observed ? projectConnectedServiceAuthGroupQuotaSnapshot(
                projectProviderAccountUsageSnapshotToAuthGroupRuntimeState(snapshot)?.quotaSnapshot ?? null, view.policy,
              ) : null;
              const clearsRefusal = view.members.some(member => member.enabled
                && observed?.get(member.profileId) === snapshot
                && canProbeAccountUsageRefusal({ state: member.state, quotaSnapshot, policy: view.policy, nowMs }));
              return {
                ordinary: usable.length > 0,
                unrefused: usable.some(profileId => view.members.some(member => member.profileId === profileId
                  && member.state.lastFailureCode !== CONFIRMED_ACCOUNT_USAGE_REFUSAL
                  && member.state.lastFailureCode !== ACCOUNT_USAGE_REFUSAL_CLEARED_BY_READING)),
                clearsRefusal,
              };
            },
            error => {
              logger.warn('[DAEMON RUN] Pool read for an early usage-limit check failed', serializeAxiosErrorForLog(error));
              return { ordinary: false, unrefused: false, clearsRefusal: false };
            });
        usableMembersByPool.set(poolKey, members);
        const usable = await members;
        if (ordinary && (target.quotaScope === 'account' || allowsAccountProbe ? usable.unrefused : usable.ordinary)) return true;
        return accountRefusal && usable.clearsRefusal && admitAccountProbe;
      }
      if (!target.profileId || !allowanceRecovered) return false;
      const linked = store.resolveBySource({ serviceId, profileId: target.profileId, bindingKind: 'profile' });
      return linked ? linked.recordId === snapshot.recordId
        : snapshot.accountSubject.kind === 'provisionalLocalSubject'
          && snapshot.recordKey.accountSubjectId === buildQualifiedConnectedAccountLocalSubjectId({ service, accountId: target.profileId });
    };
    void Promise.all([
      input.wakeMatchingQuotaRecoveries({
        fetchedAtMs: snapshot.fetchedAtMs,
        matches: ({ classification, sessionId, lastError }) => Boolean(classification.groupId || classification.quotaScope === 'account')
          && matches(classification, group => input.readGroup({ ...group, sessionId }),
            classification.quotaScope === 'account' && lastError === 'no_eligible_member'),
        owns: input.owns,
      }),
      input.wakeMatchingRunQuotaRecoveries?.({
        store,
        fetchedAtMs: snapshot.fetchedAtMs,
        matches: (intent, context) => matches({ ...intent, providerLimitId: context.providerLimitId }, context.readGroup, Boolean(intent.groupId)),
      }),
    ]).catch(() => logger.warn('[DAEMON RUN] Early connected-service usage-limit check failed'));
  });
}
