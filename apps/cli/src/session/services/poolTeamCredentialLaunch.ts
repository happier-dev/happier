import type { ActionExecutorDeps, ConnectedServiceBindingsV2, TeamCredentialProviderModelSelectionV1 } from '@happier-dev/protocol';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import type { ConnectedAccountSessionModelRefV2, SessionModelSelectionV2 } from '@happier-dev/protocol/providers/selection/v2';
import type { SessionTeamCredentialBindingIntentV1 } from '@happier-dev/protocol/teams';
import type { TeamCredentialResourceRefV1 } from '@happier-dev/protocol/teams/credentials/resourceRefV1';

import { SessionTeamCredentialBindingRejectedError } from '@/api/session/sessionCreationInitialAccess';
import { readActiveTeamCredentialGroupMember } from '@/daemon/connectedServices/accountGroups/switching/buildConnectedServiceAuthGroupSwitchState';
import { createSpawnBindingAccountApi } from '@/daemon/connectedServices/spawnBindingAccountApi';
import { prepareSessionTeamCredentialLaunch } from '@/daemon/startup/prepareSessionTeamCredentialLaunch';
import type { ResolvedContributionRegistry } from '@/plugins/projection/registry/types';
import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';
import { readProviderConnectedAccountSessionBindings } from '@/providers/modelManagement/connectedAccountCatalog';
import { resolveProviderContributionRegistryView } from '@/providers/registry/contributions';
import { filterSuppressedConnectedServiceBindings } from '@/providers/spawn/authorize';
import { readSessionTeamCredentialResourceCatalog } from './sessionTeamCredentialCatalog';
import { projectTeamCredentialLaunchFailure, SessionTeamCredentialLaunchUnavailableError } from './sessionTeamCredentialLaunchError';
import type { NormalizedSessionTeamCredentialLaunch } from './sessionTeamCredentialLaunch';

/** The shared Team account a person's own pool runs on now, or null while one of their own accounts is active. */
export async function readPoolActiveTeamCredential(input: Readonly<{
    token: string;
    contributes: Pick<ResolvedContributionRegistry, 'providersByContributionKey'>;
    ref: ConnectedAccountSessionModelRefV2;
    connectedServices: ConnectedServiceBindingsV2 | null;
    signal?: AbortSignal;
}>): Promise<TeamCredentialResourceRefV1 | null> {
    const target = readPoolBinding(input)?.target;
    if (target?.kind !== 'group') return null;
    try {
        const group = await createSpawnBindingAccountApi({ token: input.token }).readGroup({
            service: target.service, groupId: target.groupId, ...(input.signal ? { signal: input.signal } : {}) });
        const active = group ? readActiveTeamCredentialGroupMember(group) : undefined;
        return active && 'teamCredential' in active ? active.teamCredential : null;
    } catch (error) {
        throw projectTeamCredentialLaunchFailure(error, 'resource_catalog', 'provider_catalog_unavailable');
    }
}

function readPoolBinding(input: Pick<Parameters<typeof readPoolActiveTeamCredential>[0], 'contributes' | 'ref' | 'connectedServices'>) {
    return readProviderConnectedAccountSessionBindings({
        registry: resolveProviderContributionRegistryView(input.contributes, undefined),
        connectedServices: input.connectedServices, purpose: input.ref.purpose,
    })[0]?.binding;
}

/** While a shared account pays, the pool's own accounts must not also sign the Agent in. */
function withoutPoolService(input: Parameters<typeof readPoolBinding>[0]): ConnectedServiceBindingsV2 | null {
    const target = readPoolBinding(input)?.target;
    return target && input.connectedServices ? filterSuppressedConnectedServiceBindings({ bindings: input.connectedServices,
        suppressConnectedServiceIds: [buildQualifiedPluginContributionKey(target.kind === 'group' ? target.service : target.account.service)],
    }).bindings : input.connectedServices;
}

