import { isSessionModelRefSourceBound, type PersonalSessionModelRef } from '@happier-dev/protocol/providers/selection/v2';
import type { TeamCredentialProviderModelSelectionV1 } from '@happier-dev/protocol';
import type { SelectedProviderConnectionV1 } from '@happier-dev/protocol/providers/connections/selectedConnectionV1';

import { withSelectedProvider } from '@/daemon/providers/lentProvider';
import { traceRunPreparationPhase } from '@/providers/diagnostics';
import { readProviderProjectionSnapshot } from '@/providers/settings/read';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { explainRejectedProviderModel } from '@/providers/lifecycle/explainRejectedProviderModel';
import type { AccountSettingsSnapshotResolver } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { SessionTeamCredentialLaunchUnavailableError } from '@/session/services/sessionTeamCredentialLaunchError';
import { hasConnectedExecutionRunBinding } from './connectedServicesEnv';

import { executionRunContributionSnapshotUnavailable } from '../contributionSnapshotLease';
import type { ExecutionRunRetainedInteractionScope } from '../retainedInteractionEligibility';
import {
    prepareExecutionRunProviderLaunch,
    type ExecutionRunProviderLaunchServices,
    type PreparedExecutionRunProviderLaunch,
} from './providerLaunch';

/** Session runners consume their pinned daemon service. Native Team delivery
 * never acquires guest-local preparation or detached Run custody. */
export function assertExecutionRunProviderLaunchPlacement(input: Readonly<{
    scope: ExecutionRunRetainedInteractionScope;
    selection?: PersonalSessionModelRef;
    teamCredentialModel?: Pick<TeamCredentialProviderModelSelectionV1, 'deliveryMode'>;
    providerLaunch?: ExecutionRunProviderLaunchServices;
}>): void {
    const isNativeTeamDelivery = input.teamCredentialModel?.deliveryMode === 'vendor-native';
    if (isNativeTeamDelivery && input.scope === 'detached') {
        throw new SessionTeamCredentialLaunchUnavailableError();
    }
    const sourceBound = input.selection && isSessionModelRefSourceBound(input.selection);
    if (input.scope === 'session_owned' && (sourceBound || isNativeTeamDelivery) && !input.providerLaunch) {
        throw executionRunContributionSnapshotUnavailable();
    }
}

export type ExecutionRunBroughtProvider = SelectedProviderConnectionV1 & Readonly<{
    requesterOperation?: SavedSecretOperationContextV1;
}>;

type RuntimeProviderPreparation = Omit<Parameters<typeof prepareExecutionRunProviderLaunch>[0],
    'featureEnabled' | 'accountSettingsSnapshot' | 'savedSecretOperationContext'> & Readonly<{
    scope: ExecutionRunRetainedInteractionScope;
    controllerOccurrenceId?: string;
    backgroundTaskDirect?: true | 'voice_auto';
    providerLaunch?: ExecutionRunProviderLaunchServices;
    resolveProvidersFeatureEnabled?: () => boolean | Promise<boolean>;
    resolveAccountSettingsSnapshot?: AccountSettingsSnapshotResolver;
    /** The selected connection and key supplied for this Run. */
    broughtProvider?: ExecutionRunBroughtProvider;
}>;

