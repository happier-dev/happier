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
    const organization = snapshot.recordKey.quotaScope === 'organization' ? snapshot.recordKey.quotaScopeId ?? null : null;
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
        if (!failure.profileId || (creditOnly && !failure.groupId)) return false;
        const service = resolveQualifiedConnectedAccountServiceForIngressServiceId(failure.serviceId);
        if (!service) return false;
        const serviceId = buildQualifiedPluginContributionKey(service);
        if (failure.groupId && (snapshot.providerId === serviceId || bindings.includesService(serviceId))) {
          // Another account of the pool can end the wait; the failed account must match exactly, below.
          const members = await readUsablePoolMembers(serviceId, failure.groupId, sessionId);
          if (members.length > 0 && !members.includes(failure.profileId)) return true;
          if (snapshot.accountSubject.kind === 'provisionalLocalSubject') {
            return members.includes(failure.profileId) && !failure.sourceProviderAccountId
              && snapshot.recordKey.quotaScope === 'account'
              && (failure.quotaScope === 'account' || (failure.quotaScope === 'unknown' && Boolean(failure.providerLimitId)))
              && matchesAllowance(failure.providerLimitId ?? null);
          }
        }
        if (!matchesAllowance(failure.providerLimitId ?? null)) return false;
        if (failure.groupId) {
          return failure.groupGeneration != null && Boolean(failure.sourceProviderAccountId)
            && snapshot.accountSubject.kind === 'providerSubject'
            && failure.sourceProviderAccountId === snapshot.recordKey.accountSubjectId
            && (failure.sourceProviderOrganizationId ?? null) === organization
            && (failure.quotaScope !== 'organization' || organization !== null)
            && store.resolveBySource({ serviceId, profileId: failure.profileId, bindingKind: 'group_member',
              groupId: failure.groupId, groupGeneration: failure.groupGeneration })?.recordId === snapshot.recordId;
        }
        if (failure.quotaScope !== 'account') return false;
        const linked = store.resolveBySource({ serviceId, profileId: failure.profileId, bindingKind: 'profile' });
        return linked ? linked.recordId === snapshot.recordId : bindings.includesService(serviceId);
      },
      owns: input.owns,
    }).catch(() => logger.warn('[DAEMON RUN] Early connected-service usage-limit check failed'));
  });
}
