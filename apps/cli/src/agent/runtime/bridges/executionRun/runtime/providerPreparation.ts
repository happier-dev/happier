import { isSessionModelRefSourceBound, type PersonalSessionModelRef } from '@happier-dev/protocol/providers/selection/v2';
import type { TeamCredentialProviderModelSelectionV1 } from '@happier-dev/protocol';
import type { SelectedProviderConnectionV1 } from '@happier-dev/protocol/providers/connections/selectedConnectionV1';

import { withSelectedProvider } from '@/daemon/providers/lentProvider';
import { traceRunPreparationPhase } from '@/providers/diagnostics';
import { readProviderProjectionSnapshot } from '@/providers/settings/read';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import type { AccountSettingsSnapshotResolver } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { SessionTeamCredentialLaunchUnavailableError } from '@/session/services/sessionTeamCredentialLaunchError';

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
    const readScopedRunProvider = input.scope === 'detached' ? resolveAccountSettingsSnapshot?.readScopedRunProvider : undefined;
    const scopedProvider = readScopedRunProvider
        ? await trace('account_snapshot', () => readScopedRunProvider(input.selection, input.signal)) : null;
    const accountSettingsSnapshot = readScopedRunProvider || requesterOperation ? scopedProvider?.snapshot ?? null
        : await trace('account_snapshot', () => resolveAccountSettingsSnapshot?.({ signal: input.signal })) ?? null;
    const selection = input.selection;
    const team = input.teamCredentialModel;
    const sourceBound = selection && isSessionModelRefSourceBound(selection);
    // A native sign-in can discover a Team model during Connected Service materialization.
    // Only the actual Provider or Team model can occupy the retained launch slot.
    if (providerLaunch && (sourceBound || team)) {
        const expectedAccountSettingsScopeKey = accountSettingsSnapshot?.scopeKey ?? resolveAccountSettingsSnapshot?.admittedAccountScopeKey;
        const sessionBrokerWithoutSignIn = input.scope === 'session_owned' && team?.deliveryMode === 'brokered';
        if (!expectedAccountSettingsScopeKey && !sessionBrokerWithoutSignIn) {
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
            ...(input.providerConnectedServices ? { providerConnectedServices: input.providerConnectedServices } : {}),
            ...(expectedAccountSettingsScopeKey ? { expectedAccountSettingsScopeKey } : {}),
        }, input.signal));
        if (prepared.cleanupOnExit) input.retainCleanup?.(prepared.cleanupOnExit);
        return prepared;
    }
    const operation = requesterOperation ?? resolveAccountSettingsSnapshot?.readOperationContext?.() ?? undefined;
    const brought = operation && broughtProvider && (requesterOperation
        ? projectBroughtRequesterProvider(operation, broughtProvider)
        : withSelectedProvider(operation, broughtProvider));
    return await trace('provider_launch', () => prepareExecutionRunProviderLaunch({
        ...preparation, featureEnabled: async () => await trace('provider_features', () => resolveProvidersFeatureEnabled?.()) === true,
        // A scoped Review carries the requester’s chosen model. The Machine Account’s catalog cannot answer for it.
        readModelProjection: scopedProvider ? undefined : preparation.readModelProjection,
        accountSettingsSnapshot: brought ? brought.readSnapshot() : accountSettingsSnapshot,
        ...(backgroundTaskDirect ? { backgroundTaskDirect } : {}),
        savedSecretOperationContext: brought ?? operation,
        ...(scopedProvider ? { grantedProviderSecrets: scopedProvider.grantedSecrets } : {}),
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
