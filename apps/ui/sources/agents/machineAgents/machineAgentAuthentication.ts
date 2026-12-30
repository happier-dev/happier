import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { findAccountProviderConnectionForAgentV1 } from '@happier-dev/protocol/providers/connections/accountProviderActionV1';
import type { ProviderConnectionsCatalogV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { readAccountAgentProviderRequirements, readAccountProviderDeclarations } from '@/providers/catalog/accountProviderDeclarations';
import { refreshProviderCatalog } from '@/sync/engine/settings/providerCatalogEngine';
import { getProviderCatalogSnapshot } from '@/sync/store/settings/providerCatalogSnapshot';
import { selectAgentConnectedAccountPurposesForSessionSource } from '@happier-dev/protocol/connect/connected-account-purposes';
import { projectAgentConnectedAccountPurposeDefaultsToSessionBindings, resolveAgentConnectedAccountPurposeDefaults } from '@happier-dev/protocol/account/settings/connected-services';
import { sameQualifiedConnectedAccountGroupRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import type { TeamCredentialResourceCatalogEntryV1 } from '@happier-dev/protocol/teams';
import type { DaemonMergedProjectionInputsState } from '@/agents/backendCatalog/useDaemonMergedProjectionInputs';
import { getStorage } from '@/sync/domains/state/storage';
import { loadAccountProfile } from '@/sync/domains/state/accountProfilePersistence';
import type { Profile } from '@/sync/domains/profiles/profile';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { getCachedServerFeaturesSnapshot, getServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { resolveRuntimeFeatureDecisionFromSnapshot, type ServerFeaturesRuntimeSnapshot } from '@/sync/domains/features/featureDecisionRuntime';
import { resolveConnectedAccountUiNegotiation } from '@/sync/domains/connectedServices/resolveConnectedAccountUiNegotiation';
import { mergeConnectedAccountDescriptorProjections } from '@/sync/domains/connectedServices/connectedAccountDescriptorProjection';
import { projectConnectedServiceRegistryEntries, type ConnectedServiceRegistryEntry } from '@/sync/domains/connectedServices/connectedServiceRegistry';
import { readActiveSharedPoolMember } from '@/sync/domains/connectedServices/connectedAccountPurposeTargetEligibility';
import { buildQualifiedConnectedAccountGroupOptionsByServiceId, resolveProjectedConnectedAccountServiceKeys } from '@/sync/domains/connectedServices/qualifiedConnectedAccountServiceOptions';
import { presentConnectedAccountIdentity, type ConnectedAccountIdentityPresenter } from '@/sync/domains/connectedServices/maskAccountEmail';
import { refreshConnectedAccountCatalog } from '@/sync/engine/settings/connectedAccountCatalogEngine';
import { readConnectedMetadataCatalogSnapshot } from '@/sync/engine/settings/connectedMetadataCatalogEngine';
import { getConnectedMetadataCatalog } from '@/sync/store/settings/connectedMetadataCatalogSnapshot';
import { getConnectedAccountCatalogValue, type ConnectedAccountCatalogValue } from '@/sync/store/settings/connectedAccountCatalogSnapshot';
import { getTeamCredentialResourceCatalogSnapshot } from '@/sync/store/teams/teamsSnapshots';
import { homeTeamCredentialCatalogSelection } from '@/hooks/teams/homeTeamCredentialModelCatalog';
import type { MachineAgentInventoryObservation } from './machineAgentInventoryStore';
import { projectMachineAgentConnectedServices } from './machineAgentConnectedServices';

type AuthenticationObservation = Pick<MachineAgentInventoryObservation, 'connectedServicesByAgentId' | 'credentialSelectionsByAgentId'>;

/** The Machine whose Agents are projected. Another person's Machine uses an own connection only after a yes for it. */
export type MachineAgentAuthenticationMachine = Readonly<{ machineId: string; isShared: boolean }>;

export function readMachineAgentAuthenticationCredentialAudiences(input: Readonly<{
    purposeBindings: ConnectedAccountCatalogValue<'purposes'> | null;
    groups: Profile['connectedAccountGroupsV4'];
    accountGroupsEnabled: boolean;
}>): (string | null)[] {
    const audienceTeamIds = new Set<string | null>(input.purposeBindings?.teamResourceSelections?.map(selection => selection.teamId));
    if (input.accountGroupsEnabled) {
        for (const { target } of input.purposeBindings?.bindings ?? []) {
            if (target.kind !== 'group') continue;
            const group = input.groups.find(candidate => sameQualifiedConnectedAccountGroupRef(candidate.ref, target));
            const share = group && readActiveSharedPoolMember(group)?.teamCredential;
            if (share) audienceTeamIds.add(share.teamId);
        }
    }
    return [...audienceTeamIds];
}

/** One authentication projection for mounted inventory and imperative consumers. */
export function projectMachineAgentAuthentication(input: Readonly<{
    projection: DaemonMergedProjectionInputsState;
    machine: MachineAgentAuthenticationMachine;
    /** The person's saved Provider connections; `null` until they are read. */
    providerCatalog: ProviderConnectionsCatalogV1 | null;
    scope: ServerAccountScope | null;
    profile: Pick<Profile, 'connectedServicesV2' | 'connectedAccountsV4' | 'connectedAccountGroupsV4'>;
    purposeBindings: ConnectedAccountCatalogValue<'purposes'> | null;
    features: ServerFeaturesRuntimeSnapshot;
    accountGroupsEnabled: boolean;
    teamCredentialResources?: readonly TeamCredentialResourceCatalogEntryV1[];
    /** The person's own names for accounts and pools. */
    labelsByKey?: Record<string, string | undefined>;
    titleForService?: (entry: ConnectedServiceRegistryEntry) => string;
    presentIdentity?: ConnectedAccountIdentityPresenter;
}>): AuthenticationObservation {
    // A lost Machine projection leaves last-known authentication intact; it does not select native.
    if (!input.projection.inputs) return {};
    const agents = Object.entries(input.projection.inputs.mergedProviderProjectionById);
    const descriptors = input.projection.inputs.connectedAccountProjection;
    const resolution = mergeConnectedAccountDescriptorProjections(descriptors ? [descriptors] : []);
    const entries = resolution.kind === 'error' ? [] : projectConnectedServiceRegistryEntries({
        scopeKey: input.scope ? JSON.stringify(input.scope) : '', status: resolution.kind,
        descriptors: resolution.descriptors, conflicts: resolution.conflicts, errorReason: null,
    });
    const groupOptionsByServiceId = buildQualifiedConnectedAccountGroupOptionsByServiceId({
        groups: input.profile.connectedAccountGroupsV4,
        supportedServiceIds: resolveProjectedConnectedAccountServiceKeys(agents.flatMap(([, agent]) => agent.connectedAccounts ?? [])),
        labelsByKey: input.labelsByKey,
    });
    const connectedServicesByAgentId = projectMachineAgentConnectedServices({
        agents: agents.map(([agentId, agent]) => ({ agentId, connectedAccounts: agent.connectedAccounts ?? undefined })),
        profile: input.profile, accountTransport: resolveConnectedAccountUiNegotiation(input.features), entries, now: Date.now(),
        titleForService: input.titleForService, presentIdentity: input.presentIdentity, labelsByKey: input.labelsByKey,
        groupOptionsByServiceId: input.accountGroupsEnabled ? groupOptionsByServiceId : {},
    });
    const declarationContext = { kind: 'account' as const, projection: input.projection.inputs.pluginProjectionV2 };
    let providerDefinitions: ReturnType<typeof readAccountProviderDeclarations> | undefined;
    const readOwnConnection = (identity: (typeof agents)[number][1]['identity']): Readonly<{ label: string | null }> | null => {
        if (!identity || !input.providerCatalog?.connections.length) return null;
        const agentTargetKey = buildBackendTargetKeyV2({ kind: 'agent', identity });
        const agent = readAccountAgentProviderRequirements(agentTargetKey, declarationContext);
        if (!agent) return null;
        const connection = findAccountProviderConnectionForAgentV1({ catalog: input.providerCatalog, agentTargetKey, agent,
            definitions: providerDefinitions ??= readAccountProviderDeclarations(declarationContext),
            machineId: input.machine.machineId, machineIsShared: input.machine.isShared });
        return connection ? { label: connection.displayName } : null;
    };
    const credentialSelectionsByAgentId = Object.fromEntries(agents.map(([agentId, agent]) => {
        const declarations = selectAgentConnectedAccountPurposesForSessionSource(agent.connectedAccounts ?? [], 'local');
        const credentialBindings = agent.identity && input.purposeBindings
            ? projectAgentConnectedAccountPurposeDefaultsToSessionBindings(resolveAgentConnectedAccountPurposeDefaults({
                purposeBindings: input.purposeBindings, consumer: agent.identity, declarations,
            })) : null;
        const usesTeamResource = Object.values(credentialBindings?.bindingsByServiceId ?? {}).some(binding => binding.source === 'team_resource');
        return [agentId, {
            credentialBindings,
            // Retained admitted defaults remain useful while refreshing; unread defaults do not imply native.
            credentialBindingsReady: (declarations.length === 0 || Boolean(agent.identity && input.purposeBindings))
                && (!usesTeamResource || input.teamCredentialResources !== undefined),
            groupOptionsByServiceId, teamCredentialResources: input.teamCredentialResources,
            readOwnConnection: () => readOwnConnection(agent.identity),
        }];
    }));
    return { connectedServicesByAgentId, credentialSelectionsByAgentId };
}

function readAuthenticationProfile(scope: ServerAccountScope) {
    const state = getStorage().getState();
    return areServerAccountScopesEqual(state.profileScope, scope) ? state.profile : loadAccountProfile(scope);
}

/** Finite inventory demand acquires the same Account defaults as a mounted inventory. */
export async function loadMachineAgentAuthentication(input: Readonly<{
    scope: ServerAccountScope;
    machineId: string;
    projection: DaemonMergedProjectionInputsState;
    signal?: AbortSignal;
}>): Promise<void> {
    if (!Object.values(input.projection.inputs?.mergedProviderProjectionById ?? {}).some(agent => agent.connectedAccounts?.length)) return;
    const purposes = getConnectedAccountCatalogValue(input.scope, 'purposes');
    await Promise.all([
        getServerFeaturesSnapshot({ serverId: input.scope.serverId, signal: input.signal }),
        purposes.status !== 'ready' || purposes.stale
            ? refreshConnectedAccountCatalog(input.scope, 'purposes') : Promise.resolve(),
        // Names only: without them the accounts still project.
        readAuthenticationProfile(input.scope).connectedAccountsV4.length > 0
            ? readConnectedMetadataCatalogSnapshot(input.scope, input.signal, 'presentation').catch(() => undefined) : Promise.resolve(),
        getProviderCatalogSnapshot(input.scope)?.data ? Promise.resolve() : refreshProviderCatalog(input.scope, input.signal),
    ]);
}

/** Exact-scope held inputs; Team discovery remains owned by its existing catalog consumers. */
export function readMachineAgentAuthentication(input: Readonly<{
    scope: ServerAccountScope;
    machine: MachineAgentAuthenticationMachine;
    projection: DaemonMergedProjectionInputsState;
}>): AuthenticationObservation {
    if (!input.projection.inputs) return {};
    const state = getStorage().getState();
    const profile = readAuthenticationProfile(input.scope);
    const purposeBindings = getConnectedAccountCatalogValue(input.scope, 'purposes').value;
    const features = getCachedServerFeaturesSnapshot({ serverId: input.scope.serverId }) ?? { status: 'loading' as const };
    const accountGroupsEnabled = resolveRuntimeFeatureDecisionFromSnapshot({ featureId: 'connectedServices.accountGroups',
        settings: state.settings, snapshot: features, scope: { scopeKind: 'spawn', serverId: input.scope.serverId } })?.state === 'enabled';
    const audienceTeamIds = readMachineAgentAuthenticationCredentialAudiences({ purposeBindings, groups: profile.connectedAccountGroupsV4, accountGroupsEnabled });
    const teamCatalogs = audienceTeamIds.map(teamId => {
        const { address, application, executionMachineId } = homeTeamCredentialCatalogSelection({
            serverId: input.scope.serverId, teamId,
        });
        return getTeamCredentialResourceCatalogSnapshot(input.scope, address, application, executionMachineId);
    });
    const teamCredentialResources = teamCatalogs.length > 0 && teamCatalogs.every(catalog => catalog?.selectionCurrent === true && catalog.status === 'ready' && !catalog.stale)
        ? teamCatalogs.flatMap(catalog => catalog?.data ?? []) : undefined;
    return projectMachineAgentAuthentication({ ...input, providerCatalog: getProviderCatalogSnapshot(input.scope)?.data ?? null, profile, purposeBindings, features, accountGroupsEnabled, teamCredentialResources,
        labelsByKey: getConnectedMetadataCatalog(input.scope).labelsByKey,
        presentIdentity: identity => presentConnectedAccountIdentity({ hidden: state.localSettings.hideConnectedAccountIdentities === true,
            label: identity.label ?? null, labelKind: identity.labelKind, email: identity.email ?? null, accountId: identity.accountId ?? null }),
    });
}