export async function prepareExecutionRunRuntimeProviderLaunch(
    input: RuntimeProviderPreparation,
): Promise<PreparedExecutionRunProviderLaunch> {
    assertExecutionRunProviderLaunchPlacement(input);
    const { scope: _scope, controllerOccurrenceId, backgroundTaskDirect, providerLaunch, resolveProvidersFeatureEnabled,
        resolveAccountSettingsSnapshot, broughtProvider, ...preparation } = input;
    const trace = <T>(phase: Parameters<typeof traceRunPreparationPhase>[1], work: () => T | Promise<T>) =>
        traceRunPreparationPhase(input.runId, phase, input.signal, work);
    const requesterOperation = broughtProvider?.requesterOperation;
    const accountSettingsSnapshot = requesterOperation ? null
        : await trace('account_snapshot', () => resolveAccountSettingsSnapshot?.({ signal: input.signal })) ?? null;
    const selection = input.selection;
    const team = input.teamCredentialModel;
    const sourceBound = selection && isSessionModelRefSourceBound(selection);
    if (providerLaunch && (sourceBound || team || (input.connectedServices != null && hasConnectedExecutionRunBinding(input.connectedServices)))) {
        const expectedAccountSettingsScopeKey = accountSettingsSnapshot?.scopeKey ?? resolveAccountSettingsSnapshot?.admittedAccountScopeKey;
        if (!expectedAccountSettingsScopeKey) {
            if (team) throw new SessionTeamCredentialLaunchUnavailableError();
            throw Object.assign(new Error('provider_connection_not_found'), { code: 'provider_connection_not_found' });
        }
        const prepared = await trace('provider_launch', () => providerLaunch.prepareLaunch({
            ...(backgroundTaskDirect ? { backgroundTaskDirect } : {}),
            ...(team ? { selection: { agentTargetKey: team.agentTargetKey, providerConnectionId: null, modelId: team.modelId },
                teamCredentialModel: team } : selection ? { selection } : {}),
            backendTarget: input.backendTarget,
            ...(input.runnerAgentTarget ? { runnerAgentTarget: input.runnerAgentTarget } : {}),
            sessionConfigOptionOverrides: input.sessionConfigOptionOverrides,
            agentId: input.agentId, runId: input.runId,
            ...(controllerOccurrenceId ? { controllerOccurrenceId } : {}),
            connectedServices: input.connectedServices ?? null,
            expectedAccountSettingsScopeKey,
        }, input.signal));
        if (prepared.cleanupOnExit) input.retainCleanup?.(prepared.cleanupOnExit);
        const catalog = accountSettingsSnapshot?.providerConnectionsCatalog;
        const connectionId = prepared.providerBinding?.connectionId;
        if (!prepared.providerBinding || !connectionId) return prepared;
        const connection = catalog?.status === 'ready' ? catalog.catalog.connections.find(({ id }) => id === connectionId) : undefined;
        // The daemon's answer carries facts only, so this process explains a refused model itself.
        // It names the connection only when something here has loaded the connections.
        const binding = { connectionId, model: prepared.providerBinding.model, upstream: prepared.providerBinding.upstream,
            ...(connection ? { displaySnapshot: { connectionName: connection.displayName } } : {}) };
        return { ...prepared, explainFailure: cause => explainRejectedProviderModel(cause,
            { happyHomeDir: input.happyHomeDir, machineId: input.machineId, binding }) };
    }
    const operation = requesterOperation ?? resolveAccountSettingsSnapshot?.readOperationContext?.() ?? undefined;
    const brought = operation && broughtProvider && (requesterOperation
        ? projectBroughtRequesterProvider(operation, broughtProvider)
        : withSelectedProvider(operation, broughtProvider));
    return await trace('provider_launch', () => prepareExecutionRunProviderLaunch({
        ...preparation, featureEnabled: async () => await trace('provider_features', () => resolveProvidersFeatureEnabled?.()) === true,
        accountSettingsSnapshot: brought ? brought.readSnapshot() : accountSettingsSnapshot,
        ...(backgroundTaskDirect ? { backgroundTaskDirect } : {}),
        savedSecretOperationContext: brought ?? operation,
    }));
}

function projectBroughtRequesterProvider(
    requester: SavedSecretOperationContextV1,
    selected: SelectedProviderConnectionV1,
): SavedSecretOperationContextV1 {
    const operation = { ...requester, selectedProviderConnection: selected };
    const snapshot = readProviderProjectionSnapshot(operation);
    // Detached guests can supply this connection while their Account Settings stay closed.
    return { ...operation, readSnapshot: () => snapshot };
}