/**
 * The same decision for a Run, whose own record names the shared account that pays. Opening the Team's broker
 * checks the model and the account's readiness, as it does when the person picks that account for a Run.
 */
export async function resolvePoolRunTeamAccount(input: Parameters<typeof readPoolActiveTeamCredential>[0] & Readonly<{
    homeDomainAction: ActionExecutorDeps['homeDomainAction'];
}>): Promise<Readonly<{
    teamCredentialModel: TeamCredentialProviderModelSelectionV1 | undefined;
    connectedServices: ConnectedServiceBindingsV2 | null;
}>> {
    const { ref, connectedServices, homeDomainAction } = input;
    const active = await readPoolActiveTeamCredential(input);
    if (!active) return { teamCredentialModel: undefined, connectedServices };
    if (!homeDomainAction) throw new SessionTeamCredentialLaunchUnavailableError();
    const [resource] = await readSessionTeamCredentialResourceCatalog({ homeDomainAction,
        teamIds: [active.teamId], resourceIds: [active.resourceId], applications: [], ...(input.signal ? { signal: input.signal } : {}) });
    if (!resource) throw new SessionTeamCredentialBindingRejectedError('access_removed');
    return {
        teamCredentialModel: { kind: 'team_credential_provider_model', ...active, expectedResourceRevision: resource.resourceRevision,
            deliveryMode: 'brokered', agentTargetKey: ref.agentTargetKey, modelId: ref.modelId },
        connectedServices: withoutPoolService(input),
    };
}

/**
 * Admits a shared account that is active in a pool exactly as if the person had picked it as the model source.
 * The pool stays their choice; the result only says what pays for this start.
 */
export async function preparePoolTeamCredentialLaunch(input: Readonly<{
    active: TeamCredentialResourceRefV1;
    ref: ConnectedAccountSessionModelRefV2;
    connectedServices: ConnectedServiceBindingsV2 | null;
    lease: PluginRuntimeRegistryLease;
    homeDomainAction: ActionExecutorDeps['homeDomainAction'];
    directory: string;
    agentId: string | null;
    agentTargetKey: string;
    executionMachineId?: string;
    signal?: AbortSignal;
}>): Promise<Readonly<{
    binding: Exclude<SessionTeamCredentialBindingIntentV1, { resourceId: null }>;
    modelSelection: SessionModelSelectionV2 & Readonly<{ ref: Extract<SessionModelSelectionV2['ref'], { source: 'team_resource' }> }>;
    teamModelRow: NonNullable<NormalizedSessionTeamCredentialLaunch['teamModelRow']>;
    agentConnectedServices: ConnectedServiceBindingsV2 | null;
}>> {
    const { active, ref } = input;
    const { options, teamModelRow } = await prepareSessionTeamCredentialLaunch({
        // A borrowed member runs only through its Team's broker. The current revision is the offered one.
        options: { directory: input.directory, modelSelection: { v: 2, updatedAt: 0, ref: {
            source: 'team_resource', teamId: active.teamId, resourceId: active.resourceId, expectedResourceRevision: 0,
            deliveryMode: 'brokered', agentTargetKey: ref.agentTargetKey, modelId: ref.modelId } } },
        agentId: input.agentId, agentTargetKey: input.agentTargetKey, lease: input.lease,
        homeDomainAction: input.homeDomainAction, executionMachineId: input.executionMachineId,
        ...(input.signal ? { signal: input.signal } : {}),
    });
    const binding = options.teamCredentialBindings?.find(candidate => candidate.slot.kind === 'provider_model');
    const selection = options.modelSelection;
    if (!teamModelRow || !binding || binding.resourceId === null || selection?.v !== 2 || selection.ref.source !== 'team_resource') {
        throw new SessionTeamCredentialLaunchUnavailableError();
    }
    return { binding, modelSelection: { ...selection, ref: selection.ref }, teamModelRow,
        agentConnectedServices: withoutPoolService({ ...input, contributes: input.lease.registry.contributes }) };
}
