import * as React from 'react';
import { buildQualifiedPluginContributionKey, type PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import {
  holdsConnectedAccountForService,
  sameQualifiedConnectedAccountRef,
  type QualifiedConnectedAccountRef,
} from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import type { ConnectSheetAccountRequest } from '@/components/settings/connectedServices/setup/ConnectedServiceSetupModal';
import { presentConnectSheet } from '@/components/settings/connectedServices/setup/ConnectedServiceSetupModal';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { storage, useStorage } from '@/sync/domains/state/storageStore';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { useHomeTeamCredentialModelCatalog, type HomeTeamCredentialModelCatalog } from '@/hooks/teams/useHomeTeamCredentialModelCatalog';
import { holdsEntitledTeamResourceForService } from '@/sync/domains/connectedServices/connectedAccountPurposeTargetChoices';

const inventoryKeys = { profile: ['id', 'connectedAccountsV4'], profileScope: true } as const;

/**
 * A credential choice the Account cannot make yet: it has no account at all for `service`, by the same rule as the
 * deploy suggestion catalog (unknown until that Account's profile is loaded). `connect` runs the one shared Connect flow and hands the new account to `onConnected`.
 * A form on the shown Account's page with no lifetime of its own passes null: the shown profile decides, and the
 * Connect sheet opens for the active Account (it retires itself if that Account changes).
 */
export function useFirstConnection(
  lifetime: ServerAccountScopeLifetime | null,
  service: PluginContributionIdentityV1 | null,
  onConnected: (account: QualifiedConnectedAccountRef) => void,
  initialMachineTarget?: ConnectSheetAccountRequest['initialMachineTarget'],
  teamCredentialCatalog?: Pick<HomeTeamCredentialModelCatalog, 'resources' | 'resourceStatusByKey' | 'current' | 'condition'>,
) {
  const serverId = lifetime?.scope.serverId ?? null;
  const teamResourcesEnabled = useFeatureEnabled('teams.credentialResources', {
    scopeKind: 'spawn',
    ...(serverId ? { serverId } : {}),
  });
  const ownTeamCatalog = useHomeTeamCredentialModelCatalog({
    serverId,
    enabled: Boolean(service) && teamResourcesEnabled && teamCredentialCatalog === undefined,
  });
  const effectiveTeamCatalog = teamCredentialCatalog ?? (teamResourcesEnabled ? ownTeamCatalog : undefined);
  const hasEntitledTeamResource = Boolean(
    service && effectiveTeamCatalog
    && holdsEntitledTeamResourceForService(effectiveTeamCatalog.resources, service, effectiveTeamCatalog.resourceStatusByKey),
  );
  const teamCatalogLoading = Boolean(
    service && effectiveTeamCatalog && !hasEntitledTeamResource
    && (effectiveTeamCatalog.condition?.reason === 'loading' || (!effectiveTeamCatalog.current && effectiveTeamCatalog.condition === null)),
  );
  const [acknowledged, setAcknowledged] = React.useState<Readonly<{
    account: QualifiedConnectedAccountRef;
    lifetime: ServerAccountScopeLifetime | null;
    scope: ServerAccountScopeLifetime | null;
    status: 'awaitingPublication' | 'checking' | 'unavailable';
  }> | null>(null);
  const awaiting = acknowledged && acknowledged.lifetime === lifetime && service
    && buildQualifiedPluginContributionKey(acknowledged.account.service) === buildQualifiedPluginContributionKey(service)
    ? acknowledged.account : null;
  const inventory = useStorage((state) => {
    const accountId = lifetime?.scope.accountId ?? state.profileScope?.accountId ?? null;
    if (!service || accountId === null || state.profile.id !== accountId) return awaiting ? 'settling' : 'unknown';
    const accounts = state.profile.connectedAccountsV4 ?? [];
    if (awaiting && !accounts.some(candidate => sameQualifiedConnectedAccountRef(candidate.ref, awaiting))) return 'settling';
    return holdsConnectedAccountForService(accounts, service) ? 'available' : 'missing';
  }, inventoryKeys);
  // The Account profile settles the saved connection through push. Retry reads it if delivery was missed.
  React.useEffect(() => {
    if (!acknowledged) return;
    if (!awaiting || inventory === 'available') {
      setAcknowledged(null);
      return;
    }
    if (acknowledged.status !== 'checking') return;
    const scope = acknowledged.scope;
    const controller = new AbortController();
    const settleUnavailable = () => setAcknowledged(current =>
      current === acknowledged ? { ...current, status: 'unavailable' } : current);
    const retirement = scope?.onRetire(() => {
      controller.abort();
      settleUnavailable();
    });
    void (async () => {
      try {
        if (scope?.isCurrent()) {
          const { refreshAccountProfileOnce } = await import('@/sync/engine/account/syncAccount');
          await refreshAccountProfileOnce(scope, controller.signal, profile => {
            if (!profile.connectedAccountsV4.some(account => sameQualifiedConnectedAccountRef(account.ref, awaiting))) return;
            const state = storage.getState();
            // A push that already settled this connection is newer than the pending read.
            if (areServerAccountScopesEqual(state.profileScope, scope.scope)
              && state.profile.connectedAccountsV4.some(account => sameQualifiedConnectedAccountRef(account.ref, awaiting))) return;
            state.applyProfileForScope(scope.scope, profile);
          });
        }
      } catch {
        // The connection stays saved. The person can retry the profile read.
      } finally {
        if (!controller.signal.aborted) settleUnavailable();
      }
    })();
    return () => {
      retirement?.dispose();
      controller.abort();
    };
  }, [acknowledged, awaiting, inventory]);
  const retry = React.useCallback(() => setAcknowledged(current =>
    current && current.status !== 'checking' ? { ...current, status: 'checking' } : current), []);
  const connect = async () => {
    if (!service) return;
    const scope = lifetime ?? captureActiveServerAccountScopeLifetime();
    const result = await presentConnectSheet({
      ...(lifetime ? { scope: lifetime.scope } : {}),
      service,
      intent: 'add',
      ...(initialMachineTarget ? { initialMachineTarget } : {}),
    });
    if (result.kind === 'dismissed' || scope && !scope.isCurrent()) return;
    setAcknowledged({ account: result.account, lifetime, scope, status: 'awaitingPublication' });
    onConnected(result.account);
  };
  return {
    missing: inventory === 'missing' && !hasEntitledTeamResource && !teamCatalogLoading,
    awaitingPublication: inventory === 'settling' && acknowledged?.status === 'awaitingPublication',
    pending: inventory === 'settling' && acknowledged?.status === 'checking',
    unavailable: inventory === 'settling' && acknowledged?.status === 'unavailable',
    connect,
    retry,
  };
}
