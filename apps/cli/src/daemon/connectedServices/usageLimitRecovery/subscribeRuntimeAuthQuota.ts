import type { ConnectedAccountServiceKey, QualifiedConnectedAccountGroupV4 } from '@happier-dev/protocol';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';

import { serializeAxiosErrorForLog } from '@/api/client/serializeAxiosErrorForLog';
import { resolveQualifiedConnectedAccountServiceForIngressServiceId } from '@/plugins/projection/registry/connectedAccountPurposeCompatibility';
import { logger } from '@/ui/logger';

import { buildQualifiedConnectedAccountAuthGroupAccountUsageView } from '../accountGroups/switching/buildConnectedServiceAuthGroupSwitchStateFromAccountUsage';
import type { ProviderAccountUsageStore } from '../accountUsage/store';
import type { RuntimeAuthRecoveryScheduler } from '../runtimeAuth/RuntimeAuthRecoveryScheduler';
import { listQuotaUsablePoolMembers, readQuotaRecoveryProviderBindings, readQuotaRecoveryTrigger } from './readQuotaRecoveryTrigger';

export function subscribeRuntimeAuthQuota(input: Readonly<{
  store: ProviderAccountUsageStore;
  now: () => number;
  isQuiescing: () => boolean;
  readGroup: (input: { serviceId: ConnectedAccountServiceKey; groupId: string; sessionId: string }) => Promise<QualifiedConnectedAccountGroupV4 | null>;
  wakeMatchingQuotaRecoveries: RuntimeAuthRecoveryScheduler['wakeMatchingQuotaRecoveries'];
  owns: (sessionId: string) => Promise<boolean>;
}>): () => void {
  const { store } = input;
  return store.subscribeToAdvancedSnapshots((previous, snapshot) => {
    if (input.isQuiescing()) return;
    const trigger = readQuotaRecoveryTrigger(previous, snapshot, input.now());
    if (!trigger) return;
    const { creditOnly, matchesAllowance } = trigger;
    const bindings = readQuotaRecoveryProviderBindings(snapshot.providerId);
    // Every matched Session uses this store's Account, so one read per pool serves them all.
    const usableMembersByPool = new Map<string, Promise<readonly string[]>>();
    const readUsablePoolMembers = (serviceId: ConnectedAccountServiceKey, groupId: string, sessionId: string) => {
      const poolKey = JSON.stringify([serviceId, groupId]);
      const members = usableMembersByPool.get(poolKey)
        ?? input.readGroup({ serviceId, groupId, sessionId }).then(
          group => group ? listQuotaUsablePoolMembers({
            group: buildQualifiedConnectedAccountAuthGroupAccountUsageView(group), snapshot, accountUsageStore: store,
            ...(creditOnly && previous ? { previous } : {}),
          }) : [],
          error => {
            logger.warn('[DAEMON RUN] Pool read for an early usage-limit check failed', serializeAxiosErrorForLog(error));
            return [];
          });
      usableMembersByPool.set(poolKey, members);
      return members;
    };
    void input.wakeMatchingQuotaRecoveries({
      fetchedAtMs: snapshot.fetchedAtMs,
      matches: async ({ classification: failure, sessionId }) => {
        const service = resolveQualifiedConnectedAccountServiceForIngressServiceId(failure.serviceId);
        if (!service) return false;
        const serviceId = buildQualifiedPluginContributionKey(service);
        const allowanceRecovered = matchesAllowance(failure.providerLimitId ?? null);
        if (failure.groupId) {
          if ((!creditOnly && !allowanceRecovered)
            || (snapshot.providerId !== serviceId && !bindings.includesService(serviceId))) return false;
          // This only wakes a check. Selection decides whether the Session can continue.
          return (await readUsablePoolMembers(serviceId, failure.groupId, sessionId)).length > 0;
        }
        if (!failure.profileId || !allowanceRecovered || failure.quotaScope !== 'account') return false;
        const linked = store.resolveBySource({ serviceId, profileId: failure.profileId, bindingKind: 'profile' });
        return linked ? linked.recordId === snapshot.recordId : bindings.includesService(serviceId);
      },
      owns: input.owns,
    }).catch(() => logger.warn('[DAEMON RUN] Early connected-service usage-limit check failed'));
  });
}
