import type { AgentExecutionTargetV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { connectedServiceProfileKey } from '@happier-dev/protocol/connect/connectedServiceProfilePreferences';
import { connectedEntitySubjectKeyV1 } from '@happier-dev/protocol/connect/connectedAccountPresentationRowsV1';
import { parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { readSessionModelSelectionProviderConnectionId } from '@happier-dev/protocol/providers/selection/v2';
import type { SessionSpawnNewActionAuthoringInputV2 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import type { TeamCredentialResourceCatalogEntryV1 } from '@happier-dev/protocol/teams';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';

type Authentication =
    | Readonly<{ kind: 'native' }>
    | Readonly<{ kind: 'teamKey'; teamId: string; keyId: string; teamName: string | null; keyName: string | null }>
    | Readonly<{ kind: 'accountGroup'; serviceId: string; groupId: string; groupName: string | null }>
    | Readonly<{ kind: 'connectedAccount'; serviceId: string; profileId: string; accountName: string | null }>
    | Readonly<{ kind: 'providerConnection'; connectionId: string; connectionName: string | null }>
    | Readonly<{ kind: 'unavailable' }>
    | Readonly<{ kind: 'decidedAtStart'; by: 'accountSelection' }>;

/** A saved step may say `null`: the computer's own sign-in, no connected account. */
export type StartPreviewInput = Pick<SessionSpawnNewActionAuthoringInputV2, 'modelSelection' | 'teamCredentialBindings'>
    & Readonly<{ connectedServices?: SessionSpawnNewActionAuthoringInputV2['connectedServices'] | null }>;

type StartFacts = Readonly<{
    input: StartPreviewInput;
    resources?: readonly TeamCredentialResourceCatalogEntryV1[];
    teamName?: (id: string) => string | null;
    keyName?: (id: string) => string | null;
    connectionName?: (id: string) => string | null;
    connectedLabel?: (key: string) => string | null;
}>;

/** The Team key that pays for this model, when the Team's own catalog says it needs one. */
export function readStartTeamKey(
    facts: Pick<StartFacts, 'resources' | 'teamName' | 'keyName'>,
    choice: Readonly<{ teamId?: string | null; resourceId?: string; modelId?: string; deliveryMode?: string }>,
): Extract<Authentication, { kind: 'teamKey' }> | undefined {
    const resource = facts.resources?.find(resource => resource.id === choice.resourceId && resource.teamId === choice.teamId);
    const teamId = resource?.teamId;
    if (!teamId || resource.sourcePresentation?.kind !== 'provider' || !resource.providerModels.some(row =>
        row.selection.modelId === choice.modelId && row.sourceFacts?.credential?.required === true
        && row.availability === 'available' && row.selection.deliveryMode === choice.deliveryMode)) return undefined;
    return { kind: 'teamKey', teamId, keyId: resource.id,
        teamName: facts.teamName?.(teamId) ?? null, keyName: facts.keyName?.(resource.id) ?? null };
}

function readAuthentication(facts: StartFacts): Authentication | undefined {
    const { connectedServices, modelSelection, teamCredentialBindings } = facts.input;
    const model = modelSelection?.ref;
    const selectedBinding = teamCredentialBindings?.find(binding => binding.slot.kind === 'provider_model');
    const intent = selectedBinding && 'deliveryMode' in selectedBinding ? selectedBinding : undefined;
    const teamModel = model && 'source' in model && model.source === 'team_resource' ? model : undefined;
    if (teamModel || intent) {
        return readStartTeamKey(facts, { teamId: teamModel?.teamId ?? intent?.teamId, resourceId: teamModel?.resourceId ?? intent?.resourceId,
            modelId: teamModel?.modelId ?? intent?.providerModelSelection?.modelId, deliveryMode: teamModel?.deliveryMode ?? intent?.deliveryMode })
            ?? { kind: 'unavailable' };
    }
    const connectionId = modelSelection && readSessionModelSelectionProviderConnectionId(modelSelection);
    if (connectionId) return { kind: 'providerConnection', connectionId, connectionName: facts.connectionName?.(connectionId) ?? null };
    const bindings = Object.entries(connectedServices?.bindingsByServiceId ?? {});
    const [binding] = bindings;
    if (bindings.length === 1 && binding) {
        const [serviceId, selection] = binding;
        if (selection.source === 'connected' && selection.selection === 'profile') {
            const key = connectedServiceProfileKey({ serviceId, profileId: selection.profileId });
            return { kind: 'connectedAccount', serviceId, profileId: selection.profileId,
                accountName: facts.connectedLabel?.(key) ?? null };
        }
        if (selection.source === 'connected' && selection.selection === 'group') {
            const service = parseQualifiedPluginContributionKey(serviceId);
            const key = service && connectedEntitySubjectKeyV1({ kind: 'group', service, groupId: selection.groupId });
            return { kind: 'accountGroup', serviceId, groupId: selection.groupId,
                groupName: key ? facts.connectedLabel?.(key) ?? null : null };
        }
    }
    if (connectedServices === null || (bindings.length > 0 && bindings.every(([, binding]) => binding.source === 'native'))) {
        return { kind: 'native' };
    }
    return undefined;
}

export type SessionStartPreview = Readonly<{
    runsOn: Readonly<{ kind: 'known'; computerId: string; computerName: string | null }>
        | Readonly<{ kind: 'noComputerFound' }>;
    account: Exclude<Authentication, { kind: 'native' }>
        | Readonly<{ kind: 'ownSignIn'; agentName: string; computerName: string | null; agentTargetKey: string; computerId: string }>
        | null;
}>;

/** Display facts for one resolved start. Authentication comes from its start owner. */
export function resolveSessionStartPreview(input: Readonly<{
    target: AgentExecutionTargetV1;
    agentName: string;
    computer: Readonly<{ id: string; name: string | null }> | null;
    authentication?: Authentication;
    start?: StartFacts;
}>): SessionStartPreview {
    const { target, agentName, computer, start } = input;
    if (!computer) return { runsOn: { kind: 'noComputerFound' }, account: null };
    const authentication = input.authentication ?? (start && readAuthentication(start));
    const runsOn = { kind: 'known' as const, computerId: computer.id, computerName: computer.name };
    if (authentication?.kind === 'native') {
        return { runsOn, account: { kind: 'ownSignIn', agentName, computerName: computer.name,
            agentTargetKey: buildBackendTargetKeyV2(target), computerId: computer.id } };
    }
    return { runsOn, account: authentication ?? { kind: 'decidedAtStart', by: 'accountSelection' } };
}
