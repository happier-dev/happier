import type { ConnectedAccountServiceKey, QualifiedConnectedAccountGroupV4 } from '@happier-dev/protocol';
import { buildQualifiedConnectedAccountLocalSubjectId } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';

import { serializeAxiosErrorForLog } from '@/api/client/serializeAxiosErrorForLog';
import { resolveQualifiedConnectedAccountServiceForIngressServiceId } from '@/plugins/projection/registry/connectedAccountPurposeCompatibility';
import { logger } from '@/ui/logger';

import { buildQualifiedConnectedAccountAuthGroupAccountUsageView } from '../accountGroups/switching/buildConnectedServiceAuthGroupSwitchStateFromAccountUsage';
import type { ProviderAccountUsageStore } from '../accountUsage/store';
import type { RuntimeAuthRecoveryScheduler } from '../runtimeAuth/RuntimeAuthRecoveryScheduler';
import type { ConnectedServiceTemporaryThrottleRetryScheduler, RunQuotaWake } from '../runtimeAuth/temporaryThrottleRetryScheduler';
import { listQuotaUsablePoolMembers, readQuotaRecoveryProviderBindings, readQuotaRecoveryTrigger } from './readQuotaRecoveryTrigger';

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
    const trigger = readQuotaRecoveryTrigger(previous, snapshot, input.now());
    if (!trigger && clearedPools.length === 0) return;
    const bindings = trigger ? readQuotaRecoveryProviderBindings(snapshot.providerId) : null;
    // Every matched waiter uses this store's Account, so one read per pool serves them all.
    const usableMembersByPool = new Map<string, Promise<readonly string[]>>();
    const matches = async (target: Readonly<{
      serviceId: string;
      groupId?: string | null;
      profileId?: string | null;
      providerLimitId?: string | null;
    }>, readGroup: RunQuotaWake['readGroup']) => {
      const service = resolveQualifiedConnectedAccountServiceForIngressServiceId(target.serviceId);
      if (!service) return false;
      const serviceId = buildQualifiedPluginContributionKey(service);
      const groupId = target.groupId;
      if (groupId && clearedPools.some(pool => pool.serviceId === serviceId && pool.groupId === groupId)) return true;
      if (!trigger) return false;
      const allowanceRecovered = trigger.matchesAllowance(target.providerLimitId ?? null);
      if (groupId) {
        if ((!trigger.creditRecovered && !allowanceRecovered)
          || (snapshot.providerId !== serviceId && !bindings?.includesService(serviceId))) return false;
        // The committed group state still decides which member can continue.
        const poolKey = JSON.stringify([serviceId, groupId]);
        const members = usableMembersByPool.get(poolKey)
          ?? readGroup({ serviceId, groupId }).then(
            group => group ? listQuotaUsablePoolMembers({
              group: buildQualifiedConnectedAccountAuthGroupAccountUsageView(group), snapshot, accountUsageStore: store,
            }) : [],
            error => {
              logger.warn('[DAEMON RUN] Pool read for an early usage-limit check failed', serializeAxiosErrorForLog(error));
              return [];
            });
        usableMembersByPool.set(poolKey, members);
        return (await members).length > 0;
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
        matches: ({ classification, sessionId }) => Boolean(classification.groupId || classification.quotaScope === 'account')
          && matches(classification, group => input.readGroup({ ...group, sessionId })),
        owns: input.owns,
      }),
      input.wakeMatchingRunQuotaRecoveries?.({
        store,
        fetchedAtMs: snapshot.fetchedAtMs,
        matches: (intent, context) => matches({ ...intent, providerLimitId: context.providerLimitId }, context.readGroup),
      }),
    ]).catch(() => logger.warn('[DAEMON RUN] Early connected-service usage-limit check failed'));
  });
}
