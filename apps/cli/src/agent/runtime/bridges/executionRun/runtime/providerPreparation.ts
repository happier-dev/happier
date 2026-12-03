import { isSessionModelRefSourceBound, type PersonalSessionModelRef } from '@happier-dev/protocol/providers/selection/v2';
import type { TeamCredentialProviderModelSelectionV1 } from '@happier-dev/protocol';

import { traceRunPreparationPhase } from '@/providers/diagnostics';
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

type RuntimeProviderPreparation = Omit<Parameters<typeof prepareExecutionRunProviderLaunch>[0],
    'featureEnabled' | 'accountSettingsSnapshot' | 'savedSecretOperationContext'> & Readonly<{
    scope: ExecutionRunRetainedInteractionScope;
    controllerOccurrenceId?: string;
    backgroundTaskDirect?: true | 'voice_auto';
    providerLaunch?: ExecutionRunProviderLaunchServices;
    resolveProvidersFeatureEnabled?: () => boolean | Promise<boolean>;
    resolveAccountSettingsSnapshot?: AccountSettingsSnapshotResolver;
}>;

export async function prepareExecutionRunRuntimeProviderLaunch(
    input: RuntimeProviderPreparation,
): Promise<PreparedExecutionRunProviderLaunch> {
    assertExecutionRunProviderLaunchPlacement(input);
    const { scope: _scope, controllerOccurrenceId, backgroundTaskDirect, providerLaunch, resolveProvidersFeatureEnabled,
        resolveAccountSettingsSnapshot, ...preparation } = input;
    const trace = <T>(phase: Parameters<typeof traceRunPreparationPhase>[1], work: () => T | Promise<T>) =>
        traceRunPreparationPhase(input.runId, phase, input.signal, work);
    const accountSettingsSnapshot = await trace('account_snapshot', () => resolveAccountSettingsSnapshot?.({ signal: input.signal })) ?? null;
    const selection = input.selection;
    const nativeTeam = input.teamCredentialModel?.deliveryMode === 'vendor-native' ? input.teamCredentialModel : undefined;
    // A brokered or direct Team model is opened only by the Run Team preparer,
    // the Session host's daemon binding owner that Session launches use too.
    // The pinned service carries native Team delivery alone; handing it any
    // other Team Run would launch without the Team tuple (own-account fallback).
    const pinnedTeamEligible = !input.teamCredentialModel || nativeTeam;
    const sourceBound = selection && isSessionModelRefSourceBound(selection);
    if (providerLaunch && pinnedTeamEligible && (sourceBound || nativeTeam || (input.connectedServices != null && hasConnectedExecutionRunBinding(input.connectedServices)))) {
        const expectedAccountSettingsScopeKey = accountSettingsSnapshot?.scopeKey;
        if (!expectedAccountSettingsScopeKey) {
            if (nativeTeam) throw new SessionTeamCredentialLaunchUnavailableError();
            throw Object.assign(new Error('provider_connection_not_found'), { code: 'provider_connection_not_found' });
        }
        const prepared = await trace('provider_launch', () => providerLaunch.prepareLaunch({
            ...(backgroundTaskDirect ? { backgroundTaskDirect } : {}),
            ...(nativeTeam ? { selection: { agentTargetKey: nativeTeam.agentTargetKey,
                providerConnectionId: null, modelId: nativeTeam.modelId } } : selection ? { selection } : {}),
            ...(nativeTeam ? { teamCredentialModel: nativeTeam } : {}),
            backendTarget: input.backendTarget,
            ...(input.runnerAgentTarget ? { runnerAgentTarget: input.runnerAgentTarget } : {}),
            sessionConfigOptionOverrides: input.sessionConfigOptionOverrides,
            agentId: input.agentId, runId: input.runId,
            ...(controllerOccurrenceId ? { controllerOccurrenceId } : {}),
            connectedServices: input.connectedServices ?? null,
            expectedAccountSettingsScopeKey,
        }, input.signal));
        if (prepared.cleanupOnExit) input.retainCleanup?.(prepared.cleanupOnExit);
        return prepared;
    }
    return await trace('provider_launch', () => prepareExecutionRunProviderLaunch({
        ...preparation, featureEnabled: async () => await trace('provider_features', () => resolveProvidersFeatureEnabled?.()) === true, accountSettingsSnapshot,
        ...(backgroundTaskDirect ? { backgroundTaskDirect } : {}),
        savedSecretOperationContext: resolveAccountSettingsSnapshot?.readOperationContext?.() ?? undefined,
    }));
}
