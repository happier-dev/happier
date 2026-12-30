import * as React from 'react';
import { shallow } from 'zustand/shallow';
import { useStorage } from '@/sync/domains/state/storage';
import type { StorageSubscriptionScope } from '@/sync/domains/state/storageSubscriptions';
import type { StorageState } from '@/sync/store/types';
import { loadAccountProfile } from '@/sync/domains/state/accountProfilePersistence';
import { profileDefaults } from '@/sync/domains/profiles/profile';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useConnectedAccountCatalog } from '@/sync/store/settings/useConnectedAccountCatalog';
import { selectConnectedMetadataLabels, useConnectedMetadataCatalog } from '@/hooks/server/connectedServices/useConnectedMetadataCatalog';
import { useServerFeaturesSnapshotForServerId } from '@/sync/domains/features/featureDecisionRuntime';
import { getCachedServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { useProjectedPluginLocalizedTextResolver } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { resolveConnectedServiceRegistryEntryDisplayName } from '@/components/settings/connectedServices/model/resolveConnectedServiceDisplayName';
import { useHomeTeamCredentialModelCatalog } from '@/hooks/teams/useHomeTeamCredentialModelCatalog';
import { useConnectedAccountIdentityPrivacy } from '@/hooks/ui/useConnectedAccountIdentityPrivacy';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { t } from '@/text';
import type { DaemonMergedProjectionInputsState } from '@/agents/backendCatalog/useDaemonMergedProjectionInputs';
import { useProviderCatalogSelection } from '@/sync/store/useProviderCatalog';
import type { ProviderCatalogSnapshot } from '@/sync/store/settings/providerCatalogSnapshot';
import { projectMachineAgentAuthentication, readMachineAgentAuthenticationCredentialAudiences, type MachineAgentAuthenticationMachine } from './machineAgentAuthentication';

const selectProviderCatalogData = (snapshot: ProviderCatalogSnapshot | null) => snapshot?.data ?? null;

const MACHINE_AGENT_AUTH_PROFILE_SCOPE: StorageSubscriptionScope = Object.freeze({
    profileScope: true,
    profile: Object.freeze(['connectedServicesV2', 'connectedAccountsV4', 'connectedAccountGroupsV4']),
});

const selectMachineAgentAuthProfileSlice = (state: StorageState) => ({
    scope: state.profileScope,
    connectedServicesV2: state.profile.connectedServicesV2,
    connectedAccountsV4: state.profile.connectedAccountsV4,
    connectedAccountGroupsV4: state.profile.connectedAccountGroupsV4,
});

/** Scoped Account inputs for both detailed inventory and passive fleet summaries. No Machine probes. */
export function useMachineAgentAuthentication(input: Readonly<{
    lifetime: ServerAccountScopeLifetime | null;
    serverId: string;
    enabled: boolean;
    sourceMachineId?: string;
}>) {
    const { lifetime, serverId, enabled } = input;
    const profileSlice = useStorage(selectMachineAgentAuthProfileSlice, MACHINE_AGENT_AUTH_PROFILE_SCOPE, shallow);
    const savedProfile = React.useMemo(() => lifetime ? loadAccountProfile(lifetime.scope) : profileDefaults, [lifetime]);
    const profile = lifetime && areServerAccountScopesEqual(profileSlice.scope, lifetime.scope) ? profileSlice : savedProfile;
    const purposeCatalog = useConnectedAccountCatalog('purposes', enabled ? lifetime?.scope ?? null : null);
    const labelsByKey = useConnectedMetadataCatalog(lifetime?.scope ?? null, selectConnectedMetadataLabels,
        { enabled: enabled && profile.connectedAccountsV4.length > 0 });
    const providerCatalog = useProviderCatalogSelection(selectProviderCatalogData, lifetime?.scope ?? null, { enabled });
    const liveFeatures = useServerFeaturesSnapshotForServerId(serverId, { enabled });
    // Every producer of one Machine inventory must evaluate the same Account fact. The imperative reader
    // (`readMachineAgentAuthentication`) uses the settled cache; a mounted observer whose own snapshot is
    // still loading (disabled, or one render behind enabling) must not publish an undetermined Connected
    // Account shape over it, which the next publication reverses and re-renders every consumer.
    const features = liveFeatures.status === 'loading' ? getCachedServerFeaturesSnapshot({ serverId }) ?? liveFeatures : liveFeatures;
    const accountGroupsEnabled = useFeatureEnabled(enabled ? 'connectedServices.accountGroups' : null, { scopeKind: 'spawn', serverId });
    const localize = useProjectedPluginLocalizedTextResolver();
    const { present } = useConnectedAccountIdentityPrivacy();
    const audienceTeamIds = React.useMemo(() => readMachineAgentAuthenticationCredentialAudiences({
        purposeBindings: purposeCatalog.value, groups: profile.connectedAccountGroupsV4, accountGroupsEnabled,
    }), [accountGroupsEnabled, profile.connectedAccountGroupsV4, purposeCatalog.value]);
    const teamCatalog = useHomeTeamCredentialModelCatalog({ serverId,
        machineId: input.sourceMachineId,
        enabled: enabled && audienceTeamIds.length > 0 });
    const teamCredentialResources = teamCatalog.current ? teamCatalog.resources : undefined;
    return React.useCallback((projection: DaemonMergedProjectionInputsState, machine: MachineAgentAuthenticationMachine) => projectMachineAgentAuthentication({
        projection, machine, providerCatalog, scope: lifetime?.scope ?? null, profile, purposeBindings: purposeCatalog.value, features,
        accountGroupsEnabled, teamCredentialResources, labelsByKey,
        titleForService: entry => resolveConnectedServiceRegistryEntryDisplayName(entry, t, localize), presentIdentity: present,
    }), [accountGroupsEnabled, features, labelsByKey, lifetime, localize, present, profile, providerCatalog, purposeCatalog.value, teamCredentialResources]);
}
