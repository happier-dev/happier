import { createActionExecuteFailureError, isActionExecuteFailure } from '../../actions/actionExecutionResult.js';
import type { AgentExecutionTargetV1 } from '../../agents/executionTargetV1.js';
import type { ConnectedServiceBindingsV2 } from '../../connect/connectedServiceBindings.js';
import type { ActiveConnectedAccountPoolMemberV4, QualifiedConnectedAccountGroupRef } from '../../connect/qualifiedConnectedAccountsV4.js';
import { readRecord } from '../../inputs/inputRecords.js';
import { buildQualifiedPluginContributionKey } from '../../plugins/contributionIdentity.js';
import type { TeamCredentialProviderModelSelectionV1 } from '../../teams/credentials/providerModelSelectionV1.js';
import { createSharedPoolRunSignInRefusalV1, readBackgroundRunSignInNeedsV1, readWorkflowRunPoolAccountsV1, resolveSharedPoolStartModelV1 } from '../../workflows/workflowRunSignInsV1.js';
import { readBackgroundRunAgentTargetV1, readRunConnectedServiceSelectionV1 } from './runPrimitives.js';

type BackgroundRunAgent = NonNullable<ReturnType<typeof readBackgroundRunAgentTargetV1>>;
export type SavedRunPoolSignInV1 = 'defer' | 'refuse-shared';
type BorrowedPoolModelPorts = Readonly<{
    readDefault(target: AgentExecutionTargetV1, serviceIds?: ReadonlySet<string>): Promise<ConnectedServiceBindingsV2 | null | undefined>;
    readPoolMember(group: QualifiedConnectedAccountGroupRef): Promise<ActiveConnectedAccountPoolMemberV4 | null>;
    selectBorrowedPoolModel(
        credential: Extract<ActiveConnectedAccountPoolMemberV4, { kind: 'shared' }>['teamCredential'],
        agent: BackgroundRunAgent,
        modelId?: string,
    ): Promise<TeamCredentialProviderModelSelectionV1>;
}>;

type PreparedBorrowedPoolModel = Readonly<{
    input?: Record<string, unknown>;
    defaultsByAgentTargetKey: Record<string, ConnectedServiceBindingsV2>;
}>;

/** Resolve a foreign background Run's named and saved pools before preparing personal sign-ins. */
export async function prepareBorrowedBackgroundRunModelV1(
    input: unknown,
    ports: BorrowedPoolModelPorts,
    savedPoolSignIn?: SavedRunPoolSignInV1,
): Promise<PreparedBorrowedPoolModel> {
    const defaultsByAgentTargetKey: Record<string, ConnectedServiceBindingsV2> = {};
    const agent = readBackgroundRunAgentTargetV1(input);
    const choice = readRunConnectedServiceSelectionV1(input);
    if (!agent || !choice.ok) return { defaultsByAgentTargetKey };

    const needs = readBackgroundRunSignInNeedsV1(input);
    const saved = savedPoolSignIn !== 'defer' && needs.agentTargets.has(agent.key)
        ? await ports.readDefault(agent.target, needs.defaultServiceIdsByAgentTargetKey?.get(agent.key))
        : undefined;
    if (saved) defaultsByAgentTargetKey[agent.key] = saved;
    const bindings = { ...saved?.bindingsByServiceId, ...choice.bindings?.bindingsByServiceId };
    const { shared } = await readWorkflowRunPoolAccountsV1([{ v: 2, bindingsByServiceId: bindings }], ports.readPoolMember);
    const [active] = shared;
    if (!active) return { defaultsByAgentTargetKey };
    if (savedPoolSignIn === 'refuse-shared') {
        const savedShared = shared.find(({ service }) =>
            !Object.hasOwn(choice.bindings?.bindingsByServiceId ?? {}, buildQualifiedPluginContributionKey(service)));
        if (savedShared) throw createSharedPoolRunSignInRefusalV1(savedShared.poolName);
    }

    const { modelId, modelSelection, teamCredentialModel, ...start } = readRecord(input);
    const selectedModel = readRecord(modelSelection);
    if (shared.length !== 1 || selectedModel.providerConnectionId || selectedModel.source === 'team_resource' || teamCredentialModel) {
        throw createSharedPoolRunSignInRefusalV1(active.poolName);
    }
    const requestedModel = typeof selectedModel.modelId === 'string' ? selectedModel.modelId
        : typeof modelId === 'string' ? modelId : undefined;
    const { service, teamCredential } = active;
    const serviceId = buildQualifiedPluginContributionKey(service);
    const model = await resolveSharedPoolStartModelV1(active.poolName, () =>
        ports.selectBorrowedPoolModel(teamCredential, agent, requestedModel === 'default' ? undefined : requestedModel));
    if (isActionExecuteFailure(model)) throw createActionExecuteFailureError(model);
    delete bindings[serviceId];
    const defaultServiceIds = choice.defaultServiceIds.filter(id => id !== serviceId && !Object.hasOwn(bindings, id));
    return {
        input: {
            ...start,
            connectedServices: defaultServiceIds.length || Object.keys(bindings).length ? { v: 2, bindingsByServiceId: bindings } : null,
            connectedServicesDefaultServiceIds: defaultServiceIds,
            teamCredentialModel: model,
        },
        defaultsByAgentTargetKey: {},
    };
}
