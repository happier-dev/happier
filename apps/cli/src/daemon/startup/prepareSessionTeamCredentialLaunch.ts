import type { ActionExecutorDeps } from '@happier-dev/protocol';
import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';
import {
    normalizeSessionTeamCredentialLaunch,
    SessionTeamCredentialLaunchUnavailableError,
    type NormalizedSessionTeamCredentialLaunch,
} from '@/session/services/sessionTeamCredentialLaunch';
import type { SpawnSessionOptions } from '@/session/shared/spawnSessionContract';
import { readQualifiedSessionTeamCredentialResources, readSessionTeamCredentialApplications } from '@/session/services/sessionTeamCredentialProviderCatalog';
import { assertSessionTeamCredentialNativeModel, type SessionTeamCredentialInstalledModelRead } from '@/providers/broker/sessionTeamCredentialNativeBinding';
import { assertTeamCredentialModelAdmission } from '@/providers/broker/teamCredentialModelCompatibility';
import type { SessionTeamCredentialBindingIntentV1 } from '@happier-dev/protocol/teams';
import { teamCredentialDisplayNamePrivateLabelBindingV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { projectTeamCredentialLaunchFailure } from '@/session/services/sessionTeamCredentialLaunchError';
import { readSessionModelSelectionProviderConnectionId } from '@happier-dev/protocol/providers/selection/v2';

/** The daemon's Team preparation adapter; domain admission stays with the shared normalizer. */
export async function prepareSessionTeamCredentialLaunch(input: Readonly<{
    options: SpawnSessionOptions;
    executionMachineId?: string;
    acceptedTeamCredentialBinding?: SessionTeamCredentialBindingIntentV1 | null;
    usesSessionGrants?: boolean;
    resolveDefaultBrokeredPoolModel?: Readonly<{ preferredModelId?: string }>;
    readInstalledTeamCredentialProviderModel?: SessionTeamCredentialInstalledModelRead;
    agentId: string | null;
    agentTargetKey: string;
    lease: PluginRuntimeRegistryLease;
    homeDomainAction: ActionExecutorDeps['homeDomainAction'];
    privateLabelOpen?: ActionExecutorDeps['privateLabelOpen'];
    signal?: AbortSignal;
}>): Promise<NormalizedSessionTeamCredentialLaunch> {
    const { agentId, homeDomainAction } = input;
    if (!agentId) throw new SessionTeamCredentialLaunchUnavailableError('agent_unavailable', 'agent_requirements');
    const accepted = input.acceptedTeamCredentialBinding;
    if (input.options.existingSessionId && input.options.teamCredentialBindings?.some(binding =>
        binding.slot.kind === 'provider_model' && binding.resourceId !== null && binding.deliveryMode === 'vendor-native')
        && !(accepted?.resourceId && accepted.slot.kind === 'provider_model' && accepted.deliveryMode === 'vendor-native')) {
        throw new SessionTeamCredentialLaunchUnavailableError();
    }
    if (input.options.existingSessionId && accepted?.resourceId && accepted.slot.kind === 'provider_model'
        && accepted.deliveryMode === 'vendor-native') {
        const selection = input.options.modelSelection;
        const model = selection?.ref;
        if (!selection || !model || model.agentTargetKey !== input.agentTargetKey
            || readSessionModelSelectionProviderConnectionId(selection) !== null
            || !input.readInstalledTeamCredentialProviderModel
            || (accepted.providerModelSelection?.executionMachineId && accepted.providerModelSelection.executionMachineId !== input.executionMachineId)) {
            throw new SessionTeamCredentialLaunchUnavailableError();
        }
        try {
            const row = await input.readInstalledTeamCredentialProviderModel({ sessionId: input.options.existingSessionId,
                binding: accepted, agentTargetKey: input.agentTargetKey, modelId: model.modelId, signal: input.signal });
            assertSessionTeamCredentialNativeModel({ row, binding: accepted,
                agentTargetKey: input.agentTargetKey, modelId: model.modelId });
            const descriptor = await assertTeamCredentialModelAdmission({ model: { ...row, deliveryMode: 'vendor-native' },
                lease: input.lease, agentId, signal: input.signal });
            return { options: { ...input.options, teamCredentialBindings: [
                ...(input.options.teamCredentialBindings ?? []).filter(binding => binding.slot.kind !== 'provider_model'), accepted,
            ] }, teamModelRow: { ...row, descriptor } };
        } catch (error) {
            throw projectTeamCredentialLaunchFailure(error, 'binding', 'team_credential_provider_selection_not_current');
        }
    }
    if (!homeDomainAction) throw new SessionTeamCredentialLaunchUnavailableError('provider_catalog_unavailable', 'resource_catalog');
    const applications = readSessionTeamCredentialApplications({ ...input, agentId });
    return await normalizeSessionTeamCredentialLaunch({
        options: input.options, agentId, agentTargetKey: input.agentTargetKey,
        executionMachineId: input.executionMachineId,
        usesSessionGrants: input.usesSessionGrants, resolveDefaultBrokeredPoolModel: input.resolveDefaultBrokeredPoolModel,
        contributions: input.lease.registry.contributes, applications,
        readCatalog: scope => readQualifiedSessionTeamCredentialResources({ ...scope, homeDomainAction,
            lease: input.lease, agentId, signal: input.signal, executionMachineId: input.executionMachineId }),
        // A name that cannot be opened leaves the refusal without one; it never replaces the refusal.
        readConnectionName: async resource => await input.privateLabelOpen?.({
            binding: teamCredentialDisplayNamePrivateLabelBindingV1(resource.id), label: resource.displayName,
            readPolicy: { kind: 'team-resource' }, ...(input.signal ? { signal: input.signal } : {}),
        }, { surface: 'cli' }).catch(() => null) ?? null,
    });
}
